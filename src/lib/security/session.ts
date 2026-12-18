import crypto from "node:crypto";
import type { NextResponse } from "next/server";

export const ACCESS_COOKIE_NAME = "tandem_access";
export const REFRESH_COOKIE_NAME = "tandem_refresh";
export const NATIVE_CLIENT_HEADER = "x-tandem-client";
export const ACCESS_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 400 * 24 * 60 * 60;

export const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export interface AccessTokenPayload {
  userId: string;
  coupleId: string | null;
  sessionId: string;
}

export interface VerifiedAccessToken extends AccessTokenPayload {
  iat: number;
  exp: number;
}

export type AccessTokenCheckResult =
  | { ok: true; payload: VerifiedAccessToken }
  | { ok: false; reason: "invalid" | "expired" };

const BASE64URL_PART_RE = /^[A-Za-z0-9_-]+$/;
const HEX_STRING_RE = /^[0-9a-f]+$/i;
const TOKEN_HEADER_B64 = Buffer.from(
  JSON.stringify({ alg: "HS256", typ: "JWT" }),
  "utf8"
).toString("base64url");

function resolveSessionSecret(overrideSecret?: string): string {
  const secret = (overrideSecret ?? process.env.SESSION_SECRET ?? "").trim();
  if (secret.length < 32) {
    throw new Error(
      "SESSION_SECRET environment variable must be configured with at least 32 characters"
    );
  }
  return secret;
}

/**
 * Computes a SHA-256 hex digest for high-entropy tokens (refresh tokens, invite codes).
 */
export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Computes a deterministic keyed HMAC-SHA256 hash for low-entropy request signals (IP, User-Agent).
 */
export function hashSignal(value: string): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (secret && secret.length >= 16) {
    return crypto
      .createHmac("sha256", secret)
      .update(value, "utf8")
      .digest("hex");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "SESSION_SECRET environment variable must be configured with at least 16 characters in production"
    );
  }
  return sha256Hex(`tandem-signal:${value}`);
}

/**
 * Compares two equal-length hexadecimal strings in constant time.
 */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (
    a.length === 0 ||
    a.length % 2 !== 0 ||
    a.length !== b.length ||
    !HEX_STRING_RE.test(a) ||
    !HEX_STRING_RE.test(b)
  ) {
    return false;
  }
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Compares arbitrary-length secrets in constant time by hashing both sides with SHA-256 first.
 */
