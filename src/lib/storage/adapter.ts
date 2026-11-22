import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
  MAX_UPLOAD_BYTES,
  UUID_PATTERN,
  detectSafeImageType,
  isValidCoupleUuid,
  type SafeImageType,
} from "@/lib/security/magic-bytes";

const SAFE_STORAGE_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const MAX_INPUT_PIXELS = 60_000_000;
const MAX_DIMENSION_PX = 1600;
const AVATAR_DIMENSION_PX = 512;
const WEBP_QUALITY = 82;
const S3_TIMEOUT_MS = 10_000;

export interface StorageAdapter {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
}

export interface StoredUploadResult {
  id: string;
  url: string;
  contentType: "image/webp";
  size: number;
  sourceType: SafeImageType;
}

export class UploadValidationError extends Error {
  readonly status: 400 | 413;
  readonly code: string;

  constructor(
    message: string,
    status: 400 | 413 = 400,
    code = "INVALID_UPLOAD"
  ) {
    super(message);
    this.name = "UploadValidationError";
    this.status = status;
    this.code = code;
  }
}

function assertSafeStorageKey(key: string): string {
  if (
    typeof key !== "string" ||
    key.includes("..") ||
    key.includes("/") ||
    key.includes("\\") ||
    key.includes("\0") ||
    !SAFE_STORAGE_KEY_RE.test(key)
  ) {
    throw new Error("Invalid storage object key");
  }
  return key;
}

export function resolveLocalUploadDir(): string {
  const configured =
    process.env.LOCAL_UPLOAD_DIR?.trim() || process.env.UPLOAD_DIR?.trim();
  return configured || path.join(process.cwd(), "data/uploads");
}

/**
 * Local filesystem storage adapter persisting validated uploads outside `public/`.
 */
export class LocalStorageAdapter implements StorageAdapter {
  private readonly baseDir: string;

  constructor(baseDir: string = resolveLocalUploadDir()) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(key: string): string {
    const safeKey = assertSafeStorageKey(key);
    const target = path.resolve(this.baseDir, safeKey);
    if (!target.startsWith(`${this.baseDir}${path.sep}`)) {
      throw new Error("Storage path escaped upload directory");
    }
    return target;
  }

  async put(key: string, data: Buffer, _contentType: string): Promise<void> {
    const target = this.resolveSafePath(key);
    await fs.mkdir(this.baseDir, { recursive: true });
    await fs.writeFile(target, data, { flag: "wx", mode: 0o640 });
  }

  async get(key: string): Promise<Buffer | null> {
    const target = this.resolveSafePath(key);
    try {
      return await fs.readFile(target);
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : undefined;
      if (code === "ENOENT") {
        return null;
      }
      throw err;
    }
  }
}

export interface S3StorageConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix?: string;
  forcePathStyle?: boolean;
}

