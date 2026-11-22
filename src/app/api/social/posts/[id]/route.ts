import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { getRequestSignals } from "@/lib/security/session";
import { safeInvalidateFeedCache } from "@/lib/social/feed-helpers";

const postIdSchema = z.string().uuid();

interface ExistingFeedPostRow {
  id: string;
  couple_id: string;
  author_id: string;
}

interface DeletedFeedPostRow {
  id: string;
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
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

  const { id } = await context.params;
  const parsedId = postIdSchema.safeParse(id);
  if (!parsedId.success) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid post id" }, 400),
      auth
    );
  }
  const postId = parsedId.data;
  const signals = getRequestSignals(req);

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:social:post:del:${auth.userId}`, 60, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_post_delete_ratelimit_error",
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
        { error: "Too many post deletions, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  try {
    const existingRes = await query<ExistingFeedPostRow>(
      `
      SELECT id, couple_id, author_id
      FROM feed_posts
      WHERE id = $1
      LIMIT 1
      `,
      [postId]
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Post not found" }, 404),
        auth
      );
    }

    if (existing.couple_id !== coupleId || existing.author_id !== auth.userId) {
      await writeAuditLog({
        actorUserId: auth.userId,
        action: "social.post.delete_forbidden",
        target: `feed_post:${postId}`,
        ipHash: signals.ipHash,
        metadata: {
          coupleId,
          postCoupleId: existing.couple_id,
        },
      });
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden" }, 403),
        auth
      );
    }

    const deleteRes = await query<DeletedFeedPostRow>(
      `
      DELETE FROM feed_posts
      WHERE id = $1 AND couple_id = $2 AND author_id = $3
      RETURNING id
      `,
      [postId, coupleId, auth.userId]
    );

    const deletedId = deleteRes.rows[0]?.id;
    if (!deletedId) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Post not found" }, 404),
        auth
      );
    }

    await safeInvalidateFeedCache(coupleId);

    await writeAuditLog({
      actorUserId: auth.userId,
      action: "social.post.deleted",
      target: `feed_post:${deletedId}`,
      ipHash: signals.ipHash,
      metadata: {
        coupleId,
      },
    });

    return applyRefreshedCookies(
      jsonNoStore({ deleted: true, id: deletedId }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_post_delete_error",
          coupleId,
          postId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete post" }, 500),
      auth
    );
  }
}
