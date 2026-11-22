import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { UUID_PATTERN } from "@/lib/security/magic-bytes";
import { parseJsonBody } from "@/lib/security/schemas";
import { getRequestSignals } from "@/lib/security/session";
import {
  assertSameCouple,
  safeEnqueueCommentPush,
  safeInvalidateFeedCache,
  sanitizeMediaUrl,
  type FeedCommentItem,
} from "@/lib/social/feed-helpers";

const createCommentSchema = z
  .object({
    postId: z.string().trim().regex(UUID_PATTERN, "Invalid postId"),
    body: z
      .string()
      .trim()
      .min(1, "Comment cannot be empty")
      .max(500, "Comment too long")
      .refine((val) => !val.includes("\0"), "Invalid control character"),
  })
  .strict();

interface PostOwnerRow {
  id: string;
  couple_id: string;
  author_id: string;
}

interface InsertedCommentRow {
  id: string;
  post_id: string;
  user_id: string;
  body: string;
  created_at: string | Date;
  author_display_name: string;
  author_avatar_url: string | null;
  partner_id: string | null;
}

type CommentTxOutcome =
  | {
      ok: true;
      comment: FeedCommentItem;
      postAuthorId: string;
      partnerId: string | null;
    }
  | {
      ok: false;
      status: 403 | 404;
      error: string;
    };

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
    rl = await checkRateLimit(`rl:social:comment:${auth.userId}`, 60, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_comment_ratelimit_error",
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
        { error: "Too many comments, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, createCommentSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const postId = parsed.data.postId.toLowerCase();
  const body = parsed.data.body;

  try {
    const outcome = await withTransaction<CommentTxOutcome>(async (tx) => {
      const postRes = await tx.query<PostOwnerRow>(
        `
        SELECT id, couple_id, author_id
        FROM feed_posts
        WHERE id = $1
        FOR UPDATE
        `,
        [postId]
      );

      const postRow = postRes.rows[0];
      if (!postRow) {
        return { ok: false, status: 404, error: "Post not found" };
      }

      try {
        assertSameCouple(coupleId, postRow.couple_id);
      } catch {
        await writeAuditLog(
          {
            actorUserId: auth.userId,
            action: "social.comment.idor_attempt",
            target: `feed_post:${postId}`,
            ipHash: signals.ipHash,
          },
          tx
        );
        return { ok: false, status: 403, error: "Forbidden" };
      }

      const insertRes = await tx.query<InsertedCommentRow>(
        `
        WITH ins AS (
          INSERT INTO post_comments (post_id, couple_id, user_id, body)
          VALUES ($1, $2, $3, $4)
          RETURNING id, post_id, couple_id, user_id, body, created_at
        )
        SELECT
          ins.id,
          ins.post_id,
          ins.user_id,
          ins.body,
          ins.created_at,
          u.display_name AS author_display_name,
          u.avatar_url AS author_avatar_url,
          CASE
            WHEN c.partner_a_id = $3 THEN c.partner_b_id
            ELSE c.partner_a_id
          END AS partner_id
        FROM ins
        INNER JOIN users u ON u.id = ins.user_id
        INNER JOIN couples c ON c.id = ins.couple_id
        `,
        [postId, coupleId, auth.userId, body]
      );

      const row = insertRes.rows[0];
      if (!row) {
        throw new Error("Failed to persist feed comment");
      }

      return {
        ok: true,
        postAuthorId: postRow.author_id,
        partnerId: row.partner_id ?? null,
        comment: {
          id: row.id,
          postId: row.post_id,
          authorId: row.user_id,
          authorName: row.author_display_name,
          authorAvatarUrl: sanitizeMediaUrl(row.author_avatar_url),
          body: row.body,
          createdAt:
            row.created_at instanceof Date
              ? row.created_at.toISOString()
              : String(row.created_at),
        },
      };
    });

    if (!outcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: outcome.error }, outcome.status),
        auth
      );
    }

    await safeInvalidateFeedCache(coupleId);

    if (outcome.postAuthorId !== auth.userId) {
      await safeEnqueueCommentPush({
        partnerId: outcome.postAuthorId,
        coupleId,
        postId: outcome.comment.postId,
        authorId: auth.userId,
        authorName: outcome.comment.authorName,
        commentPreview: outcome.comment.body,
      });
    }

    return applyRefreshedCookies(
      jsonNoStore({ comment: outcome.comment }, 201),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_comment_create_error",
          coupleId,
          postId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to create comment" }, 500),
      auth
    );
  }
}
