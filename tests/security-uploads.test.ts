// tests/security-uploads.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { NextRequest } from "next/server";

const mockQuery = vi.fn();
const mockWithTransaction = vi.fn();
const mockCheckRateLimit = vi.fn();

vi.mock("@/lib/db/pool", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
}));

vi.mock("@/lib/cache/redis", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
}));

import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  hashSignal,
  sha256Hex,
  signAccessToken,
} from "../src/lib/security/session";
import {
  MAX_UPLOAD_BYTES,
  canAccessUpload,
  detectSafeImageType,
  isOwnedAvatarUrl,
  parseAvatarUploadId,
  parseUploadId,
} from "../src/lib/security/magic-bytes";
import {
  LocalStorageAdapter,
  S3StorageAdapter,
  UploadValidationError,
  getStorageAdapter,
  processAndStoreUpload,
} from "../src/lib/storage/adapter";
import { POST as uploadPost } from "../src/app/api/uploads/route";
import { GET as uploadGet } from "../src/app/api/uploads/[id]/route";

const TEST_SESSION_SECRET = "test-secret-32-chars-minimum-123456";
const COUPLE_A_ID = "11111111-1111-4111-8111-111111111111";
const COUPLE_B_ID = "22222222-2222-4222-8222-222222222222";
const USER_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SESSION_A_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SESSION_B_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function mockActiveSession(options: {
  userId: string;
  coupleId: string | null;
  sessionId: string;
  userAgent?: string;
}) {
  mockQuery.mockImplementationOnce(async () => ({
    rows: [
      {
        id: options.sessionId,
        user_id: options.userId,
        ip_hash: hashSignal("untrusted-client"),
        user_agent_hash: hashSignal(options.userAgent ?? "unknown"),
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        revoked_at: null,
        couple_id: options.coupleId,
      },
    ],
  }));
}

async function createSampleImage(
  format: "png" | "jpeg" | "webp" | "avif",
  options: { width?: number; height?: number; withExif?: boolean } = {}
): Promise<Buffer> {
  let pipeline = sharp({
    create: {
      width: options.width ?? 32,
      height: options.height ?? 24,
      channels: 3,
      background: { r: 245, g: 158, b: 11 },
    },
  });

  if (options.withExif) {
    pipeline = pipeline.withExif({
      IFD0: {
        Make: "Apple",
        Model: "iPhone 16 Pro",
        Software: "GPS-Leak-Test",
      },
      IFD2: {
        DateTimeOriginal: "2026:11:21 12:00:00",
      },
    });
  }

  switch (format) {
    case "png":
      return pipeline.png().toBuffer();
    case "jpeg":
      return pipeline.jpeg({ quality: 85 }).toBuffer();
    case "webp":
      return pipeline.webp({ quality: 85 }).toBuffer();
    case "avif":
      return pipeline.avif({ quality: 60 }).toBuffer();
  }
}

