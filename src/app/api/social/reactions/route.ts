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
  REACTION_LABELS,
  REACTION_TYPES,
  assertSameCouple,
  groupReactionBuckets,
  safeEnqueueReactionPush,
  safeInvalidateFeedCache,
  toViewerReactions,
  type FeedReactionSummary,
  type ReactionType,
} from "@/lib/social/feed-helpers";

const toggleReactionSchema = z
  .object({
    postId: z.string().trim().regex(UUID_PATTERN, "Invalid postId"),
    reaction: z.enum(REACTION_TYPES),
  })
  .strict();

type ReactionTxOutcome =
  | {
      ok: true;
      postId: string;
      postAuthorId: string | null;
      actorName: string;
      reaction: ReactionType;
      active: boolean;
      reactions: FeedReactionSummary[];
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
    rl = await checkRateLimit(`rl:social:react:${auth.userId}`, 120, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_reaction_ratelimit_error",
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
        { error: "Too many reactions, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, toggleReactionSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const postId = parsed.data.postId.toLowerCase();
  const reaction = parsed.data.reaction;

  try {
    const outcome = await withTransaction<ReactionTxOutcome>(async (tx) => {
      const postRes = await tx.query<{
        id: string;
        couple_id: string;
        author_id: string | null;
      }>(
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
            action: "social.reaction.idor_attempt",
            target: `feed_post:${postId}`,
            ipHash: signals.ipHash,
          },
          tx
        );
        return { ok: false, status: 403, error: "Forbidden" };
      }

      const deleted = await tx.query<{ id: string }>(
        `
        DELETE FROM post_reactions
        WHERE post_id = $1 AND user_id = $2 AND reaction = $3
        RETURNING id
        `,
        [postId, auth.userId, reaction]
      );

      let active = false;
      if (deleted.rows.length === 0) {
        await tx.query(
          `
          INSERT INTO post_reactions (post_id, user_id, reaction)
          VALUES ($1, $2, $3)
          ON CONFLICT (post_id, user_id, reaction) DO NOTHING
          RETURNING id
          `,
          [postId, auth.userId, reaction]
        );
        active = true;
      }

      const allReactionsRes = await tx.query<{
        reaction: string;
        user_id: string;
      }>(
        `
        SELECT reaction, user_id
        FROM post_reactions
        WHERE post_id = $1
        ORDER BY created_at ASC
        `,
        [postId]
      );

      let actorName = "Seu par";
      if (active && postRow.author_id && postRow.author_id !== auth.userId) {
        const actorRes = await tx.query<{ display_name: string }>(
          `SELECT display_name FROM users WHERE id = $1 LIMIT 1`,
          [auth.userId]
        );
        actorName = actorRes.rows[0]?.display_name ?? actorName;
      }

      const buckets = groupReactionBuckets(
        allReactionsRes.rows.map((r) => ({
          reaction: r.reaction,
          userId: r.user_id,
        }))
      );

      return {
        ok: true,
        postId,
        postAuthorId: postRow.author_id ?? null,
        actorName,
        reaction,
        active,
        reactions: toViewerReactions(buckets, auth.userId),
      };
    });

    if (!outcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: outcome.error }, outcome.status),
        auth
      );
    }

    await safeInvalidateFeedCache(coupleId);

    if (
      outcome.active &&
      outcome.postAuthorId &&
      outcome.postAuthorId !== auth.userId
    ) {
      await safeEnqueueReactionPush({
        partnerId: outcome.postAuthorId,
        coupleId,
        postId: outcome.postId,
        actorId: auth.userId,
        actorName: outcome.actorName,
        reactionLabel: REACTION_LABELS[outcome.reaction],
      });
    }

    return applyRefreshedCookies(
      jsonNoStore(
        {
          postId: outcome.postId,
          reaction: outcome.reaction,
          active: outcome.active,
          reactions: outcome.reactions,
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_reaction_toggle_error",
          coupleId,
          postId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to toggle reaction" }, 500),
      auth
    );
  }
}
