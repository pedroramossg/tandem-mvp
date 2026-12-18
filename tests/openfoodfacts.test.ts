import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const mockQuery = vi.fn();
const mockCheckRateLimit = vi.fn();

vi.mock("@/lib/db/pool", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: vi.fn(),
  getPool: () => ({ query: (...args: unknown[]) => mockQuery(...args) }),
}));

vi.mock("@/lib/cache/redis", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  getCachedJson: async () => null,
  setCachedJson: async () => undefined,
  delCacheKeys: async () => undefined,
  getRedis: () => null,
}));

import { GET as foodsGet } from "../src/app/api/diet/foods/route";
import {
  categoryFromTags,
  fetchOpenFoodFactsProduct,
  mapOpenFoodFactsProduct,
} from "../src/lib/diet/openfoodfacts";
import { getRequestSignals, signAccessToken } from "../src/lib/security/session";

const USER = "11111111-1111-4111-8111-111111111111";
const SESSION = "55555555-5555-4555-8555-555555555555";

const proteinBar = {
  code: "7898755180084",
  product_name: "Barrinha Trufa De Chocolate",
  brands: "Bold, Outra Marca",
  serving_size: "1 serving (60 g)",
  serving_quantity: 60,
  categories_tags: ["en:snacks", "en:dietary-supplements", "en:protein-bars"],
  nutriments: {
    "energy-kcal_100g": 383.333333333333,
    proteins_100g: 35,
    carbohydrates_100g: 30,
    fat_100g: 15.5,
    fiber_100g: 7.33333333333333,
    sodium_100g: 0.123333333333333,
  },
};

describe("mapOpenFoodFactsProduct", () => {
  it("maps a protein bar to the foods columns", () => {
    expect(mapOpenFoodFactsProduct(proteinBar)).toEqual({
      slug: "off-7898755180084",
      barcode: "7898755180084",
      name: "Barrinha Trufa De Chocolate",
      brand: "Bold",
      category: "Suplementos",
      source: "openfoodfacts",
      defaultGrams: 60,
      servingLabel: "1 serving (60 g)",
      kcalPer100g: 383.3,
      proteinPer100g: 35,
      carbsPer100g: 30,
      fatPer100g: 15.5,
      fiberPer100g: 7.3,
      sodiumMgPer100g: 123.3,
    });
  });

  it("rejects products without energy or macros instead of storing zeros", () => {
    expect(mapOpenFoodFactsProduct({ ...proteinBar, nutriments: {} })).toBeNull();
    expect(
      mapOpenFoodFactsProduct({
        ...proteinBar,
        nutriments: { "energy-kcal_100g": 200, proteins_100g: 10 },
      })
    ).toBeNull();
  });

  it("rejects values that cannot be real", () => {
    const bad = (nutriments: Record<string, number>) =>
      mapOpenFoodFactsProduct({ ...proteinBar, nutriments: { ...proteinBar.nutriments, ...nutriments } });
    expect(bad({ "energy-kcal_100g": 5000 })).toBeNull();
    expect(bad({ proteins_100g: 70, carbohydrates_100g: 70 })).toBeNull();
    expect(bad({ "energy-kcal_100g": 20 })).toBeNull();
  });

  it("falls back to 100 g and ignores a missing name", () => {
    expect(mapOpenFoodFactsProduct({ ...proteinBar, serving_quantity: undefined, serving_size: undefined })?.defaultGrams).toBe(100);
    expect(mapOpenFoodFactsProduct({ ...proteinBar, product_name: "  " })).toBeNull();
  });

  it("only accepts numeric barcodes", () => {
    expect(mapOpenFoodFactsProduct({ ...proteinBar, code: "../etc" })).toBeNull();
  });
});

describe("categoryFromTags", () => {
  it("does not read 'beverages' from the parent tag of every plant food", () => {
    expect(categoryFromTags(["en:plant-based-foods-and-beverages", "en:plant-based-foods"])).toBe("Industrializados");
    expect(categoryFromTags(["en:plant-based-foods-and-beverages", "en:cereals-and-potatoes", "en:breads"])).toBe("Carboidratos");
    expect(categoryFromTags(["en:plant-based-foods-and-beverages", "en:cereals-and-potatoes", "en:breakfast-cereals"])).toBe("Carboidratos");
  });

  it("maps drinks, dairy, sweets, meat and supplements", () => {
    expect(categoryFromTags(["en:beverages", "en:sodas"])).toBe("Bebidas");
    expect(categoryFromTags(["en:dairies", "en:fermented-foods", "en:yogurts"])).toBe("Laticínios");
    expect(categoryFromTags(["en:snacks", "en:sweet-snacks", "en:chocolates"])).toBe("Doces");
    expect(categoryFromTags(["en:meats-and-their-products", "en:poultries"])).toBe("Proteínas");
    expect(categoryFromTags(["en:dietary-supplements", "en:protein-powders"])).toBe("Suplementos");
    expect(categoryFromTags(["en:dairies", "en:protein-drinks"])).toBe("Suplementos");
  });

  it("falls back to packaged food", () => {
    expect(categoryFromTags(undefined)).toBe("Industrializados");
    expect(categoryFromTags([])).toBe("Industrializados");
  });
});

