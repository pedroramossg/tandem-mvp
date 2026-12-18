import type { NextRequest } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db/pool";
import {
  FOOD_CATEGORIES,
  type FoodCategory,
  type FoodSource,
} from "@/lib/diet/food-taxonomy";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { BARCODE_RE, fetchOpenFoodFactsProduct } from "@/lib/diet/openfoodfacts";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import {
  enforceRouteRateLimit,
  resolveDeleteTargetId,
  toIsoTimestamp,
  toNullableNumber,
  uuidSchema,
} from "@/lib/tracking/helpers";

const foodIngredientSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    grams: z.number().min(1).max(5000),
    kcalPer100g: z.number().min(0).max(1200),
    proteinPer100g: z.number().min(0).max(100),
    carbsPer100g: z.number().min(0).max(100),
    fatPer100g: z.number().min(0).max(100),
    pinX: z.number().min(0).max(1).optional(),
    pinY: z.number().min(0).max(1).optional(),
  })
  .strict();

const createFoodSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    aliases: z.array(z.string().trim().min(1).max(60)).max(20).optional().default([]),
    category: z.enum(FOOD_CATEGORIES).optional().default("Personalizado"),
    brand: z.string().trim().max(120).nullable().optional(),
    barcode: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{4,64}$/, "Invalid barcode format")
      .nullable()
      .optional(),
    source: z.enum(["openfoodfacts", "photo_scan", "manual"]).optional().default("manual"),
    defaultGrams: z.number().min(1).max(5000).optional().default(100),
    servingLabel: z.string().trim().max(80).nullable().optional(),
    kcalPer100g: z.number().min(0).max(1200),
    proteinPer100g: z.number().min(0).max(100),
    carbsPer100g: z.number().min(0).max(100),
    fatPer100g: z.number().min(0).max(100),
    fiberPer100g: z.number().min(0).max(100).nullable().optional(),
    sodiumMgPer100g: z.number().min(0).max(50_000).nullable().optional(),
    isRecurring: z.boolean().optional().default(false),
    isFavorite: z.boolean().optional().default(false),
    shareWithCouple: z.boolean().optional().default(true),
    ingredients: z.array(foodIngredientSchema).max(30).optional().default([]),
  })
  .strict();

const updateFoodSchema = z
  .object({
    id: uuidSchema,
    name: z.string().trim().min(1).max(160).optional(),
    category: z.enum(FOOD_CATEGORIES).optional(),
    brand: z.string().trim().max(120).nullable().optional(),
    defaultGrams: z.number().min(1).max(5000).optional(),
    servingLabel: z.string().trim().max(80).nullable().optional(),
    kcalPer100g: z.number().min(0).max(1200).optional(),
    proteinPer100g: z.number().min(0).max(100).optional(),
    carbsPer100g: z.number().min(0).max(100).optional(),
    fatPer100g: z.number().min(0).max(100).optional(),
    fiberPer100g: z.number().min(0).max(100).nullable().optional(),
    sodiumMgPer100g: z.number().min(0).max(50_000).nullable().optional(),
    isRecurring: z.boolean().optional(),
    isFavorite: z.boolean().optional(),
    ingredients: z.array(foodIngredientSchema).max(30).optional(),
  })
  .strict();

interface FoodRow {
  id: string;
  slug: string | null;
  owner_user_id: string | null;
  couple_id: string | null;
  name: string;
  aliases: string[] | null;
  category: FoodCategory;
  brand: string | null;
  barcode: string | null;
  source: FoodSource;
  default_grams: string | number;
  serving_label: string | null;
  kcal_per_100g: string | number;
  protein_per_100g: string | number;
  carbs_per_100g: string | number;
  fat_per_100g: string | number;
  fiber_per_100g: string | number | null;
  sodium_mg_per_100g: string | number | null;
  is_recurring: boolean;
  is_favorite: boolean;
  ingredients_json: unknown;
  created_at: string | Date;
  updated_at: string | Date;
}