describe("Upload Magic Bytes, Storage & Private Couple Proxy", () => {
  const originalSessionSecret = process.env.SESSION_SECRET;
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  const originalStorageDriver = process.env.STORAGE_DRIVER;
  const originalLocalUploadDir = process.env.LOCAL_UPLOAD_DIR;
  const originalUploadDir = process.env.UPLOAD_DIR;

  let tempDir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "tandem-uploads-test-"));

    process.env.SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    process.env.STORAGE_DRIVER = "local";
    process.env.LOCAL_UPLOAD_DIR = tempDir;
    delete process.env.UPLOAD_DIR;

    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 29,
      resetInSeconds: 900,
    });
    mockQuery.mockResolvedValue({ rows: [] });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tempDir, { recursive: true, force: true });

    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    if (originalStorageDriver === undefined) delete process.env.STORAGE_DRIVER;
    else process.env.STORAGE_DRIVER = originalStorageDriver;
    if (originalLocalUploadDir === undefined) delete process.env.LOCAL_UPLOAD_DIR;
    else process.env.LOCAL_UPLOAD_DIR = originalLocalUploadDir;
    if (originalUploadDir === undefined) delete process.env.UPLOAD_DIR;
    else process.env.UPLOAD_DIR = originalUploadDir;
  });

  it("rejects spoofed PHP/SVG/HTML/GIF/HEIC files masquerading as images", () => {
    const fakePng = Buffer.from("<?php system($_GET['cmd']); ?>");
    const svg = Buffer.from("<svg onload=alert(1)></svg>");
    const html = Buffer.from("<!DOCTYPE html><html><script>alert(1)</script></html>");
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00\x80\x00\x00");
    const heic = Buffer.from([
      0x00, 0x00, 0x00, 0x18,
      0x66, 0x74, 0x79, 0x70, // ftyp
      0x68, 0x65, 0x69, 0x63, // heic
      0x00, 0x00, 0x00, 0x00,
    ]);

    expect(detectSafeImageType(fakePng)).toBeNull();
    expect(detectSafeImageType(svg)).toBeNull();
    expect(detectSafeImageType(html)).toBeNull();
    expect(detectSafeImageType(gif)).toBeNull();
    expect(detectSafeImageType(heic)).toBeNull();
    expect(detectSafeImageType(Buffer.alloc(0))).toBeNull();
  });

  it("accepts genuine JPEG, PNG, WebP, and AVIF signatures and blocks cross-couple access", async () => {
    const validPngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const validJpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const validWebpHeader = Buffer.from("RIFF\x24\x00\x00\x00WEBP");
    const validAvifHeader = Buffer.from([
      0x00, 0x00, 0x00, 0x1c,
      0x66, 0x74, 0x79, 0x70, // ftyp
      0x61, 0x76, 0x69, 0x66, // avif
      0x00, 0x00, 0x00, 0x00,
    ]);
    const mif1Avif = await createSampleImage("avif");

    expect(detectSafeImageType(validPngHeader)).toBe("png");
    expect(detectSafeImageType(validJpegHeader)).toBe("jpeg");
    expect(detectSafeImageType(validWebpHeader)).toBe("webp");
    expect(detectSafeImageType(validAvifHeader)).toBe("avif");
    expect(detectSafeImageType(mif1Avif)).toBe("avif");

    expect(canAccessUpload("couple-a", "couple-b")).toBe(false);
    expect(canAccessUpload("couple-a", "couple-a")).toBe(true);
    expect(canAccessUpload("", "couple-a")).toBe(false);

    expect(parseUploadId(`../${COUPLE_A_ID}_${SESSION_A_ID}.webp`)).toBeNull();
    expect(parseUploadId(`${COUPLE_A_ID}_${SESSION_A_ID}.png`)).toBeNull();
    expect(parseUploadId(`${COUPLE_A_ID}_${SESSION_A_ID}.webp`)).toEqual({
      id: `${COUPLE_A_ID}_${SESSION_A_ID}.webp`,
      coupleId: COUPLE_A_ID,
      fileUuid: SESSION_A_ID,
    });
  });

  it("re-encodes PNG, JPEG, WebP, and AVIF to EXIF-stripped WebP and rejects >5MB or corrupted buffers", async () => {
    const jpegWithExif = await createSampleImage("jpeg", {
      width: 2400,
      height: 1200,
      withExif: true,
    });
    const sourceMeta = await sharp(jpegWithExif).metadata();
    expect(sourceMeta.exif).toBeDefined();

    const storedJpeg = await processAndStoreUpload(jpegWithExif, COUPLE_A_ID);
    expect(storedJpeg.id).toMatch(
      new RegExp(`^${COUPLE_A_ID}_[0-9a-f-]{36}\\.webp$`)
    );
    expect(storedJpeg.url).toBe(`/api/uploads/${storedJpeg.id}`);

    const savedBytes = await getStorageAdapter().get(storedJpeg.id);
    expect(savedBytes).not.toBeNull();
    const outMeta = await sharp(savedBytes!).metadata();
    expect(outMeta.format).toBe("webp");
    expect(outMeta.width).toBe(1600);
    expect(outMeta.height).toBe(800);
    expect(outMeta.exif).toBeUndefined();
    expect(outMeta.iptc).toBeUndefined();
    expect(outMeta.xmp).toBeUndefined();

    for (const fmt of ["png", "webp", "avif"] as const) {
      const sample = await createSampleImage(fmt);
      const res = await processAndStoreUpload(sample, COUPLE_A_ID);
      const stored = await getStorageAdapter().get(res.id);
      expect(stored).not.toBeNull();
      expect((await sharp(stored!).metadata()).format).toBe("webp");
    }

    const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0);
    await expect(processAndStoreUpload(oversized, COUPLE_A_ID)).rejects.toMatchObject({
      status: 413,
    });

    const fakeHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xff, 0xff, 0xff,
    ]);
    await expect(processAndStoreUpload(fakeHeader, COUPLE_A_ID)).rejects.toBeInstanceOf(
      UploadValidationError
    );

    const adapter = new LocalStorageAdapter(tempDir);
    await expect(adapter.get("../etc/passwd")).rejects.toThrow();
    await expect(adapter.put("sub/escape.webp", Buffer.from("x"), "image/webp")).rejects.toThrow();
  });

  it("supports S3StorageAdapter SigV4 PUT/GET and handles missing objects cleanly", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PUT") {
        const headers = init.headers as Record<string, string>;
        expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=ak123\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=/);
        expect(headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
        expect(headers["x-amz-content-sha256"]).toMatch(/^[0-9a-f]{64}$/);
        expect(headers["Content-Type"]).toBe("image/webp");
        return new Response(null, { status: 200 });
      }
      if (url.includes("missing.webp")) {
        return new Response(null, { status: 404 });
      }
      return new Response(Uint8Array.from([1, 2, 3, 4]), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const s3 = new S3StorageAdapter({
      bucket: "tandem-private",
      region: "us-east-1",
      endpoint: "https://s3.example.test",
      accessKeyId: "ak123",
      secretAccessKey: "sk456-super-secret",
      prefix: "media",
    });

    await s3.put(`${COUPLE_A_ID}_${SESSION_A_ID}.webp`, Buffer.from("webp-bytes"), "image/webp");
    expect(await s3.get(`${COUPLE_A_ID}_${SESSION_A_ID}.webp`)).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(await s3.get("missing.webp")).toBeNull();

    // Non-OK responses pass AbortSignal and cancel/drain response streams
    const cancelPutMock = vi.fn().mockResolvedValue(undefined);
    const cancelGetMock = vi.fn().mockResolvedValue(undefined);
    const cancel404Mock = vi.fn().mockResolvedValue(undefined);

    fetchMock.mockImplementationOnce(async (_input, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return {
        ok: false,
        status: 500,
        body: { cancel: cancelPutMock },
      } as unknown as Response;
    });
    await expect(
      s3.put(`${COUPLE_A_ID}_${SESSION_A_ID}.webp`, Buffer.from("x"), "image/webp")
    ).rejects.toThrow("S3 upload failed with HTTP 500");
    expect(cancelPutMock).toHaveBeenCalledTimes(1);

    fetchMock.mockImplementationOnce(async (_input, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return {
        ok: false,
        status: 503,
        body: { cancel: cancelGetMock },
      } as unknown as Response;
    });
    await expect(s3.get(`${COUPLE_A_ID}_${SESSION_A_ID}.webp`)).rejects.toThrow(
      "S3 fetch failed with HTTP 503"
    );
    expect(cancelGetMock).toHaveBeenCalledTimes(1);

    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 404,
      body: { cancel: cancel404Mock },
    }) as unknown as Response);
    expect(await s3.get("missing-stream.webp")).toBeNull();
    expect(cancel404Mock).toHaveBeenCalledTimes(1);
  });

  it("enforces CSRF, paired auth, rate limiting, >5MB rejection, and Magic-Byte verification on POST /api/uploads", async () => {
    const tokenA = signAccessToken(
      { userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID },
      TEST_SESSION_SECRET
    );
    const unpairedToken = signAccessToken(
      { userId: USER_A_ID, coupleId: null, sessionId: SESSION_A_ID },
      TEST_SESSION_SECRET
    );

    // 1. Cross-origin POST -> 403
    const evilFd = new FormData();
    evilFd.append("file", new Blob([new Uint8Array(await createSampleImage("png"))], { type: "image/png" }), "meal.png");
    const csrfRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: { origin: "https://evil.com" },
        body: evilFd,
      })
    );
    expect(csrfRes.status).toBe(403);
    expect(csrfRes.headers.get("cache-control")).toBe("private, no-store");

    // 2. Unauthenticated -> 401
    const unauthFd = new FormData();
    unauthFd.append("file", new Blob([new Uint8Array(await createSampleImage("png"))], { type: "image/png" }), "meal.png");
    const unauthRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: { origin: "http://localhost:3000" },
        body: unauthFd,
      })
    );
    expect(unauthRes.status).toBe(401);

    // 3. Unpaired user -> 403
    mockActiveSession({ userId: USER_A_ID, coupleId: null, sessionId: SESSION_A_ID });
    const unpairedFd = new FormData();
    unpairedFd.append("file", new Blob([new Uint8Array(await createSampleImage("png"))], { type: "image/png" }), "meal.png");
    const unpairedRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          cookie: `${ACCESS_COOKIE_NAME}=${unpairedToken}`,
        },
        body: unpairedFd,
      })
    );
    expect(unpairedRes.status).toBe(403);

    // 4. Oversized Content-Length (>5MB) rejected before reading multipart body -> 413
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID });
    const oversizedHeaderRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "multipart/form-data; boundary=----test",
          "content-length": String(6 * 1024 * 1024),
          cookie: `${ACCESS_COOKIE_NAME}=${tokenA}`,
        },
        body: "not-even-parsed",
      })
    );
    expect(oversizedHeaderRes.status).toBe(413);
    expect(oversizedHeaderRes.headers.get("cache-control")).toBe("private, no-store");

    // 5. Actual >5MB File rejected -> 413
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID });
    const bigBuf = Buffer.alloc(MAX_UPLOAD_BYTES + 1024, 0x41);
    const bigFd = new FormData();
    bigFd.append("file", new Blob([bigBuf], { type: "image/png" }), "huge.png");
    const bigRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          cookie: `${ACCESS_COOKIE_NAME}=${tokenA}`,
        },
        body: bigFd,
      })
    );
    expect(bigRes.status).toBe(413);

    // 6. Spoofed SVG/PHP claiming image/jpeg -> 400 and nothing stored
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID });
    const spoofFd = new FormData();
    spoofFd.append(
      "file",
      new Blob(["<svg onload=alert(1)></svg>"], { type: "image/jpeg" }),
      "evil.jpg"
    );
    const spoofRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          cookie: `${ACCESS_COOKIE_NAME}=${tokenA}`,
        },
        body: spoofFd,
      })
    );
    expect(spoofRes.status).toBe(400);
    expect(await fs.readdir(tempDir)).toEqual([]);

    // 7. Rate limit exceeded -> 429 + Retry-After
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID });
    mockCheckRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetInSeconds: 120,
    });
    const rlFd = new FormData();
    rlFd.append("file", new Blob([new Uint8Array(await createSampleImage("png"))], { type: "image/png" }), "ok.png");
    const rlRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          cookie: `${ACCESS_COOKIE_NAME}=${tokenA}`,
        },
        body: rlFd,
      })
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get("retry-after")).toBe("120");

    // 7b. Redis failure -> 503 + private, no-store
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID });
    mockCheckRateLimit.mockRejectedValueOnce(new Error("Redis unavailable"));
    const redisErrFd = new FormData();
    redisErrFd.append("file", new Blob([new Uint8Array(await createSampleImage("png"))], { type: "image/png" }), "ok.png");
    const redisErrRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          cookie: `${ACCESS_COOKIE_NAME}=${tokenA}`,
        },
        body: redisErrFd,
      })
    );
    expect(redisErrRes.status).toBe(503);
    expect(redisErrRes.headers.get("cache-control")).toBe("private, no-store");

    // 8. Valid JPEG with EXIF -> 201 WebP stored + EXIF stripped + private no-store
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID });
    const jpegBuf = await createSampleImage("jpeg", { withExif: true });
    const validFd = new FormData();
    validFd.append("file", new Blob([new Uint8Array(jpegBuf)], { type: "image/jpeg" }), "iphone.jpg");
    const okRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          cookie: `${ACCESS_COOKIE_NAME}=${tokenA}`,
        },
        body: validFd,
      })
    );
    expect(okRes.status).toBe(201);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    const okJson = await okRes.json();
    expect(okJson.id).toMatch(new RegExp(`^${COUPLE_A_ID}_[0-9a-f-]{36}\\.webp$`));
    expect(okJson.url).toBe(`/api/uploads/${okJson.id}`);
    expect(okJson.contentType).toBe("image/webp");

    const diskMeta = await sharp(path.join(tempDir, okJson.id)).metadata();
    expect(diskMeta.format).toBe("webp");
    expect(diskMeta.exif).toBeUndefined();
  });

  it("enforces session, path-traversal guard, cross-couple IDOR 403, security headers, and refreshed cookies on GET /api/uploads/[id]", async () => {
    const pngBuf = await createSampleImage("png");
    const stored = await processAndStoreUpload(pngBuf, COUPLE_A_ID);

    const tokenA = signAccessToken(
      { userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID },
      TEST_SESSION_SECRET
    );
    const tokenB = signAccessToken(
      { userId: USER_B_ID, coupleId: COUPLE_B_ID, sessionId: SESSION_B_ID },
      TEST_SESSION_SECRET
    );

    // 1. Unauthenticated -> 401
    const unauthGet = await uploadGet(
      new NextRequest(`http://localhost:3000/api/uploads/${stored.id}`),
      { params: Promise.resolve({ id: stored.id }) }
    );
    expect(unauthGet.status).toBe(401);
    expect(unauthGet.headers.get("cache-control")).toBe("private, no-store");

    // 2. Path traversal / malformed id -> 400
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID });
    const traversalGet = await uploadGet(
      new NextRequest("http://localhost:3000/api/uploads/..%2F..%2Fetc%2Fpasswd", {
        headers: { cookie: `${ACCESS_COOKIE_NAME}=${tokenA}` },
      }),
      { params: Promise.resolve({ id: "../../etc/passwd" }) }
    );
    expect(traversalGet.status).toBe(400);
    expect(traversalGet.headers.get("cache-control")).toBe("private, no-store");

    // 3. Cross-couple IDOR -> 403
    mockActiveSession({ userId: USER_B_ID, coupleId: COUPLE_B_ID, sessionId: SESSION_B_ID });
    const idorGet = await uploadGet(
      new NextRequest(`http://localhost:3000/api/uploads/${stored.id}`, {
        headers: { cookie: `${ACCESS_COOKIE_NAME}=${tokenB}` },
      }),
      { params: Promise.resolve({ id: stored.id }) }
    );
    expect(idorGet.status).toBe(403);
    expect(idorGet.headers.get("cache-control")).toBe("private, no-store");

    // 4. Same-couple missing file -> 404
    const missingId = `${COUPLE_A_ID}_99999999-9999-4999-8999-999999999999.webp`;
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID });
    const missingGet = await uploadGet(
      new NextRequest(`http://localhost:3000/api/uploads/${missingId}`, {
        headers: { cookie: `${ACCESS_COOKIE_NAME}=${tokenA}` },
      }),
      { params: Promise.resolve({ id: missingId }) }
    );
    expect(missingGet.status).toBe(404);

    // 5. Same-couple valid GET -> 200 image/webp + private, no-store + nosniff + inline
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID });
    const okGet = await uploadGet(
      new NextRequest(`http://localhost:3000/api/uploads/${stored.id}`, {
        headers: { cookie: `${ACCESS_COOKIE_NAME}=${tokenA}` },
      }),
      { params: Promise.resolve({ id: stored.id }) }
    );
    expect(okGet.status).toBe(200);
    expect(okGet.headers.get("content-type")).toBe("image/webp");
    expect(okGet.headers.get("cache-control")).toBe("private, no-store");
    expect(okGet.headers.get("x-content-type-options")).toBe("nosniff");
    expect(okGet.headers.get("content-disposition")).toBe("inline");
    const bodyBuf = Buffer.from(await okGet.arrayBuffer());
    expect(detectSafeImageType(bodyBuf)).toBe("webp");

    // 6. Refresh rotation preserves new cookies on GET /api/uploads/[id]
    const refreshToken = "refresh-token-upload-proxy-123456";
    const refreshHash = sha256Hex(refreshToken);
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM sessions") && sql.includes("WHERE refresh_token_hash")) {
            return {
              rows: [
                {
                  id: SESSION_A_ID,
                  user_id: USER_A_ID,
                  refresh_token_hash: refreshHash,
                  ip_hash: hashSignal("untrusted-client"),
                  user_agent_hash: hashSignal("TandemTest/1.0"),
                  expires_at: new Date(Date.now() + 60_000).toISOString(),
                  revoked_at: null,
                },
              ],
            };
          }
          if (sql.includes("FROM couples")) {
            return { rows: [{ id: COUPLE_A_ID }] };
          }
          if (sql.includes("UPDATE sessions")) {
            return { rows: [{ id: SESSION_A_ID }] };
          }
          if (sql.includes("INSERT INTO sessions")) {
            return { rows: [{ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" }] };
          }
          return { rows: [] };
        }),
      })
    );

    const rotatedGet = await uploadGet(
      new NextRequest(`http://localhost:3000/api/uploads/${stored.id}`, {
        headers: {
          "user-agent": "TandemTest/1.0",
          cookie: `${REFRESH_COOKIE_NAME}=${refreshToken}`,
        },
      }),
      { params: Promise.resolve({ id: stored.id }) }
    );
    expect(rotatedGet.status).toBe(200);
    expect(rotatedGet.cookies.get(ACCESS_COOKIE_NAME)?.value).toBeTruthy();
    expect(rotatedGet.cookies.get(REFRESH_COOKIE_NAME)?.value).toBeTruthy();
    expect(rotatedGet.cookies.get(REFRESH_COOKIE_NAME)?.value).not.toBe(refreshToken);
  });

  it("allows unpaired avatar upload, 512x512 WebP encoding, owner/partner fetch (200), and blocks non-partner IDOR (403)", async () => {
    const unpairedTokenA = signAccessToken(
      { userId: USER_A_ID, coupleId: null, sessionId: SESSION_A_ID },
      TEST_SESSION_SECRET
    );
    const tokenB = signAccessToken(
      { userId: USER_B_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_B_ID },
      TEST_SESSION_SECRET
    );
    const strangerId = "99999999-9999-4999-8999-999999999999";
    const strangerSessionId = "88888888-8888-4888-8888-888888888888";
    const tokenStranger = signAccessToken(
      { userId: strangerId, coupleId: COUPLE_B_ID, sessionId: strangerSessionId },
      TEST_SESSION_SECRET
    );

    // 1. Unpaired user uploads avatar with ?scope=avatar -> 201 (512x512 WebP)
    mockActiveSession({ userId: USER_A_ID, coupleId: null, sessionId: SESSION_A_ID });
    const pngBuf = await createSampleImage("png", { width: 1024, height: 640 });
    const avatarFd = new FormData();
    avatarFd.append(
      "file",
      new Blob([new Uint8Array(pngBuf)], { type: "image/png" }),
      "avatar.png"
    );

    const uploadRes = await uploadPost(
      new NextRequest("http://localhost:3000/api/uploads?scope=avatar", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          cookie: `${ACCESS_COOKIE_NAME}=${unpairedTokenA}`,
        },
        body: avatarFd,
      })
    );
    expect(uploadRes.status).toBe(201);
    const uploadJson = await uploadRes.json();
    expect(uploadJson.id).toMatch(
      new RegExp(`^avatar_${USER_A_ID}_[0-9a-f-]{36}\\.webp$`)
    );
    expect(uploadJson.url).toBe(`/api/uploads/${uploadJson.id}`);
    expect(parseAvatarUploadId(uploadJson.id)).toMatchObject({
      id: uploadJson.id,
      userId: USER_A_ID,
    });
    expect(isOwnedAvatarUrl(uploadJson.url, USER_A_ID)).toBe(true);
    expect(isOwnedAvatarUrl(uploadJson.url, USER_B_ID)).toBe(false);

    const diskMeta = await sharp(path.join(tempDir, uploadJson.id)).metadata();
    expect(diskMeta.format).toBe("webp");
    expect(diskMeta.width).toBe(512);
    expect(diskMeta.height).toBe(512);

    // 1b. Unpaired owner fetches their own avatar -> 200
    mockActiveSession({ userId: USER_A_ID, coupleId: null, sessionId: SESSION_A_ID });
    const ownerGet = await uploadGet(
      new NextRequest(`http://localhost:3000/api/uploads/${uploadJson.id}`, {
        headers: { cookie: `${ACCESS_COOKIE_NAME}=${unpairedTokenA}` },
      }),
      { params: Promise.resolve({ id: uploadJson.id }) }
    );
    expect(ownerGet.status).toBe(200);
    expect(ownerGet.headers.get("content-type")).toBe("image/webp");
    expect(ownerGet.headers.get("cache-control")).toBe("private, no-store");

    // 2. Paired partner fetches partner's avatar -> 200
    mockActiveSession({ userId: USER_B_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_B_ID });
    mockQuery.mockResolvedValueOnce({ rows: [{ "?column?": 1 }] });
    const partnerGet = await uploadGet(
      new NextRequest(`http://localhost:3000/api/uploads/${uploadJson.id}`, {
        headers: { cookie: `${ACCESS_COOKIE_NAME}=${tokenB}` },
      }),
      { params: Promise.resolve({ id: uploadJson.id }) }
    );
    expect(partnerGet.status).toBe(200);
    expect(partnerGet.headers.get("content-type")).toBe("image/webp");

    // 3. Non-partner user tries to fetch someone else's avatar -> 403
    mockActiveSession({
      userId: strangerId,
      coupleId: COUPLE_B_ID,
      sessionId: strangerSessionId,
    });
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const strangerGet = await uploadGet(
      new NextRequest(`http://localhost:3000/api/uploads/${uploadJson.id}`, {
        headers: { cookie: `${ACCESS_COOKIE_NAME}=${tokenStranger}` },
      }),
      { params: Promise.resolve({ id: uploadJson.id }) }
    );
    expect(strangerGet.status).toBe(403);
    expect(strangerGet.headers.get("cache-control")).toBe("private, no-store");
  });
});
