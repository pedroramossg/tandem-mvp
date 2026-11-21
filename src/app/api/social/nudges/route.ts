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
import { redactSensitive } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import { assertSameCouple } from "@/lib/social/feed-helpers";

const DEFAULT_NUDGE_MESSAGE =
  "Apollo mandou um lembrete: bora completar nosso streak hoje!";

const createNudgeSchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .refine((val) => !val.includes("\0"), "Invalid control character")
      .optional()
      .default(DEFAULT_NUDGE_MESSAGE),
  })
  .strict();

interface CoupleNudgeTargetRow {
  couple_id: string;
  partner_a_id: string;
  partner_b_id: string | null;
  sender_name: string;
}

interface NudgeRow {
  id: string;
  couple_id: string;
  sender_id: string;
  receiver_id: string;
  message: string;
  created_at: string | Date;
}

function serializeNudge(row: NudgeRow) {
  return {
    id: row.id,
    coupleId: row.couple_id,
    senderId: row.sender_id,
    receiverId: row.receiver_id,
    message: row.message,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

export async function GET(req: NextRequest) {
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

  try {
    const res = await query<NudgeRow>(
      `
      SELECT id, couple_id, sender_id, receiver_id, message, created_at
      FROM nudges
      WHERE couple_id = $1
      ORDER BY created_at DESC
      LIMIT 20
      `,
      [coupleId]
    );

    return applyRefreshedCookies(
      jsonNoStore({ nudges: res.rows.map(serializeNudge) }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_nudges_get_error",
          coupleId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load nudges" }, 500),
      auth
    );
  }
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

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    // Strict anti-spam rate limit: 5 nudges per hour per user
    rl = await checkRateLimit(`rl:social:nudge:${auth.userId}`, 5, 3600);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_nudge_ratelimit_error",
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
        { error: "Nudge limit reached, please wait before nudging again" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, createNudgeSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const nudgeMessage = parsed.data.message ?? DEFAULT_NUDGE_MESSAGE;

  try {
    const coupleRes = await query<CoupleNudgeTargetRow>(
      `
      SELECT
        c.id AS couple_id,
        c.partner_a_id,
        c.partner_b_id,
        u.display_name AS sender_name
      FROM couples c
      INNER JOIN users u ON u.id = $1
      WHERE c.id = $2
        AND (c.partner_a_id = $1 OR c.partner_b_id = $1)
      LIMIT 1
      `,
      [auth.userId, coupleId]
    );

    const coupleRow = coupleRes.rows[0];
    if (!coupleRow) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Couple membership not found" }, 403),
        auth
      );
    }

    assertSameCouple(coupleId, coupleRow.couple_id);

    const receiverId =
      coupleRow.partner_a_id === auth.userId
        ? coupleRow.partner_b_id
        : coupleRow.partner_a_id;

    if (!receiverId || receiverId === auth.userId) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Partner must join before sending nudges" }, 409),
        auth
      );
    }

    const insertRes = await query<NudgeRow>(
      `
      INSERT INTO nudges (couple_id, sender_id, receiver_id, message)
      VALUES ($1, $2, $3, $4)
      RETURNING id, couple_id, sender_id, receiver_id, message, created_at
      `,
      [coupleId, auth.userId, receiverId, nudgeMessage]
    );

    const nudgeRow = insertRes.rows[0];
    if (!nudgeRow) {
      throw new Error("Failed to persist nudge");
    }

    try {
      await enqueuePushNotification({
        type: "nudge",
        userId: receiverId,
        coupleId,
        senderId: auth.userId,
        senderName: coupleRow.sender_name,
        message: nudgeMessage,
        nudgeId: nudgeRow.id,
      });
    } catch (pushErr) {
      console.warn(
        JSON.stringify(
          redactSensitive({
            type: "social_nudge_push_enqueue_error",
            nudgeId: nudgeRow.id,
            error: pushErr,
          })
        )
      );
    }

    return applyRefreshedCookies(
      jsonNoStore({ nudge: serializeNudge(nudgeRow) }, 201),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_nudge_post_error",
          coupleId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to send nudge" }, 500),
      auth
    );
  }
}
