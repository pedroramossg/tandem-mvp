import type { NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/cache/redis";
import { withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  detachUserFromCouple,
  jsonNoStore,
  type AuthContext,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { pairCoupleSchema, parseJsonBody } from "@/lib/security/schemas";
import {
  generateInviteCode,
  getRequestSignals,
  isNativeClientRequest,
  isPublicRegistrationEnabled,
  setAuthCookies,
  sha256Hex,
  signAccessToken,
  timingSafeEqualHex,
} from "@/lib/security/session";
import { safeInvalidateFeedCache } from "@/lib/social/feed-helpers";
import { getLocalDateInfo, safeInvalidateTodayCache } from "@/lib/streak/engine";

const PAIR_LOCK_KEY = 746164657;

interface CoupleRow {
  id: string;
  invite_code_hash: string;
  partner_a_id: string;
  partner_b_id: string | null;
}

type PairTxOutcome =
  | {
      ok: true;
      status: 200 | 201;
      coupleId: string;
      paired: boolean;
      inviteCode?: string;
      partnerAId?: string;
      partnerBId?: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 409;
      error: string;
    };

type UnpairTxOutcome =
  | {
      ok: true;
      coupleId: string;
      callerTimezone: string | null;
      remainingPartnerId: string | null;
      remainingPartnerTimezone: string | null;
    }
  | {
      ok: false;
      status: 404;
      error: string;
    };

async function enforcePairRateLimit(
  auth: AuthContext,
  ipHash: string
) {
  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:pair:${auth.userId}`, 10, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "couple_pair_ratelimit_error",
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
    await writeAuditLog({
      actorUserId: auth.userId,
      action: "couple.pair.rate_limited",
      target: "couple/pair",
      ipHash,
    });
    return applyRefreshedCookies(
      jsonNoStore(
        { error: "Too many pairing attempts" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  return null;
}

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const signals = getRequestSignals(req);
  const rateLimitResponse = await enforcePairRateLimit(auth, signals.ipHash);
  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const parsed = await parseJsonBody(req, pairCoupleSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const publicMode = isPublicRegistrationEnabled();
  const isNative = isNativeClientRequest(req);
  const action = "action" in parsed.data ? parsed.data.action : undefined;
  const isRegenerate = action === "regenerate";
  const inviteCodeInput =
    "inviteCode" in parsed.data ? parsed.data.inviteCode : null;

  try {
    const outcome = await withTransaction<PairTxOutcome>(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(${PAIR_LOCK_KEY})`);

      const callerCoupleRes = await tx.query<Pick<CoupleRow, "id" | "partner_a_id" | "partner_b_id">>(
        `
        SELECT id, partner_a_id, partner_b_id
        FROM couples
        WHERE partner_a_id = $1 OR partner_b_id = $1
        FOR UPDATE
        `,
        [auth.userId]
      );
      const callerCouple = callerCoupleRes.rows[0];

      if (callerCouple) {
        if (isRegenerate) {
          if (callerCouple.partner_b_id !== null) {
            return {
              ok: false,
              status: 409,
              error: "User is already paired in a couple",
            };
          }
          if (callerCouple.partner_a_id !== auth.userId) {
            return {
              ok: false,
              status: 403,
              error: "Only the couple creator can regenerate the invite code",
            };
          }

          const inviteCode = generateInviteCode();
          const inviteCodeHash = sha256Hex(inviteCode);

          await tx.query(
            `
            UPDATE couples
            SET invite_code_hash = $1,
                invite_code_preview = $2
            WHERE id = $3
            `,
            [inviteCodeHash, inviteCode, callerCouple.id]
          );

          await writeAuditLog(
            {
              actorUserId: auth.userId,
              action: "couple.pair.regenerated",
              target: `couple:${callerCouple.id}`,
              ipHash: signals.ipHash,
            },
            tx
          );

          return {
            ok: true,
            status: 200,
            coupleId: callerCouple.id,
            paired: false,
            inviteCode,
          };
        }

        // Joining someone else's couple replaces the caller's own pending invite (below).
        if (callerCouple.partner_b_id !== null || inviteCodeInput === null) {
          return {
            ok: false,
            status: 409,
            error:
              callerCouple.partner_b_id !== null
                ? "User is already paired in a couple"
                : "User already belongs to a couple",
          };
        }
      }

      if (inviteCodeInput === null) {
        const inviteCode = generateInviteCode();
        const inviteCodeHash = sha256Hex(inviteCode);

        if (!publicMode) {
          const anyCoupleRes = await tx.query<{ id: string }>(
            `SELECT id FROM couples FOR UPDATE`
          );
          if (anyCoupleRes.rows.length > 0) {
            return {
              ok: false,
              status: 409,
              error: "A couple already exists — join using the invite code",
            };
          }
        }

        const inserted = await tx.query<{ id: string }>(
          `
          INSERT INTO couples (invite_code_hash, partner_a_id, invite_code_preview)
          VALUES ($1, $2, $3)
          RETURNING id
          `,
          [inviteCodeHash, auth.userId, inviteCode]
        );
        const coupleId = inserted.rows[0]?.id;
        if (!coupleId) {
          throw new Error("Failed to create couple record");
        }

        await writeAuditLog(
          {
            actorUserId: auth.userId,
            action: "couple.pair.created",
            target: `couple:${coupleId}`,
            ipHash: signals.ipHash,
          },
          tx
        );

        return {
          ok: true,
          status: 201,
          coupleId,
          paired: false,
          inviteCode,
        };
      }

      const normalizedCode = inviteCodeInput.trim().replace(/\s+/g, "").toUpperCase();
      const submittedHash = sha256Hex(normalizedCode);

      const allCouples = publicMode
        ? await tx.query<CoupleRow>(
            `
            SELECT id, invite_code_hash, partner_a_id, partner_b_id
            FROM couples
            WHERE partner_b_id IS NULL AND invite_code_hash = $1
            FOR UPDATE
            `,
            [submittedHash]
          )
        : await tx.query<CoupleRow>(
            `
            SELECT id, invite_code_hash, partner_a_id, partner_b_id
            FROM couples
            FOR UPDATE
            `
          );

      let matched: CoupleRow | null = null;
      for (const candidate of allCouples.rows) {
        if (timingSafeEqualHex(submittedHash, candidate.invite_code_hash)) {
          matched = candidate;
        }
      }

      if (!matched) {
        await writeAuditLog(
          {
            actorUserId: auth.userId,
            action: "couple.pair.invalid_code",
            target: "couple/pair",
            ipHash: signals.ipHash,
          },
          tx
        );
        return {
          ok: false,
          status: 403,
          error: "Invalid invite code",
        };
      }

      if (matched.partner_a_id === auth.userId) {
        return {
          ok: false,
          status: 400,
          error: "Cannot pair with yourself",
        };
      }

      if (matched.partner_b_id !== null) {
        return {
          ok: false,
          status: 409,
          error: "Couple is already paired",
        };
      }

      if (callerCouple) {
        // Meals and workouts survive the delete (SET NULL); these two would cascade.
        const contentRes = await tx.query<{ has_shared_content: boolean }>(
          `
          SELECT
            EXISTS (SELECT 1 FROM feed_posts WHERE couple_id = $1)
            OR EXISTS (SELECT 1 FROM couple_workouts WHERE couple_id = $1)
              AS has_shared_content
          `,
          [callerCouple.id]
        );
        if (contentRes.rows[0]?.has_shared_content !== false) {
          return {
            ok: false,
            status: 409,
            error: "User already belongs to a couple",
          };
        }

        await tx.query(`DELETE FROM couples WHERE id = $1`, [callerCouple.id]);
        await writeAuditLog(
          {
            actorUserId: auth.userId,
            action: "couple.pair.pending_discarded",
            target: `couple:${callerCouple.id}`,
            ipHash: signals.ipHash,
          },
          tx
        );
      }

      const updated = await tx.query<{
        id: string;
        partner_a_id: string;
        partner_b_id: string;
      }>(
        `
        UPDATE couples
        SET partner_b_id = $1,
            invite_code_preview = NULL
        WHERE id = $2
        RETURNING id, partner_a_id, partner_b_id
        `,
        [auth.userId, matched.id]
      );

      const row = updated.rows[0];
      if (!row) {
        throw new Error("Failed to complete couple pairing");
      }

      await writeAuditLog(
        {
          actorUserId: auth.userId,
          action: "couple.pair.joined",
          target: `couple:${row.id}`,
          ipHash: signals.ipHash,
        },
        tx
      );

      return {
        ok: true,
        status: 200,
        coupleId: row.id,
        paired: true,
        partnerAId: row.partner_a_id,
        partnerBId: row.partner_b_id,
      };
    });

    if (!outcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: outcome.error }, outcome.status),
        auth
      );
    }

    const updatedAccessToken = signAccessToken({
      userId: auth.userId,
      coupleId: outcome.coupleId,
      sessionId: auth.sessionId,
    });

    const payload = outcome.inviteCode
      ? {
          coupleId: outcome.coupleId,
          paired: outcome.paired,
          inviteCode: outcome.inviteCode,
          ...(isNative ? { accessToken: updatedAccessToken } : {}),
        }
      : {
          coupleId: outcome.coupleId,
          paired: outcome.paired,
          partnerAId: outcome.partnerAId,
          partnerBId: outcome.partnerBId,
          ...(isNative ? { accessToken: updatedAccessToken } : {}),
        };

    const res = jsonNoStore(payload, outcome.status);
    if (!isNative) {
      setAuthCookies(res, updatedAccessToken, auth.refreshedCookies?.refreshToken);
    }
    return res;
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "couple_pair_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing failed" }, 500),
      auth
    );
  }
}