describe("fetchOpenFoodFactsProduct", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks only for the product code, with a short timeout and a generic client name", async () => {
    const fetchMock = vi.fn(async () => Response.json({ status: 1, product: proteinBar }));
    vi.stubGlobal("fetch", fetchMock);
    const food = await fetchOpenFoodFactsProduct("7898755180084");
    expect(food?.slug).toBe("off-7898755180084");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/7898755180084\.json\?fields=/);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(String((init.headers as Record<string, string>)["User-Agent"])).not.toMatch(/@/);
  });

  it("returns null for unknown products, errors and malformed barcodes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: 0 })));
    expect(await fetchOpenFoodFactsProduct("7898755180084")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    expect(await fetchOpenFoodFactsProduct("7898755180084")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("timeout"); }));
    expect(await fetchOpenFoodFactsProduct("7898755180084")).toBeNull();
    const never = vi.fn();
    vi.stubGlobal("fetch", never);
    expect(await fetchOpenFoodFactsProduct("12ab")).toBeNull();
    expect(never).not.toHaveBeenCalled();
  });
});

describe("GET /api/diet/foods?barcode=", () => {
  const dbRow = {
    id: "66666666-6666-4666-8666-666666666666",
    slug: "off-7898755180084",
    owner_user_id: null,
    couple_id: null,
    name: "Barrinha Trufa De Chocolate",
    aliases: [],
    category: "Suplementos",
    brand: "Bold",
    barcode: "7898755180084",
    source: "openfoodfacts",
    default_grams: 60,
    serving_label: "1 serving (60 g)",
    kcal_per_100g: 383.3,
    protein_per_100g: 35,
    carbs_per_100g: 30,
    fat_per_100g: 15.5,
    fiber_per_100g: 7.3,
    sodium_mg_per_100g: 123.3,
    is_recurring: false,
    is_favorite: false,
    ingredients_json: [],
    created_at: new Date(),
    updated_at: new Date(),
  };

  function request(barcode: string) {
    return new NextRequest(`http://localhost:3000/api/diet/foods?barcode=${barcode}`, {
      headers: {
        Authorization: `Bearer ${signAccessToken({ userId: USER, coupleId: null, sessionId: SESSION })}`,
        "X-Tandem-Client": "ios",
        "User-Agent": "vitest",
      },
    });
  }

  function mockDb(found: boolean) {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM sessions s")) {
        const signals = getRequestSignals(
          new Request("http://localhost:3000", { headers: { "User-Agent": "vitest" } })
        );
        return {
          rows: [{
            id: SESSION, user_id: USER, ip_hash: signals.ipHash, user_agent_hash: signals.userAgentHash,
            expires_at: new Date(Date.now() + 86_400_000), revoked_at: null,
          }],
        };
      }
      if (sql.includes("FROM users")) return { rows: [{ id: USER }] };
      if (sql.includes("INSERT INTO foods")) return { rows: [dbRow] };
      if (sql.includes("FROM foods")) return { rows: found ? [dbRow] : [] };
      return { rows: [] };
    });
  }

  beforeEach(() => {
    mockQuery.mockReset();
    mockCheckRateLimit.mockReset();
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 10, resetInSeconds: 60 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("does not call Open Food Facts when the product is already in the database", async () => {
    mockDb(true);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await foodsGet(request("7898755180084"));
    expect((await res.json()).count).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches an unknown barcode once, stores it as a global food and returns it", async () => {
    mockDb(false);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: 1, product: proteinBar })));
    const res = await foodsGet(request("7898755180084"));
    const body = await res.json();
    expect(body.count).toBe(1);
    expect(body.foods[0]).toMatchObject({ barcode: "7898755180084", source: "openfoodfacts", isGlobal: true });
    const insert = mockQuery.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO foods"));
    expect(String(insert?.[0])).toContain("ON CONFLICT");
    expect(insert?.[1]).toContain("Suplementos");
  });

  it("returns an empty list when Open Food Facts does not know the barcode", async () => {
    mockDb(false);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: 0 })));
    const res = await foodsGet(request("7898755180084"));
    expect(res.status).toBe(200);
    expect((await res.json()).count).toBe(0);
  });

  it("limits how often one user can trigger outside lookups", async () => {
    mockDb(false);
    mockCheckRateLimit.mockResolvedValue({ allowed: false, remaining: 0, resetInSeconds: 30 });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await foodsGet(request("7898755180084"));
    expect(res.status).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects barcodes that are not digits", async () => {
    mockDb(false);
    const res = await foodsGet(request("abc"));
    expect(res.status).toBe(400);
  });
});