export function timingSafeEqualSecret(
  provided: string,
  expected: string
): boolean {
  if (!provided || !expected) {
    return false;
  }
  const hashA = crypto.createHash("sha256").update(provided, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Signs a short-lived HMAC-SHA256 access token for cookie storage.
 */
export function signAccessToken(
  payload: AccessTokenPayload,
  secret?: string,
  ttlSeconds: number = ACCESS_TOKEN_TTL_SECONDS
): string {
  const signingKey = resolveSessionSecret(secret);
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + Math.floor(ttlSeconds);

  const claims: VerifiedAccessToken = {
    userId: payload.userId,
    coupleId: payload.coupleId ?? null,
    sessionId: payload.sessionId,
    iat,
    exp,
  };

  const payloadB64 = Buffer.from(JSON.stringify(claims), "utf8").toString(
    "base64url"
  );
  const signingInput = `${TOKEN_HEADER_B64}.${payloadB64}`;
  const signatureB64 = crypto
    .createHmac("sha256", signingKey)
    .update(signingInput, "utf8")
    .digest("base64url");

  return `${signingInput}.${signatureB64}`;
}

/**
 * Verifies an access token signature and expiration, distinguishing expired vs tampered tokens.
 */
export function verifyAccessTokenDetailed(
  token: string,
  secret?: string
): AccessTokenCheckResult {
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) {
    return { ok: false, reason: "invalid" };
  }

  let signingKey: string;
  try {
    signingKey = resolveSessionSecret(secret);
  } catch {
    return { ok: false, reason: "invalid" };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "invalid" };
  }
  const [headerPart, payloadPart, sigPart] = parts;
  if (
    !BASE64URL_PART_RE.test(headerPart) ||
    !BASE64URL_PART_RE.test(payloadPart) ||
    !BASE64URL_PART_RE.test(sigPart)
  ) {
    return { ok: false, reason: "invalid" };
  }

  const signingInput = `${headerPart}.${payloadPart}`;
  const expectedSigB64 = crypto
    .createHmac("sha256", signingKey)
    .update(signingInput, "utf8")
    .digest("base64url");

  const providedBuf = Buffer.from(sigPart, "utf8");
  const expectedBuf = Buffer.from(expectedSigB64, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { ok: false, reason: "invalid" };
  }

  try {
    const header = JSON.parse(
      Buffer.from(headerPart, "base64url").toString("utf8")
    ) as { alg?: unknown; typ?: unknown };
    if (header.alg !== "HS256" || header.typ !== "JWT") {
      return { ok: false, reason: "invalid" };
    }

    const parsed = JSON.parse(
      Buffer.from(payloadPart, "base64url").toString("utf8")
    ) as Record<string, unknown>;

    if (
      typeof parsed.userId !== "string" ||
      parsed.userId.length === 0 ||
      typeof parsed.sessionId !== "string" ||
      parsed.sessionId.length === 0 ||
      (parsed.coupleId !== null && typeof parsed.coupleId !== "string") ||
      typeof parsed.iat !== "number" ||
      !Number.isFinite(parsed.iat) ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp)
    ) {
      return { ok: false, reason: "invalid" };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec >= parsed.exp) {
      return { ok: false, reason: "expired" };
    }

    return {
      ok: true,
      payload: {
        userId: parsed.userId,
        coupleId: parsed.coupleId,
        sessionId: parsed.sessionId,
        iat: parsed.iat,
        exp: parsed.exp,
      },
    };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

/**
 * Verifies an access token, returning the decoded claims or `null` if invalid/expired.
 */
export function verifyAccessToken(
  token: string,
  secret?: string
): VerifiedAccessToken | null {
  const result = verifyAccessTokenDetailed(token, secret);
  return result.ok ? result.payload : null;
}

/**
 * Generates a 256-bit cryptographic opaque refresh token.
 */
export function generateRefreshToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * Generates a 64-bit hexadecimal partner pairing invite code.
 */
export function generateInviteCode(): string {
  return crypto.randomBytes(8).toString("hex").toUpperCase();
}

/**
 * Determines whether auth cookies should carry the `Secure` flag based on `NEXT_PUBLIC_APP_URL`.
 * Plain-HTTP local Docker environments remain usable while HTTPS production forces `Secure`.
 */
export function shouldUseSecureCookies(): boolean {
  return (
    process.env.NEXT_PUBLIC_APP_URL?.trim().startsWith("https://") ?? false
  );
}

/**
 * Attaches `HttpOnly`, `SameSite=Lax`, and HTTPS-gated `Secure` auth cookies to a response.
 */
export function setAuthCookies(
  res: NextResponse,
  accessToken: string,
  refreshToken?: string
): void {
  const secure = shouldUseSecureCookies();

  res.cookies.set(ACCESS_COOKIE_NAME, accessToken, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: ACCESS_TOKEN_TTL_SECONDS,
  });

  if (refreshToken !== undefined) {
    res.cookies.set(REFRESH_COOKIE_NAME, refreshToken, {
      httpOnly: true,
      secure,
      sameSite: "lax",
      path: "/",
      maxAge: REFRESH_TOKEN_TTL_SECONDS,
    });
  }
}

/**
 * Expires both auth cookies on logout or session invalidation.
 */
