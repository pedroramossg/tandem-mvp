import { NextResponse } from "next/server";
import { NO_STORE_HEADERS } from "./session";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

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

function getExpectedOrigin(req: Request): string | null {
  const configured = parseHttpOrigin(process.env.NEXT_PUBLIC_APP_URL);
  if (configured) {
    return configured;
  }

  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || req.headers.get("host")?.trim();
  if (host) {
    const protoHeader = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const fallbackProto = (() => {
      try {
        return new URL(req.url).protocol.replace(":", "");
      } catch {
        return "http";
      }
    })();
    const proto = protoHeader === "https" || protoHeader === "http" ? protoHeader : fallbackProto;
    return parseHttpOrigin(`${proto}://${host}`);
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

  const expectedOrigin = getExpectedOrigin(req);
  if (!expectedOrigin) {
    return false;
  }

  const originHeader = req.headers.get("origin");
  if (originHeader !== null) {
    return verifyCsrfOrigin(originHeader, expectedOrigin);
  }

  const refererHeader = req.headers.get("referer");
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