function serializeFood(row: FoodRow) {
  return {
    id: row.id,
    slug: row.slug,
    ownerUserId: row.owner_user_id,
    coupleId: row.couple_id,
    isGlobal: row.owner_user_id === null,
    name: row.name,
    aliases: Array.isArray(row.aliases) ? row.aliases : [],
    category: row.category,
    brand: row.brand,
    barcode: row.barcode,
    source: row.source,
    defaultGrams: toNullableNumber(row.default_grams) ?? 100,
    servingLabel: row.serving_label,
    kcalPer100g: toNullableNumber(row.kcal_per_100g) ?? 0,
    proteinPer100g: toNullableNumber(row.protein_per_100g) ?? 0,
    carbsPer100g: toNullableNumber(row.carbs_per_100g) ?? 0,
    fatPer100g: toNullableNumber(row.fat_per_100g) ?? 0,
    fiberPer100g: toNullableNumber(row.fiber_per_100g),
    sodiumMgPer100g: toNullableNumber(row.sodium_mg_per_100g),
    isRecurring: row.is_recurring,
    isFavorite: row.is_favorite,
    ingredients: Array.isArray(row.ingredients_json) ? row.ingredients_json : [],
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

const FOOD_COLUMNS = `id, slug, owner_user_id, couple_id, name, aliases, category, brand, barcode,
  source, default_grams, serving_label, kcal_per_100g, protein_per_100g, carbs_per_100g,
  fat_per_100g, fiber_per_100g, sodium_mg_per_100g, is_recurring, is_favorite,
  ingredients_json, created_at, updated_at`;

/**
 * Unknown barcode: ask Open Food Facts once and keep the product as a global
 * food, so the next person (and Apollo) finds it without another request.
 */
async function importOpenFoodFactsProduct(barcode: string): Promise<FoodRow[]> {
  const food = await fetchOpenFoodFactsProduct(barcode);
  if (!food) return [];
  const inserted = await query<FoodRow>(
    `
    INSERT INTO foods (
      slug, source_code, owner_user_id, couple_id, name, brand, barcode, category, source,
      default_grams, serving_label, kcal_per_100g, protein_per_100g, carbs_per_100g,
      fat_per_100g, fiber_per_100g, sodium_mg_per_100g
    )
    VALUES ($1, $1, NULL, NULL, $2, $3, $4, $5, 'openfoodfacts', $6, $7, $8, $9, $10, $11, $12, $13)
    ON CONFLICT DO NOTHING
    RETURNING ${FOOD_COLUMNS}
    `,
    [
      food.slug, food.name, food.brand, food.barcode, food.category, food.defaultGrams,
      food.servingLabel, food.kcalPer100g, food.proteinPer100g, food.carbsPer100g,
      food.fatPer100g, food.fiberPer100g, food.sodiumMgPer100g,
    ]
  );
  if (inserted.rows.length > 0) return inserted.rows;
  // Another request saved it first.
  const existing = await query<FoodRow>(
    `SELECT ${FOOD_COLUMNS} FROM foods WHERE barcode = $1 AND owner_user_id IS NULL LIMIT 1`,
    [barcode]
  );
  return existing.rows;
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const searchParams = new URL(req.url).searchParams;
  const q = searchParams.get("q")?.trim() ?? "";
  const barcode = searchParams.get("barcode")?.trim() ?? "";
  const categoryParam = searchParams.get("category")?.trim() ?? "";
  const recurringOnly = searchParams.get("recurring") === "true";
  const favoritesOnly = searchParams.get("favorites") === "true";
  if (barcode && !BARCODE_RE.test(barcode)) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid barcode (expected 8 to 14 digits)" }, 400),
      auth
    );
  }
  const rawLimit = searchParams.get("limit");
  const limitNum = rawLimit ? Number(rawLimit) : 60;

  if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > 200) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid limit parameter (expected 1..200)" }, 400),
      auth
    );
  }

  if (
    categoryParam &&
    !FOOD_CATEGORIES.includes(categoryParam as FoodCategory)
  ) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid food category filter" }, 400),
      auth
    );
  }

  try {
    const res = await query<FoodRow>(
      `
      SELECT
        id,
        slug,
        owner_user_id,
        couple_id,
        name,
        aliases,
        category,
        brand,
        barcode,
        source,
        default_grams,
        serving_label,
        kcal_per_100g,
        protein_per_100g,
        carbs_per_100g,
        fat_per_100g,
        fiber_per_100g,
        sodium_mg_per_100g,
        is_recurring,
        is_favorite,
        ingredients_json,
        created_at,
        updated_at
      FROM foods
      WHERE (
        owner_user_id IS NULL
        OR owner_user_id = $1
        OR ($2::uuid IS NOT NULL AND couple_id = $2::uuid)
      )
      AND ($3::text = '' OR barcode = $3::text)
      AND ($4::text = '' OR category = $4::text)
      AND ($5::boolean = FALSE OR is_recurring = TRUE)
      AND ($6::boolean = FALSE OR is_favorite = TRUE)
      AND (
        $7::text = ''
        OR immutable_unaccent(LOWER(name)) LIKE '%' || immutable_unaccent(LOWER($7::text)) || '%'
        OR immutable_unaccent(LOWER(COALESCE(brand, ''))) LIKE '%' || immutable_unaccent(LOWER($7::text)) || '%'
        OR EXISTS (
          SELECT 1
          FROM unnest(aliases) AS a
          WHERE immutable_unaccent(LOWER(a)) LIKE '%' || immutable_unaccent(LOWER($7::text)) || '%'
        )
      )
      ORDER BY
        (owner_user_id IS NOT NULL) DESC,
        is_favorite DESC,
        is_recurring DESC,
        ($7::text <> '' AND (
          immutable_unaccent(LOWER(name)) = immutable_unaccent(LOWER($7::text))
          OR EXISTS (
            SELECT 1
            FROM unnest(aliases) AS a
            WHERE immutable_unaccent(LOWER(a)) = immutable_unaccent(LOWER($7::text))
          )
        )) DESC,
        ($7::text <> ''
          AND immutable_unaccent(LOWER(name)) LIKE immutable_unaccent(LOWER($7::text)) || '%') DESC,
        name ASC
      LIMIT $8
      `,
      [
        auth.userId,
        auth.coupleId,
        barcode,
        categoryParam,
        recurringOnly,
        favoritesOnly,
        q,
        limitNum,
      ]
    );

    let rows = res.rows;
    if (barcode && rows.length === 0 && !q) {
      const limited = await enforceRouteRateLimit(
        `rl:diet:off:${auth.userId}`,
        30,
        900,
        "diet_foods_off_ratelimit_error",
        "Too many barcode lookups, please wait",
        auth
      );
      if (limited) return limited;
      rows = await importOpenFoodFactsProduct(barcode);
    }

    const foods = rows.map(serializeFood);
    return applyRefreshedCookies(
      jsonNoStore(
        {
          foods,
          count: foods.length,
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "diet_foods_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load foods" }, 500),
      auth
    );
  }
}

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const rlResp = await enforceRouteRateLimit(
    `rl:diet:foods:${auth.userId}`,
    80,
    900,
    "diet_foods_post_ratelimit_error",
    "Too many food catalog requests, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const parsed = await parseJsonBody(req, createFoodSchema, 32_768);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const d = parsed.data;
  const coupleId = d.shareWithCouple ? auth.coupleId : null;

  try {
    const inserted = await query<FoodRow>(
      `
      INSERT INTO foods (
        owner_user_id,
        couple_id,
        name,
        aliases,
        category,
        brand,
        barcode,
        source,
        default_grams,
        serving_label,
        kcal_per_100g,
        protein_per_100g,
        carbs_per_100g,
        fat_per_100g,
        fiber_per_100g,
        sodium_mg_per_100g,
        is_recurring,
        is_favorite,
        ingredients_json
      )
      VALUES (
        $1,
        $2,
        $3,
        $4::text[],
        $5,
        $6,
        $7,
        $8,
        $9,
        $10,
        $11,
        $12,
        $13,
        $14,
        $15,
        $16,
        $17,
        $18,
        $19::jsonb
      )
      RETURNING
        id,
        slug,
        owner_user_id,
        couple_id,
        name,
        aliases,
        category,
        brand,
        barcode,
        source,
        default_grams,
        serving_label,
        kcal_per_100g,
        protein_per_100g,
        carbs_per_100g,
        fat_per_100g,
        fiber_per_100g,
        sodium_mg_per_100g,
        is_recurring,
        is_favorite,
        ingredients_json,
        created_at,
        updated_at
      `,
      [
        auth.userId,
        coupleId,
        d.name,
        d.aliases,
        d.category,
        d.brand ?? null,
        d.barcode ?? null,
        d.source,
        d.defaultGrams,
        d.servingLabel ?? null,
        d.kcalPer100g,
        d.proteinPer100g,
        d.carbsPer100g,
        d.fatPer100g,
        d.fiberPer100g ?? null,
        d.sodiumMgPer100g ?? null,
        d.isRecurring,
        d.isFavorite,
        JSON.stringify(d.ingredients),
      ]
    );

    const row = inserted.rows[0];
    if (!row) {
      throw new Error("Failed to insert food");
    }

    return applyRefreshedCookies(
      jsonNoStore({ food: serializeFood(row) }, 201),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "diet_foods_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to save food" }, 500),
      auth
    );
  }
}