export async function DELETE(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const signals = getRequestSignals(req);
  const rateLimitResponse = await enforcePairRateLimit(auth, signals.ipHash);
  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const isNative = isNativeClientRequest(req);

  try {
    const outcome = await withTransaction<UnpairTxOutcome>(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(${PAIR_LOCK_KEY})`);

      const detached = await detachUserFromCouple(tx, auth.userId);
      if (!detached.coupleId) {
        return {
          ok: false,
          status: 404,
          error: "User is not in a couple",
        };
      }

      const callerRes = await tx.query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
      );

      await writeAuditLog(
        {
          actorUserId: auth.userId,
          action: "couple.pair.left",
          target: `couple:${detached.coupleId}`,
          ipHash: signals.ipHash,
        },
        tx
      );

      return {
        ok: true,
        coupleId: detached.coupleId,
        callerTimezone: callerRes.rows[0]?.timezone ?? null,
        remainingPartnerId: detached.remainingPartnerId,
        remainingPartnerTimezone: detached.remainingPartnerTimezone,
      };
    });

    if (!outcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: outcome.error }, outcome.status),
        auth
      );
    }

    await safeInvalidateFeedCache(outcome.coupleId);
    await safeInvalidateTodayCache(
      auth.userId,
      getLocalDateInfo(outcome.callerTimezone).localDate
    );
    if (outcome.remainingPartnerId) {
      await safeInvalidateTodayCache(
        outcome.remainingPartnerId,
        getLocalDateInfo(outcome.remainingPartnerTimezone).localDate
      );
    }

    const updatedAccessToken = signAccessToken({
      userId: auth.userId,
      coupleId: null,
      sessionId: auth.sessionId,
    });

    const res = jsonNoStore(
      {
        unpaired: true,
        coupleId: null,
        ...(isNative ? { accessToken: updatedAccessToken } : {}),
      },
      200
    );
    if (!isNative) {
      setAuthCookies(res, updatedAccessToken, auth.refreshedCookies?.refreshToken);
    }
    return res;
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "couple_unpair_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to leave couple" }, 500),
      auth
    );
  }
}
