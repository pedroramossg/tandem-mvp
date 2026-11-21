import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query } from "@/lib/db/pool";
import { enqueuePushNotification } from "@/lib/push/queue";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { canAccessUpload, parseUploadId } from "@/lib/security/magic-bytes";
import { parseJsonBody } from "@/lib/security/schemas";
import { getRequestSignals } from "@/lib/security/session";
import {
  CREATABLE_FEED_POST_TYPES,
  safeInvalidateFeedCache,
  sanitizeMediaUrl,
  type CreatableFeedPostType,
} from "@/lib/social/feed-helpers";

const createPostSchema = z
  .object({
    postType: z.enum(CREATABLE_FEED_POST_TYPES).optional().default("chat"),
    caption: z
      .string()
      .trim()
      .max(1000)
      .refine((val) => !val.includes("\0"), "Invalid control character")
      .nullable()
      .optional(),
    mediaUrl: z.string().trim().min(1).max(300).nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      Boolean(
        (data.caption && data.caption.length > 0) ||
          (data.mediaUrl && data.mediaUrl.length > 0)
      ),
    {
      message: "Post must include a caption or mediaUrl",
    }
  );

interface AuthorCoupleRow {
  display_name: string;
  avatar_url: string | null;
  partner_id: string | null;
}

interface InsertedFeedPostRow {
  id: string;
  couple_id: string;
  author_id: string;
  post_type: CreatableFeedPostType;
  ref_id: string | null;
  caption: string | null;
  media_url: string | null;
  metadata_json: Record<string, unknown> | null;
  created_at: string | Date;
}

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req, { requirePaired: true });
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const coupleId = auth.coupleId;
  if (!coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const signals = getRequestSignals(req);

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:social:post:${auth.userId}`, 60, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_post_ratelimit_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Service temporarily unavailable" }, 503),
      auth
    );
  }

  if (!rl.allowed) {
    return applyRefreshedCookies(
      jsonNoStore(
        { error: "Too many posts created, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, createPostSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  let validatedMediaUrl: string | null = null;
  if (parsed.data.mediaUrl) {
    const sanitized = sanitizeMediaUrl(parsed.data.mediaUrl);
    if (!sanitized) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Invalid mediaUrl" }, 400),
        auth
      );
    }

    const parsedUpload = parseUploadId(sanitized.slice("/api/uploads/".length));
    if (!parsedUpload || !canAccessUpload(coupleId, parsedUpload.coupleId)) {
      await writeAuditLog({
        actorUserId: auth.userId,
        action: "social.post.forbidden_media",
        target: "api/social/posts",
        ipHash: signals.ipHash,
      });
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden media reference" }, 403),
        auth
      );
    }
    validatedMediaUrl = sanitized;
  }

  const normalizedCaption =
    parsed.data.caption && parsed.data.caption.length > 0
      ? parsed.data.caption
      : null;

  try {
    const authorRes = await query<AuthorCoupleRow>(
      `
      SELECT
        u.display_name,
        u.avatar_url,
        CASE
          WHEN c.partner_a_id = $1 THEN c.partner_b_id
          ELSE c.partner_a_id
        END AS partner_id
      FROM users u
      INNER JOIN couples c
        ON c.id = $2
       AND (c.partner_a_id = u.id OR c.partner_b_id = u.id)
      WHERE u.id = $1
      LIMIT 1
      `,
      [auth.userId, coupleId]
    );

    const authorRow = authorRes.rows[0];
    if (!authorRow) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Couple membership not found" }, 403),
        auth
      );
    }

    const insertRes = await query<InsertedFeedPostRow>(
      `
      INSERT INTO feed_posts (
        couple_id,
        author_id,
        post_type,
        caption,
        media_url,
        metadata_json
      )
      VALUES ($1, $2, $3, $4, $5, $6::jsonb)
      RETURNING
        id,
        couple_id,
        author_id,
        post_type,
        ref_id,
        caption,
        media_url,
        metadata_json,
        created_at
      `,
      [
        coupleId,
        auth.userId,
        parsed.data.postType,
        normalizedCaption,
        validatedMediaUrl,
        JSON.stringify({}),
      ]
    );

    const row = insertRes.rows[0];
    if (!row) {
      throw new Error("Failed to persist feed post");
    }

    await safeInvalidateFeedCache(coupleId);

    if (authorRow.partner_id) {
      try {
        await enqueuePushNotification({
          type: "feed_post",
          userId: authorRow.partner_id,
          coupleId,
          postId: row.id,
          authorId: auth.userId,
          authorName: authorRow.display_name,
          postType: row.post_type,
          preview: row.caption,
        });
      } catch (pushErr) {
        console.warn(
          JSON.stringify(
            redactSensitive({
              type: "social_post_push_enqueue_error",
              postId: row.id,
              error: pushErr,
            })
          )
        );
      }
    }

    return applyRefreshedCookies(
      jsonNoStore(
        {
          post: {
            id: row.id,
            coupleId: row.couple_id,
            authorId: row.author_id,
            authorName: authorRow.display_name,
            authorAvatarUrl: sanitizeMediaUrl(authorRow.avatar_url),
            postType: row.post_type,
            refId: row.ref_id,
            caption: row.caption,
            mediaUrl: sanitizeMediaUrl(row.media_url),
            metadata:
              row.metadata_json &&
              typeof row.metadata_json === "object" &&
              !Array.isArray(row.metadata_json)
                ? row.metadata_json
                : {},
            createdAt:
              row.created_at instanceof Date
                ? row.created_at.toISOString()
                : String(row.created_at),
            reactions: [],
          },
        },
        201
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_post_create_error",
          coupleId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to publish post" }, 500),
      auth
    );
  }
}
