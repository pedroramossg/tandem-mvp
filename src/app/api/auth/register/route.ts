import type { NextRequest } from "next/server";
import { checkRateLimit, delCacheKeys } from "@/lib/cache/redis";
import { query, withTransaction } from "@/lib/db/pool";
import {
  jsonNoStore,
  sanitizeUser,
  type PublicUserRow,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { hashPassword } from "@/lib/security/password";
import {
  MAX_USERS,
  parseJsonBody,
  registerSchema,
} from "@/lib/security/schemas";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  generateRefreshToken,
  getRequestSignals,
  isNativeClientRequest,
  isPublicRegistrationEnabled,
  setAuthCookies,
  sha256Hex,
  signAccessToken,
  timingSafeEqualHex,
  timingSafeEqualSecret,
} from "@/lib/security/session";
import { getLocalDateInfo } from "@/lib/streak/engine";

const REGISTER_LOCK_KEY = 746164656;

interface UnpairedCoupleRow {
  id: string;
  invite_code_hash: string;
  partner_a_id: string;
  partner_b_id: string | null;
}

type RegisterTxOutcome =
  | {
      ok: true;
      user: PublicUserRow;
      sessionId: string;
      coupleId: string | null;
      partnerAId: string | null;
    }
  | {
      ok: false;
      status: 403 | 409;
      error: string;
    };

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const signals = getRequestSignals(req);
  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:register:${signals.ipHash}`, 10, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_register_ratelimit_error",
          error: err,
        })
      )
    );
    return jsonNoStore({ error: "Service temporarily unavailable" }, 503);
  }

  if (!rl.allowed) {
    await writeAuditLog({
      action: "auth.register.rate_limited",
      target: "auth/register",
      ipHash: signals.ipHash,
    });
    return jsonNoStore(
      { error: "Too many registration attempts" },
      429,
      { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
    );
  }

  const parsed = await parseJsonBody(req, registerSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const publicMode = isPublicRegistrationEnabled();
  let matchedInviteCoupleId: string | null = null;

  const findMatchingCoupleInvite = async (
    rawCode: string,
    filterByHashInQuery: boolean
  ): Promise<string | null> => {
    const candidateCode = rawCode.trim().replace(/\s+/g, "").toUpperCase();
    if (candidateCode.length < 6 || !/^[A-Z0-9-]+$/.test(candidateCode)) {
      return null;
    }
    const candidateHash = sha256Hex(candidateCode);
    const unpairedCouples = filterByHashInQuery
      ? await query<UnpairedCoupleRow>(
          `SELECT id, invite_code_hash, partner_a_id, partner_b_id FROM couples WHERE partner_b_id IS NULL AND invite_code_hash = $1`,
          [candidateHash]
        )
      : await query<UnpairedCoupleRow>(
          `SELECT id, invite_code_hash, partner_a_id, partner_b_id FROM couples WHERE partner_b_id IS NULL`
        );

    let matched: string | null = null;
    for (const c of unpairedCouples.rows) {
      if (timingSafeEqualHex(candidateHash, c.invite_code_hash)) {
        matched = c.id;
      }
    }
    return matched;
  };

  if (!publicMode) {
    if (!parsed.data.inviteSecret) {
      return jsonNoStore({ error: "Invalid request payload" }, 400);
    }

    const expectedInviteSecret = process.env.TANDEM_INVITE_SECRET?.trim() ?? "";
    if (!expectedInviteSecret) {
      console.error(
        JSON.stringify({
          type: "auth_config_error",
          message: "TANDEM_INVITE_SECRET is not configured",
        })
      );
      return jsonNoStore({ error: "Registration unavailable" }, 503);
    }

    const secretMatches = timingSafeEqualSecret(
      parsed.data.inviteSecret,
      expectedInviteSecret
    );

    if (!secretMatches) {
      matchedInviteCoupleId = await findMatchingCoupleInvite(
        parsed.data.inviteSecret,
        false
      );

      if (!matchedInviteCoupleId) {
        await writeAuditLog({
          action: "auth.register.invalid_invite",
          target: "auth/register",
          ipHash: signals.ipHash,
          metadata: { email: parsed.data.email },
        });
        return jsonNoStore({ error: "Invalid invite secret" }, 403);
      }
    }
  } else if (parsed.data.inviteSecret) {
    matchedInviteCoupleId = await findMatchingCoupleInvite(
      parsed.data.inviteSecret,
      true
    );

    if (!matchedInviteCoupleId) {
      await writeAuditLog({
        action: "auth.register.invalid_invite",
        target: "auth/register",
        ipHash: signals.ipHash,
        metadata: { email: parsed.data.email },
      });
      return jsonNoStore({ error: "Invalid invite code" }, 403);
    }
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const refreshToken = generateRefreshToken();
  const refreshHash = sha256Hex(refreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000);
  const timezone = parsed.data.timezone ?? "America/Sao_Paulo";

  try {
    const outcome = await withTransaction<RegisterTxOutcome>(async (tx) => {
      if (!publicMode) {
        // Serialize concurrent signups even when users table has 0 or 1 rows.
        await tx.query(`SELECT pg_advisory_xact_lock(${REGISTER_LOCK_KEY})`);
        const lockedUsers = await tx.query<{ id: string }>(
          `SELECT id FROM users FOR UPDATE`
        );

        if (lockedUsers.rows.length >= MAX_USERS) {
          await writeAuditLog(
            {
              action: "auth.register.cap_reached",
              target: "users",
              ipHash: signals.ipHash,
              metadata: { email: parsed.data.email },
            },
            tx
          );
          return {
            ok: false,
            status: 403,
            error: "Couple registration cap reached",
          };
        }
      }

      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM users WHERE email = $1 LIMIT 1`,
        [parsed.data.email]
      );
      if (existing.rows.length > 0) {
        return {
          ok: false,
          status: 409,
          error: "Account already exists",
        };
      }

      let partnerAId: string | null = null;
      if (matchedInviteCoupleId) {
        const coupleLock = await tx.query<Pick<UnpairedCoupleRow, "id" | "partner_a_id" | "partner_b_id">>(
          `SELECT id, partner_a_id, partner_b_id FROM couples WHERE id = $1 FOR UPDATE`,
          [matchedInviteCoupleId]
        );
        const coupleRow = coupleLock.rows[0];
        if (!coupleRow || coupleRow.partner_b_id !== null) {
          return {
            ok: false,
            status: 409,
            error: "Couple invite code is no longer available",
          };
        }
        partnerAId = coupleRow.partner_a_id;
      }

      const userInsert = await tx.query<PublicUserRow>(
        `
        INSERT INTO users (email, display_name, password_hash, timezone)
        VALUES ($1, $2, $3, $4)
        RETURNING
          id,
          email,
          display_name,
          avatar_url,
          accent_color,
          avatar_ring_color,
          timezone,
          daily_water_goal_ml,
          daily_kcal_target,
          notification_prefs,
          onboarding_completed,
          created_at
        `,
        [parsed.data.email, parsed.data.displayName, passwordHash, timezone]
      );

      const user = userInsert.rows[0];
      if (!user) {
        throw new Error("Failed to insert user record");
      }

      await tx.query(
        `INSERT INTO user_streaks (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
        [user.id]
      );

      const sessionInsert = await tx.query<{ id: string }>(
        `
        INSERT INTO sessions (user_id, refresh_token_hash, ip_hash, user_agent_hash, expires_at)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [user.id, refreshHash, signals.ipHash, signals.userAgentHash, expiresAt]
      );

      const sessionId = sessionInsert.rows[0]?.id;
      if (!sessionId) {
        throw new Error("Failed to create session record");
      }

      if (matchedInviteCoupleId) {
        await tx.query(
          `UPDATE couples SET partner_b_id = $1, invite_code_preview = NULL WHERE id = $2`,
          [user.id, matchedInviteCoupleId]
        );
        await writeAuditLog(
          {
            actorUserId: user.id,
            action: "couple.pair.joined",
            target: `couple:${matchedInviteCoupleId}`,
            ipHash: signals.ipHash,
          },
          tx
        );
      }

      await writeAuditLog(
        {
          actorUserId: user.id,
          action: "auth.register.success",
          target: `user:${user.id}`,
          ipHash: signals.ipHash,
          metadata: { timezone: user.timezone },
        },
        tx
      );

      return {
        ok: true,
        user,
        sessionId,
        coupleId: matchedInviteCoupleId ?? null,
        partnerAId,
      };
    });

    if (!outcome.ok) {
      return jsonNoStore({ error: outcome.error }, outcome.status);
    }

    if (outcome.coupleId && outcome.partnerAId) {
      try {
        const localDate = getLocalDateInfo(outcome.user.timezone).localDate;
        await delCacheKeys(
          `today:${outcome.partnerAId}`,
          `today:${outcome.partnerAId}:${localDate}`,
          `feed:${outcome.coupleId}`,
          `feed:${outcome.coupleId}:p1`
        );
      } catch (cacheErr) {
        console.warn(
          JSON.stringify(
            redactSensitive({
              type: "register_pair_cache_invalidation_error",
              error: cacheErr,
            })
          )
        );
      }
    }

    const accessToken = signAccessToken({
      userId: outcome.user.id,
      coupleId: outcome.coupleId,
      sessionId: outcome.sessionId,
    });
    const sanitizedUser = sanitizeUser(outcome.user);

    if (isNativeClientRequest(req)) {
      return jsonNoStore(
        {
          user: sanitizedUser,
          coupleId: outcome.coupleId,
          tokens: {
            accessToken,
            refreshToken,
            expiresIn: ACCESS_TOKEN_TTL_SECONDS,
          },
        },
        201
      );
    }

    const res = jsonNoStore(
      {
        user: sanitizedUser,
        coupleId: outcome.coupleId,
      },
      201
    );
    setAuthCookies(res, accessToken, refreshToken);
    return res;
  } catch (err) {
    const pgCode =
      typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: unknown }).code)
        : undefined;
    if (pgCode === "23505") {
      return jsonNoStore({ error: "Account already exists" }, 409);
    }

    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_register_error",
          error: err,
        })
      )
    );
    return jsonNoStore({ error: "Registration failed" }, 500);
  }
}
