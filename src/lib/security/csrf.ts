import { NextResponse } from "next/server";
import {
  ACCESS_COOKIE_NAME,
  NO_STORE_HEADERS,
  REFRESH_COOKIE_NAME,
  extractBearerToken,
  getCookieFromRequest,
  isNativeClientRequest,
} from "./session";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function hasAuthCookie(req: Request): boolean {
  return Boolean(
    getCookieFromRequest(req, ACCESS_COOKIE_NAME) ||
      getCookieFromRequest(req, REFRESH_COOKIE_NAME)
  );
}

function parseHttpOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "null") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Strictly compares a request `Origin` against an expected origin URL.
 */
export function verifyCsrfOrigin(
  origin: string | null | undefined,
  expectedOrigin: string | null | undefined
): boolean {
  const actual = parseHttpOrigin(origin);
  const expected = parseHttpOrigin(expectedOrigin);
  if (!actual || !expected) {
    return false;
  }
  return actual === expected;
}

function getRequestProtocol(req: Request): "http" | "https" {
  try {
    const proto = new URL(req.url).protocol;
    return proto === "https:" ? "https" : "http";
  } catch {
    return "http";
  }
}

function getExpectedOrigin(req: Request): string | null {
  const configured = parseHttpOrigin(process.env.NEXT_PUBLIC_APP_URL);
  if (configured) {
    return configured;
  }

  const trustProxy = process.env.TRUST_PROXY === "true";
  if (process.env.NODE_ENV === "production" && !trustProxy) {
    return null;
  }

  if (trustProxy) {
    const forwardedHost = req.headers
      .get("x-forwarded-host")
      ?.split(",")[0]
      ?.trim();
    if (forwardedHost) {
      const protoHeader = req.headers
        .get("x-forwarded-proto")
        ?.split(",")[0]
        ?.trim();
      const proto =
        protoHeader === "https" || protoHeader === "http"
          ? protoHeader
          : getRequestProtocol(req);
      return parseHttpOrigin(`${proto}://${forwardedHost}`);
    }
  }

  const nextUrlOrigin = parseHttpOrigin(
    (req as Request & { nextUrl?: { origin?: string } }).nextUrl?.origin
  );
  if (nextUrlOrigin) {
    return nextUrlOrigin;
  }

  const host = req.headers.get("host")?.trim();
  if (host) {
    return parseHttpOrigin(`${getRequestProtocol(req)}://${host}`);
  }

  return parseHttpOrigin(req.url);
}

/**
 * Verifies same-origin CSRF guarantees for state-changing HTTP methods.
 */
export function verifyCsrf(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (SAFE_METHODS.has(method)) {
    return true;
  }

  const fetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite === "cross-site") {
    return false;
  }

  const originHeader = req.headers.get("origin");
  const refererHeader = req.headers.get("referer");

  // Native iOS requests carry no ambient auth cookies and no browser Origin/Referer/Sec-Fetch-Site.
  if (
    !hasAuthCookie(req) &&
    !fetchSite &&
    originHeader === null &&
    refererHeader === null &&
    (extractBearerToken(req) !== null || isNativeClientRequest(req))
  ) {
    return true;
  }

  const expectedOrigin = getExpectedOrigin(req);
  if (!expectedOrigin) {
    return false;
  }

  if (originHeader !== null) {
    return verifyCsrfOrigin(originHeader, expectedOrigin);
  }

  if (refererHeader !== null) {
    return verifyCsrfOrigin(refererHeader, expectedOrigin);
  }

  return false;
}

/**
 * Returns a standard `403 Forbidden` CSRF rejection response with `Cache-Control: private, no-store`.
 */
export function csrfForbiddenResponse(): NextResponse {
  return NextResponse.json(
    { error: "Cross-origin request forbidden" },
    { status: 403, headers: NO_STORE_HEADERS }
  );
}