export function clearAuthCookies(res: NextResponse): void {
  const secure = shouldUseSecureCookies();

  res.cookies.set(ACCESS_COOKIE_NAME, "", {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  res.cookies.set(REFRESH_COOKIE_NAME, "", {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

function isInternalIp(rawIp: string): boolean {
  const normalized = rawIp
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/^::ffff:/i, "");
  if (!normalized) return true;
  if (
    normalized === "::1" ||
    normalized === "127.0.0.1" ||
    normalized.toLowerCase() === "localhost"
  ) {
    return true;
  }
  const lower = normalized.toLowerCase();
  if (
    lower.startsWith("fe80:") ||
    lower.startsWith("fc") ||
    lower.startsWith("fd")
  ) {
    return true;
  }
  const ipv4Parts = normalized.split(".");
  if (ipv4Parts.length === 4) {
    const nums = ipv4Parts.map((part) => Number.parseInt(part, 10));
    if (nums.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
      return false;
    }
    const [a, b] = nums;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function extractClientIp(req: Request): string {
  const reqWithIp = req as Request & { ip?: string };
  if (process.env.TRUST_PROXY === "true") {
    const forwarded = req.headers.get("x-forwarded-for");
    if (forwarded) {
      const hops = forwarded
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      for (let i = hops.length - 1; i >= 0; i -= 1) {
        if (!isInternalIp(hops[i])) {
          return hops[i].slice(0, 64);
        }
      }
      if (hops.length > 0) {
        return hops[hops.length - 1].slice(0, 64);
      }
    }

    const realIp = req.headers.get("x-real-ip")?.trim();
    if (realIp) {
      return realIp.slice(0, 64);
    }

    const socketIp = reqWithIp.ip?.trim();
    return (socketIp || "direct").slice(0, 64);
  }

  const socketIp = reqWithIp.ip?.trim();
  return (socketIp || "untrusted-client").slice(0, 64);
}

/**
 * Normalizes mobile WebKit User-Agents so Mobile Safari and standalone Home Screen PWAs
 * on the same OS major version produce a consistent signal without breaking desktop/test UAs.
 */
function normalizeUserAgentForSignal(rawUa: string): string {
  if (/^Tandem-iOS\//i.test(rawUa)) {
    return "tandem-ios";
  }
  if (/iPhone|iPad|iPod/i.test(rawUa) && /AppleWebKit/i.test(rawUa)) {
    const major = rawUa.match(/CPU (?:iPhone )?OS ([\d_]+)/i)?.[1]?.split("_")[0] ?? "0";
    return "ios-webkit:" + major;
  }
  if (/Android/i.test(rawUa) && /AppleWebKit/i.test(rawUa)) {
    const major = rawUa.match(/Android\s+(\d+)/i)?.[1] ?? "0";
    return "android-webkit:" + major;
  }
  return rawUa;
}

/**
 * Returns `true` when the request explicitly identifies as the native iOS client.
 */
export function isNativeClientRequest(req: Request): boolean {
  return req.headers.get(NATIVE_CLIENT_HEADER)?.trim().toLowerCase() === "ios";
}

/**
 * Extracts a bounded Bearer access token from the `Authorization` header, or returns `null`.
 */
export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.get("authorization");
  if (!authHeader) {
    return null;
  }
  const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return null;
  }
  const token = match[1].trim();
  if (!token || token.length > 2048) {
    return null;
  }
  return token;
}

/**
 * Returns `true` unless `PUBLIC_REGISTRATION_ENABLED=false`, allowing open multi-couple signups.
 */
export function isPublicRegistrationEnabled(): boolean {
  return process.env.PUBLIC_REGISTRATION_ENABLED?.trim().toLowerCase() !== "false";
}

/**
 * Extracts client IP and User-Agent signal hashes from an incoming request.
 * Forwarded IP headers are ignored unless `TRUST_PROXY === "true"`.
 */
export function getRequestSignals(req: Request): {
  ip: string;
  ipHash: string;
  userAgentHash: string;
} {
  const ip = extractClientIp(req);
  const rawUa = (req.headers.get("user-agent")?.trim() || "unknown").slice(0, 512);
  const ua = normalizeUserAgentForSignal(rawUa);

  return {
    ip,
    ipHash: hashSignal(ip),
    userAgentHash: hashSignal(ua),
  };
}

/**
 * Reads a named cookie from either NextRequest.cookies or the raw Cookie header.
 */
export function getCookieFromRequest(
  req: Request,
  name: string
): string | null {
  const withCookies = req as Request & {
    cookies?: { get?: (cookieName: string) => { value?: string } | undefined };
  };
  const direct = withCookies.cookies?.get?.(name)?.value;
  if (typeof direct === "string" && direct.length > 0) {
    return direct;
  }

  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) {
    return null;
  }
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === name) {
      const rawVal = part.slice(eqIndex + 1).trim();
      if (!rawVal) return null;
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}
