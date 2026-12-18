import type { NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/cache/redis";
import {
  AuthError,
  applyRefreshedCookies,
  jsonNoStore,
  rotateSessionFromRefreshToken,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { parseJsonBody, refreshTokenSchema } from "@/lib/security/schemas";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  getCookieFromRequest,
  getRequestSignals,
  isNativeClientRequest,
} from "@/lib/security/session";

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const signals = getRequestSignals(req);
  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:refresh:${signals.ipHash}`, 30, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_refresh_ratelimit_error",
          error: err,
        })
      )
    );
    return jsonNoStore({ error: "Service temporarily unavailable" }, 503);
  }

  if (!rl.allowed) {
    await writeAuditLog({
      action: "auth.refresh.rate_limited",
      target: "auth/refresh",
      ipHash: signals.ipHash,
    });
    return jsonNoStore(
      { error: "Too many refresh attempts" },
      429,
      { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
    );
  }

  const isNative = isNativeClientRequest(req);
  const cookieRefreshToken = getCookieFromRequest(req, REFRESH_COOKIE_NAME);
  const contentType = req.headers.get("content-type")?.toLowerCase() ?? "";
  const expectsJsonBody =
    isNative || (contentType.includes("application/json") && !cookieRefreshToken);

  let refreshToken: string;
  if (expectsJsonBody) {
    const parsed = await parseJsonBody(req, refreshTokenSchema, 4096);
    if (!parsed.ok) {
      return parsed.response;
    }
    refreshToken = parsed.data.refreshToken;
  } else {
    if (!cookieRefreshToken) {
      return jsonNoStore({ error: "Refresh token required" }, 401);
    }
    refreshToken = cookieRefreshToken;
  }

  try {
    const ctx = await rotateSessionFromRefreshToken(refreshToken, signals);

    if (isNative) {
      return jsonNoStore(
        {
          coupleId: ctx.coupleId,
          tokens: {
            accessToken: ctx.refreshedCookies!.accessToken,
            refreshToken: ctx.refreshedCookies!.refreshToken!,
            expiresIn: ACCESS_TOKEN_TTL_SECONDS,
          },
        },
        200
      );
    }

    return applyRefreshedCookies(
      jsonNoStore({ ok: true, coupleId: ctx.coupleId }, 200),
      ctx
    );
  } catch (err) {
    if (err instanceof AuthError) {
      const res = jsonNoStore({ error: err.message }, err.status);
      if (!isNative) {
        clearAuthCookies(res);
      }
      return res;
    }

    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_refresh_error",
          error: err,
        })
      )
    );
    return jsonNoStore({ error: "Session refresh failed" }, 500);
  }
}
