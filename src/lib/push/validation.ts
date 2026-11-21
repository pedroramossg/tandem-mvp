const TRUSTED_PUSH_EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);

const TRUSTED_PUSH_SUFFIXES = [
  ".notify.windows.com",
  ".push.apple.com",
] as const;

const DNS_HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Strictly validates a Web Push subscription endpoint against HTTPS + trusted push providers
 * to prevent SSRF toward private networks, loopback, or cloud metadata endpoints (`security.md` #42).
 */
export function isAllowedPushEndpoint(rawUrl: string): boolean {
  if (typeof rawUrl !== "string") {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host.endsWith(".") ||
    host.includes("..") ||
    host.includes("[") ||
    host.includes(":") ||
    IPV4_RE.test(host) ||
    !DNS_HOST_RE.test(host)
  ) {
    return false;
  }

  if (TRUSTED_PUSH_EXACT_HOSTS.has(host)) {
    return true;
  }

  for (const suffix of TRUSTED_PUSH_SUFFIXES) {
    if (host.endsWith(suffix) && host.length > suffix.length) {
      const subdomainPrefix = host.slice(0, -suffix.length);
      if (
        subdomainPrefix.length > 0 &&
        !subdomainPrefix.endsWith(".") &&
        DNS_HOST_RE.test(subdomainPrefix)
      ) {
        return true;
      }
    }
  }

  return false;
}
