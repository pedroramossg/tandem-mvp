import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FOOD_CATEGORIES } from "../src/lib/diet/food-taxonomy";

interface Row {
  slug: string;
  source_code: string;
  barcode: string;
  name: string;
  brand: string | null;
  aliases: string[];
  category: string;
  default_grams: number;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number | null;
  sodium: number | null;
  nutrients: Record<string, number>;
}

const file = path.join(process.cwd(), "sql/012_foods_openfoodfacts.sql");
const sql = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const rows = JSON.parse(sql.match(/\$foods\$([\s\S]*?)\$foods\$/)?.[1] ?? "[]") as Row[];
const plain = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const find = (q: string) =>
  rows.filter((r) => [r.name, r.brand ?? "", ...r.aliases].some((t) => plain(t).includes(plain(q))));

describe("Open Food Facts catalog (migration 012)", () => {
  it("has a useful number of Brazilian products", () => {
    expect(rows.length).toBeGreaterThan(1500);
    expect(rows.length).toBeLessThan(20000);
  });

  it("includes protein bars, whey and protein yogurts", () => {
    expect(rows.filter((r) => r.category === "Suplementos").length).toBeGreaterThan(30);
    expect(find("barra de proteina").length + find("protein bar").length).toBeGreaterThan(0);
    expect(find("whey").length).toBeGreaterThan(5);
    expect(rows.some((r) => r.barcode === "7898755180084")).toBe(true);
  });

  it("only keeps products whose label adds up", () => {
    const problems: string[] = [];
    for (const r of rows) {
      const explained = 4 * r.protein + 4 * r.carbs + 9 * r.fat;
      const checks: Array<[string, boolean]> = [
        ["barcode", /^\d{8,14}$/.test(r.barcode)],
        ["slug", r.slug === `off-${r.barcode}` && r.source_code === r.slug],
        ["category", (FOOD_CATEGORIES as readonly string[]).includes(r.category)],
        ["name", r.name.trim() !== "" && !r.name.includes("\uFFFD") && !r.name.includes("&quot;")],
        ["kcal", r.kcal >= 0 && r.kcal <= 900],
        ["macros total", r.protein + r.carbs + r.fat <= 101],
        ["energy matches macros", Math.abs(explained - r.kcal) <= Math.max(40, 0.35 * r.kcal)],
        ["serving", r.default_grams >= 1 && r.default_grams <= 5000],
        ["ranges", [r.protein, r.carbs, r.fat, r.fiber ?? 0].every((v) => v >= 0 && v <= 100)],
      ];
      for (const [label, ok] of checks) if (!ok) problems.push(`${r.barcode} ${r.name}: ${label}`);
    }
    expect(problems).toEqual([]);
  });

  it("has one row per barcode", () => {
    expect(new Set(rows.map((r) => r.barcode)).size).toBe(rows.length);
  });

  it("never overwrites foods that the TACO and IBGE catalog or users own", () => {
    expect(sql).toMatch(/WHERE foods\.owner_user_id IS NULL AND foods\.couple_id IS NULL/);
    expect(sql).toMatch(/NOT EXISTS/);
    expect(rows.some((r) => r.slug.startsWith("taco-") || r.slug.startsWith("ibge-"))).toBe(false);
  });

  it("credits Open Food Facts and its license", () => {
    expect(sql).toMatch(/Open Food Facts/);
    expect(sql).toMatch(/ODbL/);
  });
});
