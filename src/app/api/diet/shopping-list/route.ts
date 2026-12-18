import type { NextRequest } from "next/server";
import { z } from "zod";
import { query, withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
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

const SHOPPING_CATEGORIES = [
  "produce",
  "protein",
  "dairy",
  "grains",
  "pantry",
  "supplements",
  "beverages",
  "other",
] as const;

const singleShoppingItemSchema = z
  .object({
    foodId: uuidSchema.nullable().optional(),
    name: z.string().trim().min(1).max(160),
    quantity: z.number().gt(0).max(10_000).optional().default(1),
    unit: z.string().trim().min(1).max(24).optional().default("un"),
    category: z.enum(SHOPPING_CATEGORIES).optional().default("other"),
    isShared: z.boolean().optional().default(true),
    mealSlotHint: z.string().trim().max(80).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const createShoppingItemsSchema = z.union([
  singleShoppingItemSchema,
  z
    .object({
      items: z.array(singleShoppingItemSchema).min(1).max(50),
    })
    .strict(),
]);

const updateShoppingItemSchema = z.union([
  z
    .object({
      action: z.literal("clear_checked"),
    })
    .strict(),
  z
    .object({
      id: uuidSchema,
      name: z.string().trim().min(1).max(160).optional(),
      quantity: z.number().gt(0).max(10_000).optional(),
      unit: z.string().trim().min(1).max(24).optional(),
      category: z.enum(SHOPPING_CATEGORIES).optional(),
      isShared: z.boolean().optional(),
      isChecked: z.boolean().optional(),
      mealSlotHint: z.string().trim().max(80).nullable().optional(),
      notes: z.string().trim().max(300).nullable().optional(),
    })
    .strict(),
]);

interface ShoppingItemRow {
  id: string;
  user_id: string;
  couple_id: string | null;
  food_id: string | null;
  name: string;
  quantity: string | number;
  unit: string;
  category: (typeof SHOPPING_CATEGORIES)[number];
  is_shared: boolean;
  is_checked: boolean;
  checked_by_user_id: string | null;
  checked_at: string | Date | null;
  meal_slot_hint: string | null;
  notes: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function serializeShoppingItem(row: ShoppingItemRow) {
  return {
    id: row.id,
    userId: row.user_id,
    coupleId: row.couple_id,
    foodId: row.food_id,
    name: row.name,
    quantity: toNullableNumber(row.quantity) ?? 1,
    unit: row.unit,
    category: row.category,
    isShared: row.is_shared,
    isChecked: row.is_checked,
    checkedByUserId: row.checked_by_user_id,
    checkedAt: row.checked_at ? toIsoTimestamp(row.checked_at) : null,
    mealSlotHint: row.meal_slot_hint,
    notes: row.notes,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;

  try {
    const res = await query<ShoppingItemRow>(
      `
      SELECT
        id,
        user_id,
        couple_id,
        food_id,
        name,
        quantity,
        unit,
        category,
        is_shared,
        is_checked,
        checked_by_user_id,
        checked_at,
        meal_slot_hint,
        notes,
        created_at,
        updated_at
      FROM shopping_items
      WHERE user_id = $1
         OR ($2::uuid IS NOT NULL AND couple_id = $2::uuid AND is_shared = TRUE)
      ORDER BY is_checked ASC, category ASC, created_at DESC
      `,
      [auth.userId, auth.coupleId]
    );

    const items = res.rows.map(serializeShoppingItem);
    const checkedCount = items.filter((item) => item.isChecked).length;

    return applyRefreshedCookies(
      jsonNoStore(
        {
          items,
          summary: {
            total: items.length,
            pending: items.length - checkedCount,
            checked: checkedCount,
          },
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "shopping_list_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load shopping list" }, 500),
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
    `rl:diet:shopping:${auth.userId}`,
    100,
    900,
    "shopping_list_post_ratelimit_error",
    "Too many shopping list updates, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const parsed = await parseJsonBody(req, createShoppingItemsSchema, 32_768);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const itemsInput =
    "items" in parsed.data ? parsed.data.items : [parsed.data];

  try {
    const inserted = await withTransaction(async (tx) => {
      const foodIds = itemsInput
        .map((i) => i.foodId)
        .filter((id): id is string => Boolean(id));

      if (foodIds.length > 0) {
        const accessibleFoods = await tx.query<{ id: string }>(
          `
          SELECT id
          FROM foods
          WHERE id = ANY($1::uuid[])
            AND (
              owner_user_id IS NULL
              OR owner_user_id = $2
              OR ($3::uuid IS NOT NULL AND couple_id = $3::uuid)
            )
          `,
          [foodIds, auth.userId, auth.coupleId]
        );
        const allowedSet = new Set(accessibleFoods.rows.map((r) => r.id));
        if (foodIds.some((id) => !allowedSet.has(id))) {
          return { ok: false as const, status: 403 as const, error: "Forbidden food reference" };
        }
      }

      const createdRows: ShoppingItemRow[] = [];
      for (const item of itemsInput) {
        const sharedFlag = Boolean(item.isShared && auth.coupleId);
        const res = await tx.query<ShoppingItemRow>(
          `
          INSERT INTO shopping_items (
            user_id,
            couple_id,
            food_id,
            name,
            quantity,
            unit,
            category,
            is_shared,
            meal_slot_hint,
            notes
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          RETURNING
            id,
            user_id,
            couple_id,
            food_id,
            name,
            quantity,
            unit,
            category,
            is_shared,
            is_checked,
            checked_by_user_id,
            checked_at,
            meal_slot_hint,
            notes,
            created_at,
            updated_at
          `,
          [
            auth.userId,
            auth.coupleId,
            item.foodId ?? null,
            item.name,
            item.quantity,
            item.unit,
            item.category,
            sharedFlag,
            item.mealSlotHint ?? null,
            item.notes ?? null,
          ]
        );
        if (res.rows[0]) {
          createdRows.push(res.rows[0]);
        }
      }

      return { ok: true as const, rows: createdRows };
    });

    if (!inserted.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: inserted.error }, inserted.status),
        auth
      );
    }

    const serialized = inserted.rows.map(serializeShoppingItem);
    return applyRefreshedCookies(
      jsonNoStore(
        {
          item: serialized[0] ?? null,
          items: serialized,
        },
        201
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "shopping_list_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to add shopping item" }, 500),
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
    `rl:diet:shopping:${auth.userId}`,
    120,
    900,
    "shopping_list_patch_ratelimit_error",
    "Too many shopping list updates, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const parsed = await parseJsonBody(req, updateShoppingItemSchema, 16_384);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  try {
    if ("action" in parsed.data && parsed.data.action === "clear_checked") {
      const clearedRes = await query<{ id: string }>(
        `
        DELETE FROM shopping_items
        WHERE is_checked = TRUE
          AND (
            user_id = $1
            OR ($2::uuid IS NOT NULL AND couple_id = $2::uuid AND is_shared = TRUE)
          )
        RETURNING id
        `,
        [auth.userId, auth.coupleId]
      );
      return applyRefreshedCookies(
        jsonNoStore({ clearedCount: clearedRes.rows.length }, 200),
        auth
      );
    }

    const d = parsed.data as Exclude<
      z.infer<typeof updateShoppingItemSchema>,
      { action: "clear_checked" }
    >;

    const existingRes = await query<ShoppingItemRow>(
      `
      SELECT
        id,
        user_id,
        couple_id,
        food_id,
        name,
        quantity,
        unit,
        category,
        is_shared,
        is_checked,
        checked_by_user_id,
        checked_at,
        meal_slot_hint,
        notes,
        created_at,
        updated_at
      FROM shopping_items
      WHERE id = $1
      LIMIT 1
      `,
      [d.id]
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Shopping item not found" }, 404),
        auth
      );
    }

    const isOwner = existing.user_id === auth.userId;
    const isCoupleMember =
      Boolean(auth.coupleId) &&
      existing.is_shared &&
      existing.couple_id === auth.coupleId;

    if (!isOwner && !isCoupleMember) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden" }, 403),
        auth
      );
    }

    const nextIsChecked = d.isChecked ?? existing.is_checked;
    let nextCheckedBy = existing.checked_by_user_id;
    let nextCheckedAt: string | Date | null = existing.checked_at;

    if (d.isChecked === true) {
      nextCheckedBy = auth.userId;
      nextCheckedAt = new Date().toISOString();
    } else if (d.isChecked === false) {
      nextCheckedBy = null;
      nextCheckedAt = null;
    }

    const updatedRes = await query<ShoppingItemRow>(
      `
      UPDATE shopping_items
      SET
        name = $2,
        quantity = $3,
        unit = $4,
        category = $5,
        is_shared = $6,
        is_checked = $7,
        checked_by_user_id = $8,
        checked_at = $9,
        meal_slot_hint = $10,
        notes = $11,
        updated_at = NOW()
      WHERE id = $1
      RETURNING
        id,
        user_id,
        couple_id,
        food_id,
        name,
        quantity,
        unit,
        category,
        is_shared,
        is_checked,
        checked_by_user_id,
        checked_at,
        meal_slot_hint,
        notes,
        created_at,
        updated_at
      `,
      [
        existing.id,
        d.name ?? existing.name,
        d.quantity ?? toNullableNumber(existing.quantity) ?? 1,
        d.unit ?? existing.unit,
        d.category ?? existing.category,
        d.isShared !== undefined
          ? Boolean(d.isShared && auth.coupleId)
          : existing.is_shared,
        nextIsChecked,
        nextCheckedBy,
        nextCheckedAt instanceof Date ? nextCheckedAt.toISOString() : nextCheckedAt,
        d.mealSlotHint !== undefined ? d.mealSlotHint : existing.meal_slot_hint,
        d.notes !== undefined ? d.notes : existing.notes,
      ]
    );

    const row = updatedRes.rows[0];
    if (!row) {
      throw new Error("Failed to update shopping item");
    }

    return applyRefreshedCookies(
      jsonNoStore({ item: serializeShoppingItem(row) }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "shopping_list_patch_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to update shopping item" }, 500),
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
    `rl:diet:shopping:${auth.userId}`,
    100,
    900,
    "shopping_list_delete_ratelimit_error",
    "Too many shopping item deletes, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const resolvedTarget = await resolveDeleteTargetId(
    req,
    auth,
    "Valid shopping item id is required"
  );
  if (!resolvedTarget.ok) return resolvedTarget.response;
  const targetId = resolvedTarget.id;

  try {
    const existingRes = await query<{
      id: string;
      user_id: string;
      couple_id: string | null;
      is_shared: boolean;
    }>(
      `
      SELECT id, user_id, couple_id, is_shared
      FROM shopping_items
      WHERE id = $1
      LIMIT 1
      `,
      [targetId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Shopping item not found" }, 404),
        auth
      );
    }

    const isOwner = existing.user_id === auth.userId;
    const isCoupleMember =
      Boolean(auth.coupleId) &&
      existing.is_shared &&
      existing.couple_id === auth.coupleId;

    if (!isOwner && !isCoupleMember) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden" }, 403),
        auth
      );
    }

    await query(`DELETE FROM shopping_items WHERE id = $1`, [targetId]);

    return applyRefreshedCookies(
      jsonNoStore({ deletedId: targetId }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "shopping_list_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete shopping item" }, 500),
      auth
    );
  }
}
