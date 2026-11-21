// tests/health-headers.test.ts
import { describe, it, expect } from "vitest";
import nextConfig, { getSecurityHeaders } from "../next.config";
import { vitalsPayloadSchema } from "../src/lib/telemetry/vitals-schema";

describe("Security & build config", () => {
  it("disables production browser sourcemaps and sets strict security headers", () => {
    expect(nextConfig.productionBrowserSourceMaps).toBe(false);
    const headers = getSecurityHeaders();
    const keys = headers.map((h) => h.key.toLowerCase());
    expect(keys).toContain("content-security-policy");
    expect(keys).toContain("strict-transport-security");
    expect(keys).toContain("x-content-type-options");
    expect(keys).toContain("referrer-policy");
  });

  it("rejects oversized or malformed Web Vitals RUM payloads", () => {
    expect(vitalsPayloadSchema.safeParse({ name: "LCP", value: 1200, path: "/" }).success).toBe(true);
    expect(vitalsPayloadSchema.safeParse({ name: "INVALID", value: -1, path: "x".repeat(500) }).success).toBe(false);
  });
});
