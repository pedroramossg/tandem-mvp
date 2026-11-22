import { timingSafeEqualSecret } from "./session";

export type SafeImageType = "jpeg" | "png" | "webp" | "avif";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_MULTIPART_BODY_BYTES = MAX_UPLOAD_BYTES + 64 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const UPLOAD_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/i;

export const AVATAR_UPLOAD_ID_PATTERN =
  /^avatar_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/i;

export interface ParsedUploadId {
  id: string;
  coupleId: string;
  fileUuid: string;
}

export interface ParsedAvatarUploadId {
  id: string;
  userId: string;
  fileUuid: string;
}

function hasPrefixBytes(buf: Buffer, expected: readonly number[]): boolean {
  if (buf.length < expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (buf[i] !== expected[i]) {
      return false;
    }
  }
  return true;
}

function isAvifIsoBmff(buf: Buffer): boolean {
  if (buf.length < 12) {
    return false;
  }
  if (buf.subarray(4, 8).toString("ascii") !== "ftyp") {
    return false;
  }

  const majorBrand = buf.subarray(8, 12).toString("ascii");
  if (majorBrand === "avif" || majorBrand === "avis") {
    return true;
  }

  if (majorBrand !== "mif1" && majorBrand !== "msf1") {
    return false;
  }

  const boxSize = buf.readUInt32BE(0);
  const scanEnd =
    boxSize >= 16 ? Math.min(boxSize, buf.length) : buf.length;

  for (let offset = 16; offset + 4 <= scanEnd; offset += 4) {
    const brand = buf.subarray(offset, offset + 4).toString("ascii");
    if (brand === "avif" || brand === "avis") {
      return true;
    }
  }

  return false;
}

/**
 * Inspects leading Magic Bytes of a file buffer and returns the verified image format,
 * or `null` for unsupported, spoofed, or dangerous payloads (SVG, HTML, PHP, GIF, etc.).
 */
export function detectSafeImageType(buf: Buffer): SafeImageType | null {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    return null;
  }

  // JPEG: FF D8 FF followed by a valid JPEG marker byte (never 0x00 or 0xFF)
  if (
    buf[0] === 0xff &&
    buf[1] === 0xd8 &&
    buf[2] === 0xff &&
    buf[3] !== 0x00 &&
    buf[3] !== 0xff
  ) {
    return "jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (hasPrefixBytes(buf, PNG_SIGNATURE)) {
    return "png";
  }

  // WebP: "RIFF" <4-byte size> "WEBP"
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }

  // AVIF: ISO-BMFF ftyp box with avif/avis major or compatible brand
  if (isAvifIsoBmff(buf)) {
    return "avif";
  }

  return null;
}

/**
 * Validates that a couple identifier matches strict UUID syntax.
 */
export function isValidCoupleUuid(coupleId: string): boolean {
  return typeof coupleId === "string" && UUID_PATTERN.test(coupleId);
}

/**
 * Strictly parses an upload proxy filename (`<coupleUuid>_<fileUuid>.webp`), rejecting
 * path traversal, URL separators, and unexpected extensions.
 */
export function parseUploadId(rawId: string): ParsedUploadId | null {
  if (typeof rawId !== "string" || !UPLOAD_ID_PATTERN.test(rawId)) {
    return null;
  }
  const normalized = rawId.toLowerCase();
  const base = normalized.slice(0, -".webp".length);
  const underscoreIdx = base.indexOf("_");
  if (underscoreIdx <= 0) {
    return null;
  }
  const coupleId = base.slice(0, underscoreIdx);
  const fileUuid = base.slice(underscoreIdx + 1);
  if (!UUID_PATTERN.test(coupleId) || !UUID_PATTERN.test(fileUuid)) {
    return null;
  }
  return {
    id: normalized,
    coupleId,
    fileUuid,
  };
}

/**
 * Constant-time couple ownership check preventing cross-couple upload IDOR.
 */
export function canAccessUpload(
  authCoupleId: string | null | undefined,
  fileCoupleId: string | null | undefined
): boolean {
  if (typeof authCoupleId !== "string" || typeof fileCoupleId !== "string") {
    return false;
  }
  const left = authCoupleId.trim().toLowerCase();
  const right = fileCoupleId.trim().toLowerCase();
  if (!left || !right) {
    return false;
  }
  return timingSafeEqualSecret(left, right);
}

/**
 * Strictly parses an avatar upload proxy filename (`avatar_<userUuid>_<fileUuid>.webp`).
 */
export function parseAvatarUploadId(rawId: string): ParsedAvatarUploadId | null {
  if (typeof rawId !== "string" || !AVATAR_UPLOAD_ID_PATTERN.test(rawId)) {
    return null;
  }
  const normalized = rawId.toLowerCase();
  const base = normalized.slice("avatar_".length, -".webp".length);
  const underscoreIdx = base.indexOf("_");
  if (underscoreIdx <= 0) {
    return null;
  }
  const userId = base.slice(0, underscoreIdx);
  const fileUuid = base.slice(underscoreIdx + 1);
  if (!UUID_PATTERN.test(userId) || !UUID_PATTERN.test(fileUuid)) {
    return null;
  }
  return {
    id: normalized,
    userId,
    fileUuid,
  };
}

/**
 * Checks whether a `/api/uploads/<id>` URL belongs to `userId` in constant time.
 */
export function isOwnedAvatarUrl(url: string, userId: string): boolean {
  if (typeof url !== "string" || typeof userId !== "string") {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed.startsWith("/api/uploads/")) {
    return false;
  }
  const rawId = trimmed.slice("/api/uploads/".length);
  const parsed = parseAvatarUploadId(rawId);
  if (!parsed) {
    return false;
  }
  const normalizedUserId = userId.trim().toLowerCase();
  if (!UUID_PATTERN.test(normalizedUserId)) {
    return false;
  }
  return timingSafeEqualSecret(parsed.userId, normalizedUserId);
}
