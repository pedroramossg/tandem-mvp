import { test, expect } from "@playwright/test";

test("renders login/onboarding cleanly on mobile viewport in dark and light mode", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await expect(page.locator("img")).toBeVisible();
  await expect(page.getByRole("heading", { name: /Entrar no Tandem/i })).toBeVisible();

  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("body")).toBeVisible();
  const bodyText = await page.locator("body").innerText();
  expect(bodyText).toContain("Entrar");

  // Unauthenticated / redirects cleanly to /login without runtime errors
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: /Entrar no Tandem/i })).toBeVisible();

  // Unauthenticated /onboarding redirects cleanly to /login
  await page.goto("/onboarding", { waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/\/login$/, { timeout: 15_000 });

  expect(errors).toEqual([]);
});

test("serves PWA manifest, service worker, and health endpoint cleanly", async ({ request }) => {
  const health = await request.get("/api/health");
  expect(health.status()).toBe(200);

  const manifestRes = await request.get("/manifest.webmanifest");
  expect(manifestRes.status()).toBe(200);
  const manifest = await manifestRes.json();
  expect(manifest.name).toBe("Tandem");
  expect(manifest.display).toBe("standalone");

  const swRes = await request.get("/sw.js");
  expect(swRes.status()).toBe(200);
});

test("stays responsive under simulated slow-3G throttling on mobile", async ({ page, context }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });

  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    downloadThroughput: (400 * 1024) / 8,
    uploadThroughput: (400 * 1024) / 8,
    latency: 400,
  });

  await page.goto("/login", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await expect(page.getByRole("button", { name: /^Entrar$/i })).toBeVisible({
    timeout: 15_000,
  });
  expect(errors).toEqual([]);
});

