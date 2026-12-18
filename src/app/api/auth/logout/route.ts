import type { NextRequest } from "next/server";
import { query } from "@/lib/db/pool";
import { jsonNoStore } from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  extractBearerToken,
  getCookieFromRequest,
  getRequestSignals,
  isNativeClientRequest,
  sha256Hex,
  verifyAccessToken,
} from "@/lib/security/session";

async function readOptionalRefreshTokenFromBody(
  req: Request
): Promise<string | null> {
  const contentType = req.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    return null;
  }

  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 4096) {
    return null;
  }

  try {
    const raw = await req.text();
    if (!raw || Buffer.byteLength(raw, "utf8") > 4096) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "refreshToken" in parsed &&
      typeof (parsed as { refreshToken?: unknown }).refreshToken === "string"
    ) {
      const trimmed = (parsed as { refreshToken: string }).refreshToken.trim();
      return trimmed.length > 0 && trimmed.length <= 256 ? trimmed : null;
    }
  } catch {
    // Ignore empty or malformed logout payloads.
  }

  return null;
}

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const isNative = isNativeClientRequest(req);
  const signals = getRequestSignals(req);
  const accessToken =
    extractBearerToken(req) ?? getCookieFromRequest(req, ACCESS_COOKIE_NAME);
  let refreshToken = getCookieFromRequest(req, REFRESH_COOKIE_NAME);
  if (!refreshToken) {
    refreshToken = await readOptionalRefreshTokenFromBody(req);
  }

  const verifiedAccess = accessToken ? verifyAccessToken(accessToken) : null;
  const sessionId = verifiedAccess?.sessionId ?? null;
  const refreshHash = refreshToken ? sha256Hex(refreshToken) : null;

  if (sessionId || refreshHash) {
    try {
      const revoked = await query<{ id: string; user_id: string }>(
        `
        UPDATE sessions
        SET revoked_at = NOW()
        WHERE revoked_at IS NULL
          AND (
            ($1::uuid IS NOT NULL AND id = $1::uuid)
            OR ($2::text IS NOT NULL AND refresh_token_hash = $2::text)
          )
        RETURNING id, user_id
        `,
        [sessionId, refreshHash]
      );

      for (const row of revoked.rows) {
        await writeAuditLog({
          actorUserId: row.user_id,
          action: "auth.logout",
          target: `session:${row.id}`,
          ipHash: signals.ipHash,
        });
      }
    } catch (err) {
      console.error(
        JSON.stringify(
          redactSensitive({
            type: "auth_logout_error",
            error: err,
          })
        )
      );
    }
  }

  const res = jsonNoStore({ ok: true }, 200);
  if (!isNative) {
    clearAuthCookies(res);
  }
  return res;
}