function sha256HexBytes(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function encodeRfc3986(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function formatAmzDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

/**
 * Zero-dependency S3-compatible storage adapter (AWS S3 / Cloudflare R2 / MinIO)
 * using AWS Signature Version 4 over `fetch`.
 */
export class S3StorageAdapter implements StorageAdapter {
  private readonly config: S3StorageConfig;

  constructor(config: S3StorageConfig) {
    if (
      !config.bucket.trim() ||
      !config.region.trim() ||
      !config.accessKeyId.trim() ||
      !config.secretAccessKey.trim()
    ) {
      throw new Error("Incomplete S3 storage configuration");
    }
    this.config = config;
  }

  private buildObjectUrl(key: string): URL {
    const safeKey = assertSafeStorageKey(key);
    const prefix = this.config.prefix
      ? this.config.prefix.replace(/^\/+|\/+$/g, "")
      : "";
    const objectKey = prefix ? `${prefix}/${safeKey}` : safeKey;
    const encodedKey = objectKey.split("/").map(encodeRfc3986).join("/");

    const rawEndpoint =
      this.config.endpoint?.trim() ||
      `https://s3.${this.config.region}.amazonaws.com`;
    const endpointUrl = new URL(rawEndpoint);
    const usePathStyle =
      this.config.forcePathStyle ?? Boolean(this.config.endpoint?.trim());

    const basePath = endpointUrl.pathname.replace(/\/+$/, "");
    if (usePathStyle) {
      endpointUrl.pathname = `${basePath}/${encodeRfc3986(this.config.bucket)}/${encodedKey}`;
    } else {
      endpointUrl.hostname = `${this.config.bucket}.${endpointUrl.hostname}`;
      endpointUrl.pathname = `${basePath}/${encodedKey}`;
    }
    return endpointUrl;
  }

  private signHeaders(
    method: "GET" | "PUT",
    url: URL,
    payloadHash: string,
    contentType?: string
  ): Record<string, string> {
    const { amzDate, dateStamp } = formatAmzDate(new Date());

    const headerMap: Record<string, string> = {
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    if (contentType) {
      headerMap["content-type"] = contentType;
    }

    const sortedKeys = Object.keys(headerMap).sort();
    const canonicalHeaders = sortedKeys
      .map((k) => `${k}:${headerMap[k].trim()}\n`)
      .join("");
    const signedHeaders = sortedKeys.join(";");

    const canonicalRequest = [
      method,
      url.pathname || "/",
      "",
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${this.config.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256HexBytes(canonicalRequest),
    ].join("\n");

    const kDate = hmacSha256(`AWS4${this.config.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.config.region);
    const kService = hmacSha256(kRegion, "s3");
    const kSigning = hmacSha256(kService, "aws4_request");
    const signature = crypto
      .createHmac("sha256", kSigning)
      .update(stringToSign, "utf8")
      .digest("hex");

    const outHeaders: Record<string, string> = {
      "x-amz-date": amzDate,
      "x-amz-content-sha256": payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
    if (contentType) {
      outHeaders["Content-Type"] = contentType;
    }
    return outHeaders;
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    const url = this.buildObjectUrl(key);
    const payloadHash = sha256HexBytes(data);
    const headers = this.signHeaders("PUT", url, payloadHash, contentType);

    const res = await fetch(url, {
      method: "PUT",
      headers,
      body: new Uint8Array(data),
      signal: AbortSignal.timeout(S3_TIMEOUT_MS),
    });

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`S3 upload failed with HTTP ${res.status}`);
    }
    await res.body?.cancel().catch(() => undefined);
  }

  async get(key: string): Promise<Buffer | null> {
    const url = this.buildObjectUrl(key);
    const emptyHash = sha256HexBytes("");
    const headers = this.signHeaders("GET", url, emptyHash);

    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(S3_TIMEOUT_MS),
    });

    if (res.status === 404) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`S3 fetch failed with HTTP ${res.status}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }
}

/**
 * Instantiates the configured media storage driver (`local` default or `s3`).
 */
export function getStorageAdapter(): StorageAdapter {
  const driver = (process.env.STORAGE_DRIVER?.trim() || "local").toLowerCase();
  if (driver === "local") {
    return new LocalStorageAdapter(resolveLocalUploadDir());
  }
  if (driver === "s3") {
    return new S3StorageAdapter({
      bucket: process.env.S3_BUCKET ?? "",
      region: process.env.S3_REGION?.trim() || "us-east-1",
      endpoint: process.env.S3_ENDPOINT?.trim() || undefined,
      accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
      prefix: process.env.S3_KEY_PREFIX?.trim() || undefined,
      forcePathStyle:
        process.env.S3_FORCE_PATH_STYLE === undefined
          ? undefined
          : process.env.S3_FORCE_PATH_STYLE === "true",
    });
  }
  throw new Error(`Unsupported STORAGE_DRIVER: ${driver}`);
}

async function processAndStoreImage(
  buf: Buffer,
  options: {
    idPrefix: string;
    resize: sharp.ResizeOptions;
    storage: StorageAdapter;
  }
): Promise<StoredUploadResult> {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new UploadValidationError("Empty image upload", 400, "EMPTY_UPLOAD");
  }
  if (buf.length > MAX_UPLOAD_BYTES) {
    throw new UploadValidationError(
      "File exceeds 5MB maximum size",
      413,
      "FILE_TOO_LARGE"
    );
  }

  const detectedType = detectSafeImageType(buf);
  if (!detectedType) {
    throw new UploadValidationError(
      "Unsupported or invalid image file",
      400,
      "INVALID_MAGIC_BYTES"
    );
  }

  let webpBuffer: Buffer;
  try {
    webpBuffer = await sharp(buf, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize(options.resize)
      .webp({ quality: WEBP_QUALITY })
      .toBuffer();
  } catch {
    throw new UploadValidationError(
      "Corrupted or oversized image data",
      400,
      "IMAGE_DECODE_FAILED"
    );
  }

  const fileUuid = crypto.randomUUID().toLowerCase();
  const id = `${options.idPrefix}_${fileUuid}.webp`;

  await options.storage.put(id, webpBuffer, "image/webp");

  return {
    id,
    url: `/api/uploads/${id}`,
    contentType: "image/webp",
    size: webpBuffer.length,
    sourceType: detectedType,
  };
}

/**
 * Validates image size and Magic Bytes, strips all EXIF/XMP/IPTC metadata via `sharp`,
 * re-encodes to bounded WebP (`<=1600px`, quality 82), and persists under `<coupleId>_<uuid>.webp`.
 */
export async function processAndStoreUpload(
  buf: Buffer,
  coupleId: string,
  storage: StorageAdapter = getStorageAdapter()
): Promise<StoredUploadResult> {
  if (!isValidCoupleUuid(coupleId)) {
    throw new UploadValidationError("Invalid couple scope", 400, "INVALID_COUPLE");
  }

  return processAndStoreImage(buf, {
    idPrefix: coupleId.toLowerCase(),
    resize: {
      width: MAX_DIMENSION_PX,
      height: MAX_DIMENSION_PX,
      fit: "inside",
      withoutEnlargement: true,
    },
    storage,
  });
}

/**
 * Validates image size and Magic Bytes, strips metadata via `sharp`, crops/resizes
 * to `512x512` cover WebP (quality 82), and persists under `avatar_<userId>_<uuid>.webp`.
 */
export async function processAndStoreAvatarUpload(
  buf: Buffer,
  userId: string,
  storage: StorageAdapter = getStorageAdapter()
): Promise<StoredUploadResult> {
  if (typeof userId !== "string" || !UUID_PATTERN.test(userId)) {
    throw new UploadValidationError("Invalid user scope", 400, "INVALID_USER");
  }

  return processAndStoreImage(buf, {
    idPrefix: `avatar_${userId.toLowerCase()}`,
    resize: {
      width: AVATAR_DIMENSION_PX,
      height: AVATAR_DIMENSION_PX,
      fit: "cover",
    },
    storage,
  });
}
