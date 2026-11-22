import type { NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/cache/redis";
import { withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { pairCoupleSchema, parseJsonBody } from "@/lib/security/schemas";
import {
  generateInviteCode,
  getRequestSignals,
  setAuthCookies,
  sha256Hex,
  signAccessToken,
  timingSafeEqualHex,
} from "@/lib/security/session";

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
      ipHash: signals.ipHash,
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

  const parsed = await parseJsonBody(req, pairCoupleSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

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

        return {
          ok: false,
          status: 409,
          error:
            callerCouple.partner_b_id !== null
              ? "User is already paired in a couple"
              : "User already belongs to a couple",
        };
      }

      if (inviteCodeInput === null) {
        const inviteCode = generateInviteCode();
        const inviteCodeHash = sha256Hex(inviteCode);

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

      const allCouples = await tx.query<CoupleRow>(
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
        }
      : {
          coupleId: outcome.coupleId,
          paired: outcome.paired,
          partnerAId: outcome.partnerAId,
          partnerBId: outcome.partnerBId,
        };

    const res = jsonNoStore(payload, outcome.status);
    setAuthCookies(res, updatedAccessToken, auth.refreshedCookies?.refreshToken);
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
