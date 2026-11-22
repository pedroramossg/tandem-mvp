import type { NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/cache/redis";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import {
  MAX_MULTIPART_BODY_BYTES,
  MAX_UPLOAD_BYTES,
} from "@/lib/security/magic-bytes";
import { getRequestSignals } from "@/lib/security/session";
import {
  UploadValidationError,
  processAndStoreAvatarUpload,
  processAndStoreUpload,
} from "@/lib/storage/adapter";

const ALLOWED_DECLARED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/avif",
  "application/octet-stream",
]);

class BodyTooLargeError extends Error {
  constructor() {
    super("Request payload exceeds 5MB limit");
    this.name = "BodyTooLargeError";
  }
}

async function readBoundedBytes(
  req: NextRequest,
  maxBytes: number
): Promise<Buffer> {
  if (!req.body) {
    return Buffer.alloc(0);
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError();
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks, total);
}

function isFileLike(value: FormDataEntryValue | null): value is File {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof value.arrayBuffer === "function" &&
    typeof value.size === "number"
  );
}

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const urlScope = req.nextUrl.searchParams.get("scope")?.trim().toLowerCase();
  const authResult = await authenticateRequest(req, { requirePaired: false });
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const signals = getRequestSignals(req);

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:upload:${auth.userId}`, 30, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "upload_ratelimit_error",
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
      action: "media.upload.rate_limited",
      target: "api/uploads",
      ipHash: signals.ipHash,
    });
    return applyRefreshedCookies(
      jsonNoStore(
        { error: "Too many uploads, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const contentType = req.headers.get("content-type")?.trim() ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Expected multipart/form-data upload" }, 400),
      auth
    );
  }

  const contentLengthRaw = req.headers.get("content-length");
  if (contentLengthRaw !== null) {
    const contentLength = Number(contentLengthRaw);
    if (
      !Number.isFinite(contentLength) ||
      contentLength < 0 ||
      contentLength > MAX_MULTIPART_BODY_BYTES
    ) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "File exceeds 5MB maximum size" }, 413),
        auth
      );
    }
  }

  let formData: FormData;
  try {
    const bodyBytes = await readBoundedBytes(req, MAX_MULTIPART_BODY_BYTES);
    if (bodyBytes.length === 0) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Empty multipart payload" }, 400),
        auth
      );
    }
    formData = await new Response(new Uint8Array(bodyBytes), {
      headers: { "content-type": contentType },
    }).formData();
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "File exceeds 5MB maximum size" }, 413),
        auth
      );
    }
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid multipart form payload" }, 400),
      auth
    );
  }

  const scopeEntry = formData.get("scope");
  const formScope =
    typeof scopeEntry === "string" ? scopeEntry.trim().toLowerCase() : "";
  const isAvatarScope = urlScope === "avatar" || formScope === "avatar";

  if (!isAvatarScope && !auth.coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const entry = formData.get("file") ?? formData.get("image");
  if (!isFileLike(entry)) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Image file field is required" }, 400),
      auth
    );
  }

  if (entry.size === 0) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Empty image upload" }, 400),
      auth
    );
  }

  if (entry.size > MAX_UPLOAD_BYTES) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "File exceeds 5MB maximum size" }, 413),
      auth
    );
  }

  const declaredMime = entry.type.trim().toLowerCase();
  if (declaredMime && !ALLOWED_DECLARED_MIME_TYPES.has(declaredMime)) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Unsupported image MIME type" }, 400),
      auth
    );
  }

  try {
    const fileBuf = Buffer.from(await entry.arrayBuffer());
    const stored = isAvatarScope
      ? await processAndStoreAvatarUpload(fileBuf, auth.userId)
      : await processAndStoreUpload(fileBuf, auth.coupleId!);

    await writeAuditLog({
      actorUserId: auth.userId,
      action: isAvatarScope ? "media.avatar.created" : "media.upload.created",
      target: `upload:${stored.id}`,
      ipHash: signals.ipHash,
      metadata: {
        ...(isAvatarScope ? { scope: "avatar" } : { coupleId: auth.coupleId }),
        sourceType: stored.sourceType,
        sizeBytes: stored.size,
      },
    });

    const res = jsonNoStore(
      {
        id: stored.id,
        url: stored.url,
        contentType: stored.contentType,
        size: stored.size,
      },
      201
    );
    return applyRefreshedCookies(res, auth);
  } catch (err) {
    if (err instanceof UploadValidationError) {
      return applyRefreshedCookies(
        jsonNoStore({ error: err.message }, err.status),
        auth
      );
    }

    console.error(
      JSON.stringify(
        redactSensitive({
          type: "upload_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to process image upload" }, 500),
      auth
    );
  }
}
