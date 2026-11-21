// tests/apollo-assets.test.ts
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { APOLLO_ASSETS, type ApolloState } from "../src/components/apollo/apollo-map";

const REQUIRED_STATES: ApolloState[] = [
  "waving",
  "laugh_wave",
  "idle",
  "blink",
  "fire",
  "flex",
  "strong",
  "sad",
  "cry",
  "frozen",
];

const MAX_BYTES = 250 * 1024;

describe("Apollo optimized assets", () => {
  it("maps every state to an existing transparent WebP/AVIF under 250KB", async () => {
    for (const state of REQUIRED_STATES) {
      const entry = APOLLO_ASSETS[state];
      expect(entry).toBeDefined();

      const webpPath = path.join(process.cwd(), "public", entry.webp);
      const staticWebpPath = path.join(process.cwd(), "public", entry.staticWebp);
      const avifPath = path.join(process.cwd(), "public", entry.avif);

      expect(fs.existsSync(webpPath)).toBe(true);
      expect(fs.existsSync(staticWebpPath)).toBe(true);
      expect(fs.existsSync(avifPath)).toBe(true);

      expect(fs.statSync(webpPath).size).toBeLessThan(MAX_BYTES);
      expect(fs.statSync(staticWebpPath).size).toBeLessThan(MAX_BYTES);
      expect(fs.statSync(avifPath).size).toBeLessThan(MAX_BYTES);

      const webpMeta = await sharp(webpPath, { animated: entry.animated }).metadata();
      const staticMeta = await sharp(staticWebpPath).metadata();
      const avifMeta = await sharp(avifPath).metadata();

      expect(webpMeta.hasAlpha).toBe(true);
      expect(staticMeta.hasAlpha).toBe(true);
      expect(avifMeta.hasAlpha).toBe(true);

      // Verify top-left corner is actually transparent (not an opaque dark square)
      const { data } = await sharp(staticWebpPath)
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(data[3]).toBe(0);
    }
  });

  it("exposes /apollo/idle.webp for manifest.webmanifest and sw.js and generates manifest.json", () => {
    const idlePath = path.join(process.cwd(), "public", "apollo", "idle.webp");
    const manifestPath = path.join(process.cwd(), "public", "apollo", "manifest.json");

    expect(fs.existsSync(idlePath)).toBe(true);
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<
      string,
      unknown
    >;
    for (const state of REQUIRED_STATES) {
      expect(manifest[state]).toBeDefined();
    }
  });
});
