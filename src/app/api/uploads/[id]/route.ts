import { NextResponse, type NextRequest } from "next/server";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { canAccessUpload, parseUploadId } from "@/lib/security/magic-bytes";
import { getRequestSignals } from "@/lib/security/session";
import { getStorageAdapter } from "@/lib/storage/adapter";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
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

  const { id: rawId } = await context.params;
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

  try {
    const data = await getStorageAdapter().get(parsed.id);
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
