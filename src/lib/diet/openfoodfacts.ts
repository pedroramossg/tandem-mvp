import categoryRules from "@/lib/diet/off-category-rules.json";
import type { FoodCategory } from "@/lib/diet/food-taxonomy";

/** Food columns built from an Open Food Facts product (data under ODbL). */
export interface OpenFoodFactsFood {
  slug: string;
  barcode: string;
  name: string;
  brand: string | null;
  category: FoodCategory;
  source: "openfoodfacts";
  defaultGrams: number;
  servingLabel: string | null;
  kcalPer100g: number;
  proteinPer100g: number;
  carbsPer100g: number;
  fatPer100g: number;
  fiberPer100g: number | null;
  sodiumMgPer100g: number | null;
}

export const BARCODE_RE = /^\d{8,14}$/;

const API_FIELDS =
  "code,product_name,brands,serving_size,serving_quantity,categories_tags,nutriments";
const LOOKUP_TIMEOUT_MS = 4000;
// Open Food Facts asks apps to identify themselves. No personal contact goes here.
const CLIENT_NAME = "TandemApp/1.0 (food catalog)";

const CATEGORY_RULES: ReadonlyArray<{ category: FoodCategory; tags: string[] }> =
  categoryRules.rules as Array<{ category: FoodCategory; tags: string[] }>;

export function categoryFromTags(tags: unknown): FoodCategory {
  const present = new Set(Array.isArray(tags) ? tags.filter((t) => typeof t === "string") : []);
  return (
    CATEGORY_RULES.find((rule) => rule.tags.some((tag) => present.has(tag)))?.category ??
    "Industrializados"
  );
}

const ENTITIES: Record<string, string> = { "&quot;": '"', "&amp;": "&", "&#39;": "'", "&apos;": "'", "&lt;": "<", "&gt;": ">" };

function cleanName(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/&(quot|amp|lt|gt|apos|#39);/g, (m) => ENTITIES[m]).replace(/\s+/g, " ").trim();
  return text.includes("\uFFFD") ? "" : text.slice(0, 160);
}

function num(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function mapOpenFoodFactsProduct(raw: unknown): OpenFoodFactsFood | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const code = typeof p.code === "string" ? p.code.trim() : "";
  const name = cleanName(p.product_name);
  if (!BARCODE_RE.test(code) || !name) return null;

  const n = (p.nutriments && typeof p.nutriments === "object" ? p.nutriments : {}) as Record<string, unknown>;
  const kj = num(n["energy-kj_100g"] ?? n["energy_100g"]);
  const kcal = num(n["energy-kcal_100g"]) ?? (kj === null ? null : kj / 4.184);
  const protein = num(n["proteins_100g"]);
  const carbs = num(n["carbohydrates_100g"]);
  const fat = num(n["fat_100g"]);
  if (kcal === null || protein === null || carbs === null || fat === null) return null;

  // Labels are typed by volunteers: drop what cannot add up.
  const explained = 4 * protein + 4 * carbs + 9 * fat;
  if (kcal > 900 || protein + carbs + fat > 101) return null;
  if (Math.abs(explained - kcal) > Math.max(40, 0.35 * kcal)) return null;

  const fiber = num(n["fiber_100g"]);
  const sodium = num(n["sodium_100g"]);
  const serving = num(p.serving_quantity);
  const servingLabel = typeof p.serving_size === "string" ? p.serving_size.trim().slice(0, 80) : "";
  const brand = typeof p.brands === "string" ? p.brands.split(",")[0].trim().slice(0, 120) : "";

  return {
    slug: `off-${code}`,
    barcode: code,
    name,
    brand: brand || null,
    category: categoryFromTags(p.categories_tags),
    source: "openfoodfacts",
    defaultGrams: serving !== null && serving >= 1 && serving <= 5000 ? serving : 100,
    servingLabel: servingLabel || null,
    kcalPer100g: round1(kcal),
    proteinPer100g: round1(protein),
    carbsPer100g: round1(carbs),
    fatPer100g: round1(fat),
    fiberPer100g: fiber !== null && fiber <= 100 ? round1(fiber) : null,
    sodiumMgPer100g: sodium !== null && sodium <= 50 ? round1(sodium * 1000) : null,
  };
}

/** Looks one product up by barcode. Returns null when unknown, unreadable or the service is down. */
export async function fetchOpenFoodFactsProduct(barcode: string): Promise<OpenFoodFactsFood | null> {
  if (!BARCODE_RE.test(barcode)) return null;
  try {
    const res = await fetch(
      `https://world.openfoodfacts.org/api/v2/product/${barcode}.json?fields=${API_FIELDS}`,
      {
        headers: { "User-Agent": CLIENT_NAME, Accept: "application/json" },
        signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      }
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { status?: number; product?: unknown };
    return body.status === 1 ? mapOpenFoodFactsProduct(body.product) : null;
  } catch {
    return null;
  }
}
