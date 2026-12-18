import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FOOD_CATEGORIES, FOOD_SOURCES } from "../src/lib/diet/food-taxonomy";

interface CatalogRow {
  slug: string;
  source_code: string;
  source_group: string;
  name: string;
  aliases: string[];
  category: string;
  source: string;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number | null;
  sodium: number | null;
  nutrients: Record<string, number>;
}

const file = path.join(process.cwd(), "sql/011_foods_taco_ibge.sql");
const sql = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const json = sql.match(/\$foods\$([\s\S]*?)\$foods\$/)?.[1] ?? "[]";
const rows = JSON.parse(json) as CatalogRow[];
const byCode = new Map(rows.map((row) => [row.source_code, row]));
const plain = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const find = (q: string) =>
  rows.filter((row) => [row.name, ...row.aliases].some((text) => plain(text).includes(plain(q))));

describe("Foods catalog (migration 011)", () => {
  it("contains every TACO food that has published energy and macros", () => {
    const numbers = rows
      .filter((row) => row.source === "taco")
      .map((row) => Number(row.source_code.replace("taco-", "")))
      .sort((a, b) => a - b);
    // 450, 457, 458 and 591 are printed as "*" (under review) in TACO.
    const expected = Array.from({ length: 597 }, (_, i) => i + 1).filter(
      (n) => ![450, 457, 458, 591].includes(n)
    );
    expect(numbers).toEqual(expected);
  });

  it("keeps the official TACO values", () => {
    expect(byCode.get("taco-3")).toMatchObject({ kcal: 128, protein: 2.5, carbs: 28.1, fat: 0.2, fiber: 1.6, sodium: 1 });
    expect(byCode.get("taco-410")).toMatchObject({ kcal: 159, protein: 32, carbs: 0, fat: 2.5 });
    expect(byCode.get("taco-540")).toMatchObject({ kcal: 117, protein: 8.7, carbs: 11.6, fat: 6.5 });
    expect(byCode.get("taco-561")?.nutrients.iron_mg).toBeCloseTo(1.3, 1);
    expect(byCode.get("taco-561")?.nutrients.potassium_mg).toBeCloseTo(255, 0);
  });

  it("takes the milks and yogurt TACO left blank from IBGE", () => {
    for (const code of ["ibge-7901201-99", "ibge-7903601-99", "ibge-7900101-99"]) {
      const row = byCode.get(code);
      expect(row?.source).toBe("ibge");
      expect(row?.kcal).toBeGreaterThan(30);
    }
  });

  it("includes common recipes", () => {
    for (const dish of ["feijoada", "estrogonofe de frango", "lasanha", "moqueca", "coxinha", "pizza", "brigadeiro", "pão de queijo", "escondidinho|empadão", "vitamina de banana", "misto-quente"]) {
      expect(dish.split("|").some((name) => find(name).length > 0), dish).toBe(true);
    }
  });

  it("finds foods by the words people type", () => {
    for (const q of ["arroz integral", "peito de frango grelhado", "patinho grelhado", "leite integral", "lombo de porco", "ovo cozido", "feijão preto", "batata frita", "macarrão cozido"]) {
      expect(find(q).length, q).toBeGreaterThan(0);
    }
  });

  it("does not use fillings or exclusions as names", () => {
    const named = (q: string) =>
      rows.filter((row) => row.aliases.some((a) => plain(a) === q)).map((row) => row.name);
    expect(named("frango")).toEqual(["Peito de frango grelhado"]);
    for (const q of ["queijo", "carne", "batata", "molho", "inhame e aipim", "biscoito", "carne bovina"]) {
      for (const name of named(q)) expect(plain(name), q).toMatch(/queijo|patinho|batata/);
    }
  });

  it("has unique keys and values the table accepts", () => {
    expect(new Set(rows.map((row) => row.slug)).size).toBe(rows.length);
    expect(byCode.size).toBe(rows.length);
    const names = rows.map((row) => plain(row.name));
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    for (const row of rows) {
      expect(FOOD_CATEGORIES, row.name).toContain(row.category);
      expect(FOOD_SOURCES, row.name).toContain(row.source);
      expect(row.kcal, row.name).toBeGreaterThanOrEqual(0);
      expect(row.kcal, row.name).toBeLessThanOrEqual(1200);
      for (const value of [row.protein, row.carbs, row.fat, row.fiber ?? 0]) {
        expect(value, row.name).toBeGreaterThanOrEqual(0);
        expect(value, row.name).toBeLessThanOrEqual(100);
      }
      expect(row.name.trim(), row.name).not.toBe("");
    }
  });

  it("keeps the API taxonomy identical to the source constraint", () => {
    const block = sql.match(/ADD CONSTRAINT foods_source_check[\s\S]*?;/)?.[0] ?? "";
    const values = [...block.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    expect([...values].sort()).toEqual([...FOOD_SOURCES].sort());
  });
});
