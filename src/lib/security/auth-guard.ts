import { NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/db/pool";
import type { TransactionClient } from "@/lib/db/tx";
import {
  normalizeAppAccent,
  normalizeAvatarRingColor,
  type AppAccentId,
  type AvatarRingColorId,
} from "@/lib/theme/appearance";
import { redactSensitive, writeAuditLog } from "./logger";
import { getServiceAuth } from "./service-context";
import {
  ACCESS_COOKIE_NAME,
  NO_STORE_HEADERS,
  REFRESH_COOKIE_NAME,
  REFRESH_TOKEN_TTL_SECONDS,
  extractBearerToken,
  generateInviteCode,
  generateRefreshToken,
  getCookieFromRequest,
  getRequestSignals,
  setAuthCookies,
  sha256Hex,
  signAccessToken,
  verifyAccessTokenDetailed,
} from "./session";

export interface AuthContext {
  userId: string;
  coupleId: string | null;
  sessionId: string;
  authMethod?: "cookie" | "bearer" | "service";
  refreshedCookies?: {
    accessToken: string;
    refreshToken?: string;
  };
}

export interface PairedAuthContext extends AuthContext {
  coupleId: string;
}

export class AuthError extends Error {
  readonly status: 401 | 403;
  readonly code: string;

  constructor(
    message: string,
    status: 401 | 403 = 401,
    code = "UNAUTHORIZED"
  ) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

interface SessionLookupRow {
  id: string;
  user_id: string;
  ip_hash: string;
  user_agent_hash: string;
  expires_at: string | Date;
  revoked_at: string | Date | null;
  couple_id: string | null;
}

interface LockedSessionRow {
  id: string;
  user_id: string;
  ip_hash: string;
  user_agent_hash: string;
  expires_at: string | Date;
  revoked_at: string | Date | null;
}

export interface PublicUserRow {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  accent_color?: string | null;
  avatar_ring_color?: string | null;
  timezone: string;
  daily_water_goal_ml: number;
  daily_kcal_target: number | null;
  notification_prefs: Record<string, unknown>;
  onboarding_completed: boolean;
  created_at: string | Date;
}

export interface SanitizedUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  accentColor: AppAccentId;
  avatarRingColor: AvatarRingColorId;
  timezone: string;
  dailyWaterGoalMl: number;
  dailyKcalTarget: number | null;
  notificationPrefs: Record<string, unknown>;
  onboardingCompleted: boolean;
  createdAt: string;
}

export function sanitizeUser(row: PublicUserRow): SanitizedUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    accentColor: normalizeAppAccent(row.accent_color),
    avatarRingColor: normalizeAvatarRingColor(row.avatar_ring_color),
    timezone: row.timezone,
    dailyWaterGoalMl: row.daily_water_goal_ml,
    dailyKcalTarget: row.daily_kcal_target,
    notificationPrefs: row.notification_prefs,
    onboardingCompleted: row.onboarding_completed,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

export function jsonNoStore<T>(
  body: T,
  status = 200,
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

export function applyRefreshedCookies(
  res: NextResponse,
  auth: AuthContext
): NextResponse {
  if (auth.refreshedCookies) {
    setAuthCookies(
      res,
      auth.refreshedCookies.accessToken,
      auth.refreshedCookies.refreshToken
    );
  }
  return res;
}

async function rotateFromRefreshToken(
  refreshToken: string,
  signals: { ipHash: string; userAgentHash: string }
): Promise<AuthContext> {
  const refreshHash = sha256Hex(refreshToken);

  type RotationResult =
    | { ok: true; context: AuthContext }
    | { ok: false; message: string; code: string };

  const outcome = await withTransaction<RotationResult>(async (tx) => {
    const res = await tx.query<LockedSessionRow>(
      `
      SELECT id, user_id, ip_hash, user_agent_hash, expires_at, revoked_at
      FROM sessions
      WHERE refresh_token_hash = $1
      FOR UPDATE
      `,
      [refreshHash]
    );

    const row = res.rows[0];
    if (!row) {
      return {
        ok: false,
        message: "Invalid session",
        code: "SESSION_NOT_FOUND",
      };
    }

    if (row.revoked_at !== null) {
      // Refresh token reuse indicates theft: revoke all active sessions for this user.
      await tx.query(
        `UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
        [row.user_id]
      );
      await writeAuditLog(
        {
          actorUserId: row.user_id,
          action: "auth.session.reuse_detected",
          target: `session:${row.id}`,
          ipHash: signals.ipHash,
        },
        tx
      );
      return {
        ok: false,
        message: "Session revoked",
        code: "REFRESH_REUSE_DETECTED",
      };
    }

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      return {
        ok: false,
        message: "Session expired",
        code: "SESSION_EXPIRED",
      };
    }

    if (row.user_agent_hash !== signals.userAgentHash) {
      await tx.query(
        `UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL`,
        [row.id]
      );
      await writeAuditLog(
        {
          actorUserId: row.user_id,
          action: "auth.session.ua_mismatch",
          target: `session:${row.id}`,
          ipHash: signals.ipHash,
        },
        tx
      );
      return {
        ok: false,
        message: "Session device mismatch",
        code: "SESSION_DEVICE_MISMATCH",
      };
    }

    if (row.ip_hash !== signals.ipHash) {
      await writeAuditLog(
        {
          actorUserId: row.user_id,
          action: "auth.session.ip_changed",
          target: `session:${row.id}`,
          ipHash: signals.ipHash,
        },
        tx
      );
    }

    const coupleRes = await tx.query<{ id: string }>(
      `
      SELECT id
      FROM couples
      WHERE partner_a_id = $1 OR partner_b_id = $1
      LIMIT 1
      `,
      [row.user_id]
    );
    const coupleId = coupleRes.rows[0]?.id ?? null;

    const newRefreshToken = generateRefreshToken();
    const newRefreshHash = sha256Hex(newRefreshToken);
    const newExpiresAt = new Date(
      Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000
    );

    const revokedOld = await tx.query<{ id: string }>(
      `
      UPDATE sessions
      SET revoked_at = NOW()
      WHERE id = $1 AND refresh_token_hash = $2 AND revoked_at IS NULL
      RETURNING id
      `,
      [row.id, refreshHash]
    );
    if (revokedOld.rows.length === 0) {
      await tx.query(
        `UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`,
        [row.user_id]
      );
      await writeAuditLog(
        {
          actorUserId: row.user_id,
          action: "auth.session.reuse_detected",
          target: `session:${row.id}`,
          ipHash: signals.ipHash,
        },
        tx
      );
      return {
        ok: false,
        message: "Session revoked",
        code: "REFRESH_REUSE_DETECTED",
      };
    }

    const insertedSession = await tx.query<{ id: string }>(
      `
      INSERT INTO sessions (user_id, refresh_token_hash, ip_hash, user_agent_hash, expires_at)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id
      `,
      [
        row.user_id,
        newRefreshHash,
        signals.ipHash,
        signals.userAgentHash,
        newExpiresAt,
      ]
    );
    const newSessionId = insertedSession.rows[0]?.id;
    if (!newSessionId) {
      throw new Error("Failed to rotate session record");
    }

    const newAccessToken = signAccessToken({
      userId: row.user_id,
      coupleId,
      sessionId: newSessionId,
    });

    return {
      ok: true,
      context: {
        userId: row.user_id,
        coupleId,
        sessionId: newSessionId,
        refreshedCookies: {
          accessToken: newAccessToken,
          refreshToken: newRefreshToken,
        },
      },
    };
  });

  if (!outcome.ok) {
    throw new AuthError(outcome.message, 401, outcome.code);
  }
  return outcome.context;
}

/**
 * Rotates a refresh token into a new session and fresh access/refresh token pair.
 */
export async function rotateSessionFromRefreshToken(
  refreshToken: string,
  signals: { ipHash: string; userAgentHash: string }
): Promise<AuthContext> {
  return rotateFromRefreshToken(refreshToken, signals);
}

async function verifyActiveSessionInDb(
  sessionId: string,
  userId: string,
  signals: { ipHash: string; userAgentHash: string }
): Promise<SessionLookupRow> {
  const sessionRes = await query<SessionLookupRow>(
    `
    SELECT
      s.id,
      s.user_id,
      s.ip_hash,
      s.user_agent_hash,
      s.expires_at,
      s.revoked_at,
      c.id AS couple_id
    FROM sessions s
    LEFT JOIN couples c
      ON c.partner_a_id = s.user_id OR c.partner_b_id = s.user_id
    WHERE s.id = $1 AND s.user_id = $2
    LIMIT 1
    `,
    [sessionId, userId]
  );

  const row = sessionRes.rows[0];
  if (
    !row ||
    row.revoked_at !== null ||
    new Date(row.expires_at).getTime() <= Date.now()
  ) {
    throw new AuthError(
      "Session expired or revoked",
      401,
      "SESSION_INVALID"
    );
  }

  if (row.user_agent_hash !== signals.userAgentHash) {
    await query(
      `UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL`,
      [row.id]
    );
    await writeAuditLog({
      actorUserId: row.user_id,
      action: "auth.session.ua_mismatch",
      target: `session:${row.id}`,
      ipHash: signals.ipHash,
    });
    throw new AuthError(
      "Session device mismatch",
      401,
      "SESSION_DEVICE_MISMATCH"
    );
  }

  if (row.ip_hash !== signals.ipHash) {
    await query(
      `UPDATE sessions SET ip_hash = $1 WHERE id = $2 AND revoked_at IS NULL`,
      [signals.ipHash, row.id]
    );
    await writeAuditLog({
      actorUserId: row.user_id,
      action: "auth.session.ip_changed",
      target: `session:${row.id}`,
      ipHash: signals.ipHash,
    });
  }

  return row;
}

export interface DetachCoupleResult {
  coupleId: string | null;
  remainingPartnerId: string | null;
  remainingPartnerTimezone: string | null;
}

/**
 * Safely detaches `userId` from their active couple inside an open transaction.
 * Promotes a remaining `partner_b` to `partner_a_id` with a fresh invite code so
 * `partner_a_id ON DELETE CASCADE` never deletes the remaining partner's data.
 */
export async function detachUserFromCouple(
  tx: Pick<TransactionClient, "query">,
  userId: string
): Promise<DetachCoupleResult> {
  const coupleRes = await tx.query<{
    id: string;
    partner_a_id: string;
    partner_b_id: string | null;
  }>(
    `
    SELECT id, partner_a_id, partner_b_id
    FROM couples
    WHERE partner_a_id = $1 OR partner_b_id = $1
    FOR UPDATE
    `,
    [userId]
  );

  const couple = coupleRes.rows[0];
  if (!couple) {
    return {
      coupleId: null,
      remainingPartnerId: null,
      remainingPartnerTimezone: null,
    };
  }

  let remainingPartnerId: string | null = null;
  if (couple.partner_b_id !== null) {
    const inviteCode = generateInviteCode();
    const inviteCodeHash = sha256Hex(inviteCode);

    if (couple.partner_a_id === userId) {
      remainingPartnerId = couple.partner_b_id;
      await tx.query(
        `
        UPDATE couples
        SET partner_a_id = $1,
            partner_b_id = NULL,
            couple_streak = 0,
            last_both_completed_date = NULL,
            invite_code_hash = $2,
            invite_code_preview = $3
        WHERE id = $4
        `,
        [remainingPartnerId, inviteCodeHash, inviteCode, couple.id]
      );
    } else {
      remainingPartnerId = couple.partner_a_id;
      await tx.query(
        `
        UPDATE couples
        SET partner_b_id = NULL,
            couple_streak = 0,
            last_both_completed_date = NULL,
            invite_code_hash = $1,
            invite_code_preview = $2
        WHERE id = $3
        `,
        [inviteCodeHash, inviteCode, couple.id]
      );
    }
  } else {
    await tx.query(`DELETE FROM couples WHERE id = $1`, [couple.id]);
  }

  let remainingPartnerTimezone: string | null = null;
  if (remainingPartnerId) {
    const partnerRes = await tx.query<{ timezone: string | null }>(
      `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
      [remainingPartnerId]
    );
    remainingPartnerTimezone = partnerRes.rows[0]?.timezone ?? null;
  }

  return {
    coupleId: couple.id,
    remainingPartnerId,
    remainingPartnerTimezone,
  };
}

/**
 * Verifies the caller's session via `Authorization: Bearer` token, `tandem_access` cookie,
 * or transparent `tandem_refresh` rotation, enforcing non-revoked DB sessions and device
 * signal binding. Throws `AuthError` (401) on failure.
 */
export async function requireAuth(req: Request): Promise<AuthContext> {
  const serviceAuth = getServiceAuth(req);
  if (serviceAuth) {
    return serviceAuth;
  }

  const bearerToken = extractBearerToken(req);
  if (bearerToken !== null) {
    const checked = verifyAccessTokenDetailed(bearerToken);
    if (!checked.ok) {
      throw new AuthError(
        checked.reason === "expired"
          ? "Session expired"
          : "Invalid session token",
        401,
        checked.reason === "expired" ? "TOKEN_EXPIRED" : "INVALID_TOKEN"
      );
    }

    const signals = getRequestSignals(req);
    const row = await verifyActiveSessionInDb(
      checked.payload.sessionId,
      checked.payload.userId,
      signals
    );

    return {
      userId: row.user_id,
      coupleId: row.couple_id ?? null,
      sessionId: row.id,
      authMethod: "bearer",
    };
  }

  const accessToken = getCookieFromRequest(req, ACCESS_COOKIE_NAME);
  const refreshToken = getCookieFromRequest(req, REFRESH_COOKIE_NAME);

  if (!accessToken && !refreshToken) {
    throw new AuthError("Authentication required", 401, "UNAUTHENTICATED");
  }

  if (accessToken) {
    const checked = verifyAccessTokenDetailed(accessToken);
    if (!checked.ok) {
      if (checked.reason === "invalid") {
        throw new AuthError("Invalid session token", 401, "INVALID_TOKEN");
      }
      if (!refreshToken) {
        throw new AuthError("Session expired", 401, "TOKEN_EXPIRED");
      }
      const rotated = await rotateFromRefreshToken(
        refreshToken,
        getRequestSignals(req)
      );
      return { ...rotated, authMethod: "cookie" };
    }

    const signals = getRequestSignals(req);
    const row = await verifyActiveSessionInDb(
      checked.payload.sessionId,
      checked.payload.userId,
      signals
    );

    const tokenAgeSec = Math.floor(Date.now() / 1000) - checked.payload.iat;
    if (tokenAgeSec >= 3600) {
      const remainingMs = new Date(row.expires_at).getTime() - Date.now();
      if (remainingMs < 390 * 24 * 60 * 60 * 1000) {
        await query(
          `UPDATE sessions SET expires_at = $1 WHERE id = $2 AND revoked_at IS NULL`,
          [new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000), row.id]
        );
      }

      return {
        userId: row.user_id,
        coupleId: row.couple_id ?? null,
        sessionId: row.id,
        authMethod: "cookie",
        refreshedCookies: {
          accessToken: signAccessToken({
            userId: row.user_id,
            coupleId: row.couple_id ?? null,
            sessionId: row.id,
          }),
          ...(refreshToken ? { refreshToken } : {}),
        },
      };
    }

    return {
      userId: row.user_id,
      coupleId: row.couple_id ?? null,
      sessionId: row.id,
      authMethod: "cookie",
    };
  }

  if (refreshToken) {
    const rotated = await rotateFromRefreshToken(
      refreshToken,
      getRequestSignals(req)
    );
    return { ...rotated, authMethod: "cookie" };
  }

  throw new AuthError("Authentication required", 401, "UNAUTHENTICATED");
}

/**
 * Requires both an authenticated session and an active `coupleId` membership.
 */
export async function requirePairedAuth(
  req: Request
): Promise<PairedAuthContext> {
  const auth = await requireAuth(req);
  if (!auth.coupleId) {
    throw new AuthError(
      "Couple pairing required",
      403,
      "COUPLE_NOT_PAIRED"
    );
  }
  return auth as PairedAuthContext;
}

/**
 * Route-handler wrapper that converts `AuthError` and unexpected auth errors into safe no-store responses.
 */
export async function authenticateRequest(
  req: Request,
  options: { requirePaired?: boolean } = {}
): Promise<
  { ok: true; auth: AuthContext } | { ok: false; response: NextResponse }
> {
  try {
    const auth = options.requirePaired
      ? await requirePairedAuth(req)
      : await requireAuth(req);
    return { ok: true, auth };
  } catch (err) {
    if (err instanceof AuthError) {
      return {
        ok: false,
        response: jsonNoStore({ error: err.message }, err.status),
      };
    }
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_guard_error",
          error: err,
        })
      )
    );
    return {
      ok: false,
      response: jsonNoStore({ error: "Authentication check failed" }, 500),
    };
  }
}
