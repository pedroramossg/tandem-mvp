// tests/health-headers.test.ts
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, it, expect, afterEach } from "vitest";
import nextConfig, { getSecurityHeaders } from "../next.config";
import { vitalsPayloadSchema } from "../src/lib/telemetry/vitals-schema";
import { register as registerInstrumentation } from "../src/instrumentation";

describe("Security & build config", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
    if (originalAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    }
  });

  it("disables production browser sourcemaps and sets strict security headers", () => {
    expect(nextConfig.productionBrowserSourceMaps).toBe(false);
    const headers = getSecurityHeaders();
    const keys = headers.map((h) => h.key.toLowerCase());
    expect(keys).toContain("content-security-policy");
    expect(keys).toContain("strict-transport-security");
    expect(keys).toContain("x-content-type-options");
    expect(keys).toContain("referrer-policy");
  });

  it("gates CSP upgrade-insecure-requests on explicit HTTPS NEXT_PUBLIC_APP_URL", () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.NEXT_PUBLIC_APP_URL = "http://192.168.1.50:3000";

    const httpCsp = getSecurityHeaders().find(
      (h) => h.key.toLowerCase() === "content-security-policy"
    )?.value;
    expect(httpCsp).toBeDefined();
    expect(httpCsp).not.toContain("upgrade-insecure-requests");

    process.env.NEXT_PUBLIC_APP_URL = "https://tandem.example.com";
    const httpsCsp = getSecurityHeaders().find(
      (h) => h.key.toLowerCase() === "content-security-policy"
    )?.value;
    expect(httpsCsp).toContain("upgrade-insecure-requests");
  });

  it("rejects oversized or malformed Web Vitals RUM payloads", () => {
    expect(vitalsPayloadSchema.safeParse({ name: "LCP", value: 1200, path: "/" }).success).toBe(true);
    expect(vitalsPayloadSchema.safeParse({ name: "INVALID", value: -1, path: "x".repeat(500) }).success).toBe(false);
  });

  it("skips OpenTelemetry NodeSDK startup when OTEL_EXPORTER_OTLP_ENDPOINT is unset", async () => {
    const prevRuntime = process.env.NEXT_RUNTIME;
    const prevEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "   ";
    globalThis.__tandemOtelStarted = undefined;

    await registerInstrumentation();
    expect(globalThis.__tandemOtelStarted).toBeUndefined();

    if (prevRuntime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = prevRuntime;
    if (prevEndpoint === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = prevEndpoint;
  });

  it("blocks protocol-relative // and cross-origin open redirects in public/sw.js notificationclick", async () => {
    const swSource = fs.readFileSync(
      path.join(process.cwd(), "public/sw.js"),
      "utf8"
    );
    expect(swSource).toContain('rawUrl.startsWith("//")');
    expect(swSource).toContain("origin !== self.location.origin");

    const listeners = new Map<string, (event: unknown) => void>();
    const openedUrls: string[] = [];
    const shownNotifications: Array<{ title: string; options: { data?: { url?: string } } }> = [];

    const selfMock = {
      location: { origin: "https://tandem.example.com" },
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        listeners.set(name, fn);
      },
      registration: {
        showNotification: async (title: string, options: { data?: { url?: string } }) => {
          shownNotifications.push({ title, options });
        },
      },
      clients: {
        matchAll: async () => [],
        openWindow: async (url: string) => {
          openedUrls.push(url);
          return null;
        },
      },
    };

    vm.runInNewContext(swSource, {
      self: selfMock,
      URL,
      caches: {},
      fetch: async () => new Response(),
    });

    const clickHandler = listeners.get("notificationclick");
    const pushHandler = listeners.get("push");
    expect(clickHandler).toBeDefined();
    expect(pushHandler).toBeDefined();

    const dispatchClick = async (rawUrl: unknown) => {
      let pending: Promise<unknown> | undefined;
      clickHandler!({
        notification: { close: () => {}, data: { url: rawUrl } },
        waitUntil: (p: Promise<unknown>) => {
          pending = p;
        },
      });
      await pending;
    };

    await dispatchClick("//evil.com/phish");
    await dispatchClick("https://evil.com/phish");
    await dispatchClick("/tandem?tab=feed");

    expect(openedUrls).toEqual([
      "https://tandem.example.com/",
      "https://tandem.example.com/",
      "https://tandem.example.com/tandem?tab=feed",
    ]);

    let pushPending: Promise<unknown> | undefined;
    pushHandler!({
      data: {
        json: () => ({ title: "Hi", body: "Test", url: "//evil.com/steal" }),
        text: () => "",
      },
      waitUntil: (p: Promise<unknown>) => {
        pushPending = p;
      },
    });
    await pushPending;
    expect(shownNotifications[0]?.options.data?.url).toBe("/");
  });
});

