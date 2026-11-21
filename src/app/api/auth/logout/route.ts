import type { NextRequest } from "next/server";
import { query } from "@/lib/db/pool";
import { jsonNoStore } from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  getCookieFromRequest,
  getRequestSignals,
  sha256Hex,
  verifyAccessToken,
} from "@/lib/security/session";

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const signals = getRequestSignals(req);
  const accessToken = getCookieFromRequest(req, ACCESS_COOKIE_NAME);
  const refreshToken = getCookieFromRequest(req, REFRESH_COOKIE_NAME);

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
  clearAuthCookies(res);
  return res;
}
