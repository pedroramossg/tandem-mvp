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
import {
  burnPasswordVerifyTime,
  verifyPassword,
} from "@/lib/security/password";
import { loginSchema, parseJsonBody } from "@/lib/security/schemas";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  generateRefreshToken,
  getRequestSignals,
  isNativeClientRequest,
  setAuthCookies,
  sha256Hex,
  signAccessToken,
} from "@/lib/security/session";

interface LoginUserRow extends PublicUserRow {
  password_hash: string;
  couple_id: string | null;
}

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const parsed = await parseJsonBody(req, loginSchema);
  if (!parsed.ok) {
    return parsed.response;
  }

  const signals = getRequestSignals(req);
  const emailHash = sha256Hex(parsed.data.email);
  const ipKey = `rl:login:ip:${signals.ipHash}`;
  const acctKey = `rl:login:acct:${signals.ipHash}:${emailHash}`;
  const acctLockKey = `rl:login:acct-lock:${emailHash}`;

  let ipRl: Awaited<ReturnType<typeof checkRateLimit>>;
  let acctRl: Awaited<ReturnType<typeof checkRateLimit>>;
  let acctLockRl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    [ipRl, acctRl, acctLockRl] = await Promise.all([
      checkRateLimit(ipKey, 60, 900),
      checkRateLimit(acctKey, 5, 900),
      checkRateLimit(acctLockKey, 10, 900),
    ]);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_login_ratelimit_error",
          error: err,
        })
      )
    );
    return jsonNoStore({ error: "Service temporarily unavailable" }, 503);
  }

  if (!ipRl.allowed || !acctRl.allowed || !acctLockRl.allowed) {
    const retryAfter = Math.max(
      1,
      !acctLockRl.allowed
        ? acctLockRl.resetInSeconds
        : !acctRl.allowed
          ? acctRl.resetInSeconds
          : ipRl.resetInSeconds
    );
    await writeAuditLog({
      action: "auth.login.rate_limited",
      target: "auth/login",
      ipHash: signals.ipHash,
      metadata: { email: parsed.data.email },
    });
    return jsonNoStore(
      { error: "Too many login attempts" },
      429,
      { "Retry-After": String(retryAfter) }
    );
  }

  try {
    const userRes = await query<LoginUserRow>(
      `
      SELECT
        u.id,
        u.email,
        u.display_name,
        u.password_hash,
        u.avatar_url,
        u.accent_color,
        u.avatar_ring_color,
        u.timezone,
        u.daily_water_goal_ml,
        u.daily_kcal_target,
        u.notification_prefs,
        u.onboarding_completed,
        u.created_at,
        c.id AS couple_id
      FROM users u
      LEFT JOIN couples c
        ON c.partner_a_id = u.id OR c.partner_b_id = u.id
      WHERE u.email = $1
      LIMIT 1
      `,
      [parsed.data.email]
    );

    const user = userRes.rows[0];
    if (!user) {
      await burnPasswordVerifyTime(parsed.data.password);
      await writeAuditLog({
        actorUserId: null,
        action: "auth.login.failed",
        target: "auth/login",
        ipHash: signals.ipHash,
        metadata: { email: parsed.data.email },
      });
      return jsonNoStore({ error: "Invalid email or password" }, 401);
    }

    const passwordMatches = await verifyPassword(
      user.password_hash,
      parsed.data.password
    );
    if (!passwordMatches) {
      await writeAuditLog({
        actorUserId: user.id,
        action: "auth.login.failed",
        target: `user:${user.id}`,
        ipHash: signals.ipHash,
      });
      return jsonNoStore({ error: "Invalid email or password" }, 401);
    }

    const refreshToken = generateRefreshToken();
    const refreshHash = sha256Hex(refreshToken);
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000);

    const sessionId = await withTransaction(async (tx) => {
      const sessionInsert = await tx.query<{ id: string }>(
        `
        INSERT INTO sessions (user_id, refresh_token_hash, ip_hash, user_agent_hash, expires_at)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [user.id, refreshHash, signals.ipHash, signals.userAgentHash, expiresAt]
      );

      const createdSessionId = sessionInsert.rows[0]?.id;
      if (!createdSessionId) {
        throw new Error("Failed to create session record");
      }

      await writeAuditLog(
        {
          actorUserId: user.id,
          action: "auth.login.success",
          target: `session:${createdSessionId}`,
          ipHash: signals.ipHash,
        },
        tx
      );

      return createdSessionId;
    });

    try {
      await delCacheKeys(acctKey, acctLockKey);
    } catch {
      // Cache key cleanup failure must not block login.
    }

    const coupleId = user.couple_id ?? null;
    const accessToken = signAccessToken({
      userId: user.id,
      coupleId,
      sessionId,
    });
    const sanitizedUser = sanitizeUser(user);

    if (isNativeClientRequest(req)) {
      return jsonNoStore(
        {
          user: sanitizedUser,
          coupleId,
          tokens: {
            accessToken,
            refreshToken,
            expiresIn: ACCESS_TOKEN_TTL_SECONDS,
          },
        },
        200
      );
    }

    const res = jsonNoStore(
      {
        user: sanitizedUser,
        coupleId,
      },
      200
    );
    setAuthCookies(res, accessToken, refreshToken);
    return res;
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_login_error",
          error: err,
        })
      )
    );
    return jsonNoStore({ error: "Login failed" }, 500);
  }
}