export async function PATCH(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const rlResp = await enforceRouteRateLimit(
    `rl:diet:foods:${auth.userId}`,
    80,
    900,
    "diet_foods_patch_ratelimit_error",
    "Too many food update attempts, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const parsed = await parseJsonBody(req, updateFoodSchema, 32_768);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const d = parsed.data;

  try {
    const existingRes = await query<FoodRow>(
      `
      SELECT
        id,
        slug,
        owner_user_id,
        couple_id,
        name,
        aliases,
        category,
        brand,
        barcode,
        source,
        default_grams,
        serving_label,
        kcal_per_100g,
        protein_per_100g,
        carbs_per_100g,
        fat_per_100g,
        fiber_per_100g,
        sodium_mg_per_100g,
        is_recurring,
        is_favorite,
        ingredients_json,
        created_at,
        updated_at
      FROM foods
      WHERE id = $1
      LIMIT 1
      `,
      [d.id]
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Food not found" }, 404),
        auth
      );
    }

    const canEdit =
      existing.owner_user_id === auth.userId ||
      (Boolean(auth.coupleId) &&
        existing.owner_user_id !== null &&
        existing.couple_id === auth.coupleId);

    if (!canEdit) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden" }, 403),
        auth
      );
    }

    const updatedRes = await query<FoodRow>(
      `
      UPDATE foods
      SET
        name = $2,
        category = $3,
        brand = $4,
        default_grams = $5,
        serving_label = $6,
        kcal_per_100g = $7,
        protein_per_100g = $8,
        carbs_per_100g = $9,
        fat_per_100g = $10,
        fiber_per_100g = $11,
        sodium_mg_per_100g = $12,
        is_recurring = $13,
        is_favorite = $14,
        ingredients_json = $15::jsonb,
        updated_at = NOW()
      WHERE id = $1
      RETURNING
        id,
        slug,
        owner_user_id,
        couple_id,
        name,
        aliases,
        category,
        brand,
        barcode,
        source,
        default_grams,
        serving_label,
        kcal_per_100g,
        protein_per_100g,
        carbs_per_100g,
        fat_per_100g,
        fiber_per_100g,
        sodium_mg_per_100g,
        is_recurring,
        is_favorite,
        ingredients_json,
        created_at,
        updated_at
      `,
      [
        existing.id,
        d.name ?? existing.name,
        d.category ?? existing.category,
        d.brand !== undefined ? d.brand : existing.brand,
        d.defaultGrams ?? toNullableNumber(existing.default_grams) ?? 100,
        d.servingLabel !== undefined ? d.servingLabel : existing.serving_label,
        d.kcalPer100g ?? toNullableNumber(existing.kcal_per_100g) ?? 0,
        d.proteinPer100g ?? toNullableNumber(existing.protein_per_100g) ?? 0,
        d.carbsPer100g ?? toNullableNumber(existing.carbs_per_100g) ?? 0,
        d.fatPer100g ?? toNullableNumber(existing.fat_per_100g) ?? 0,
        d.fiberPer100g !== undefined
          ? d.fiberPer100g
          : toNullableNumber(existing.fiber_per_100g),
        d.sodiumMgPer100g !== undefined
          ? d.sodiumMgPer100g
          : toNullableNumber(existing.sodium_mg_per_100g),
        d.isRecurring ?? existing.is_recurring,
        d.isFavorite ?? existing.is_favorite,
        JSON.stringify(
          d.ingredients !== undefined ? d.ingredients : existing.ingredients_json ?? []
        ),
      ]
    );

    const row = updatedRes.rows[0];
    if (!row) {
      throw new Error("Failed to update food");
    }

    return applyRefreshedCookies(
      jsonNoStore({ food: serializeFood(row) }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "diet_foods_patch_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to update food" }, 500),
      auth
    );
  }
}

export async function DELETE(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const rlResp = await enforceRouteRateLimit(
    `rl:diet:foods:${auth.userId}`,
    60,
    900,
    "diet_foods_delete_ratelimit_error",
    "Too many food delete attempts, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const resolvedTarget = await resolveDeleteTargetId(
    req,
    auth,
    "Valid food id is required"
  );
  if (!resolvedTarget.ok) return resolvedTarget.response;
  const targetId = resolvedTarget.id;

  try {
    const existingRes = await query<{ id: string; owner_user_id: string | null }>(
      `SELECT id, owner_user_id FROM foods WHERE id = $1 LIMIT 1`,
      [targetId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Food not found" }, 404),
        auth
      );
    }
    if (existing.owner_user_id !== auth.userId) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden" }, 403),
        auth
      );
    }

    await query(
      `DELETE FROM foods WHERE id = $1 AND owner_user_id = $2`,
      [targetId, auth.userId]
    );

    return applyRefreshedCookies(
      jsonNoStore({ deletedId: targetId }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "diet_foods_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete food" }, 500),
      auth
    );
  }
}
