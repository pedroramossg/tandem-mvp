import type { NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/cache/redis";
import { withTransaction } from "@/lib/db/pool";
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
  REFRESH_TOKEN_TTL_SECONDS,
  generateRefreshToken,
  getRequestSignals,
  setAuthCookies,
  sha256Hex,
  signAccessToken,
  timingSafeEqualSecret,
} from "@/lib/security/session";

const REGISTER_LOCK_KEY = 746164656;

type RegisterTxOutcome =
  | {
      ok: true;
      user: PublicUserRow;
      sessionId: string;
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

  if (!timingSafeEqualSecret(parsed.data.inviteSecret, expectedInviteSecret)) {
    await writeAuditLog({
      action: "auth.register.invalid_invite",
      target: "auth/register",
      ipHash: signals.ipHash,
      metadata: { email: parsed.data.email },
    });
    return jsonNoStore({ error: "Invalid invite secret" }, 403);
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const refreshToken = generateRefreshToken();
  const refreshHash = sha256Hex(refreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000);
  const timezone = parsed.data.timezone ?? "America/Sao_Paulo";

  try {
    const outcome = await withTransaction<RegisterTxOutcome>(async (tx) => {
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

      const userInsert = await tx.query<PublicUserRow>(
        `
        INSERT INTO users (email, display_name, password_hash, timezone)
        VALUES ($1, $2, $3, $4)
        RETURNING
          id,
          email,
          display_name,
          avatar_url,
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

      return { ok: true, user, sessionId };
    });

    if (!outcome.ok) {
      return jsonNoStore({ error: outcome.error }, outcome.status);
    }

    const accessToken = signAccessToken({
      userId: outcome.user.id,
      coupleId: null,
      sessionId: outcome.sessionId,
    });

    const res = jsonNoStore(
      {
        user: sanitizeUser(outcome.user),
        coupleId: null,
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
