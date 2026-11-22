import { NextResponse, type NextRequest } from "next/server";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
  type AuthContext,
} from "@/lib/security/auth-guard";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import {
  canAccessUpload,
  parseAvatarUploadId,
  parseUploadId,
} from "@/lib/security/magic-bytes";
import { getRequestSignals, timingSafeEqualSecret } from "@/lib/security/session";
import { getStorageAdapter } from "@/lib/storage/adapter";

async function serveWebpUpload(
  storageKey: string,
  auth: AuthContext
): Promise<NextResponse> {
  try {
    const data = await getStorageAdapter().get(storageKey);
    if (!data) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Upload not found" }, 404),
        auth
      );
    }

    const res = new NextResponse(new Uint8Array(data), {
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": String(data.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
      },
    });
    return applyRefreshedCookies(res, auth);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "upload_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load upload" }, 500),
      auth
    );
  }
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: rawId } = await context.params;
  const parsedAvatar = parseAvatarUploadId(rawId);

  if (parsedAvatar) {
    const authResult = await authenticateRequest(req, { requirePaired: false });
    if (!authResult.ok) {
      return authResult.response;
    }

    const auth = authResult.auth;
    const isOwner = timingSafeEqualSecret(
      parsedAvatar.userId,
      auth.userId.trim().toLowerCase()
    );

    if (!isOwner) {
      const partnerRes = await query(
        `
        SELECT 1
        FROM couples
        WHERE (partner_a_id = $1 AND partner_b_id = $2)
           OR (partner_a_id = $2 AND partner_b_id = $1)
        LIMIT 1
        `,
        [auth.userId, parsedAvatar.userId]
      );

      if (partnerRes.rows.length === 0) {
        const signals = getRequestSignals(req);
        await writeAuditLog({
          actorUserId: auth.userId,
          action: "media.avatar.forbidden",
          target: `upload:${parsedAvatar.id}`,
          ipHash: signals.ipHash,
        });
        return applyRefreshedCookies(
          jsonNoStore({ error: "Forbidden" }, 403),
          auth
        );
      }
    }

    return serveWebpUpload(parsedAvatar.id, auth);
  }

  const authResult = await authenticateRequest(req, { requirePaired: true });
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  if (!auth.coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const parsed = parseUploadId(rawId);
  if (!parsed) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid upload identifier" }, 400),
      auth
    );
  }

  if (!canAccessUpload(auth.coupleId, parsed.coupleId)) {
    const signals = getRequestSignals(req);
    await writeAuditLog({
      actorUserId: auth.userId,
      action: "media.upload.forbidden",
      target: `upload:${parsed.id}`,
      ipHash: signals.ipHash,
    });
    return applyRefreshedCookies(
      jsonNoStore({ error: "Forbidden" }, 403),
      auth
    );
  }

  return serveWebpUpload(parsed.id, auth);
}
