import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query, withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import { getRequestSignals } from "@/lib/security/session";
import {
  applyAtomicStreakCheckIn,
  evaluateUserDayCompletion,
  getLocalDateInfo,
  normalizeDateString,
  safeInvalidateTodayCache,
  shiftLocalDate,
  validateCouplePhotoUrl,
  type AtomicStreakCheckInResult,
  type EvaluatedDayCompletion,
} from "@/lib/streak/engine";
import { computeOptionMacros } from "@/lib/diet/macro-analyzer";
import {
  safeEnqueueFeedPostPush,
  safeInvalidateFeedCache,
} from "@/lib/social/feed-helpers";

const createMealLogSchema = z
  .object({
    slotId: z.string().uuid().nullable().optional(),
    optionId: z.string().uuid().nullable().optional(),
    foodId: z.string().uuid().nullable().optional(),
    grams: z.number().gt(0).max(5000).nullable().optional(),
    customTitle: z.string().trim().min(1).max(160).nullable().optional(),
    isFreeMeal: z.boolean().optional().default(false),
    photoUrl: z.string().trim().min(1).max(300).nullable().optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
    shareToFeed: z.boolean().optional().default(false),
    caption: z.string().trim().min(1).max(500).nullable().optional(),
    macros: z
      .object({
        calories: z.number().min(0).max(10000),
        proteinG: z.number().min(0).max(1000),
        carbsG: z.number().min(0).max(1000),
        fatG: z.number().min(0).max(1000),
        items: z.array(z.string().trim().min(1).max(200)).max(25).optional(),
      })
      .nullable()
      .optional(),
  })
  .strict()
  .refine(
    (data) =>
      Boolean(
        data.slotId ||
          data.optionId ||
          data.foodId ||
          data.customTitle ||
          data.isFreeMeal
      ),
    {
      message: "Must specify slotId, optionId, foodId, customTitle, or isFreeMeal",
    }
  );

const deleteMealLogSchema = z
  .object({
    id: z.string().uuid(),
  })
  .strict();

interface MealLogRow {
  id: string;
  user_id: string;
  couple_id: string | null;
  slot_id: string | null;
  option_id: string | null;
  custom_title: string | null;
  is_free_meal: boolean;
  photo_url: string | null;
  logged_date: string | Date;
  idempotency_key: string | null;
  created_at: string | Date;
}

function serializeMealLog(row: MealLogRow) {
  return {
    id: row.id,
    slotId: row.slot_id,
    optionId: row.option_id,
    customTitle: row.custom_title,
    isFreeMeal: row.is_free_meal,
    photoUrl: row.photo_url,
    loggedDate: normalizeDateString(row.logged_date),
    idempotencyKey: row.idempotency_key,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

type PostOutcome =
  | {
      ok: true;
      status: 200 | 201;
      deduplicated: boolean;
      sharedToFeed: boolean;
      feedNotification: {
        postId: string;
        partnerId: string | null;
        authorName: string;
        preview: string;
      } | null;
      log: ReturnType<typeof serializeMealLog>;
      localDate: string;
      completion: EvaluatedDayCompletion;
      streak: AtomicStreakCheckInResult | null;
    }
  | {
      ok: false;
      status: 400 | 403 | 404;
      error: string;
    };

const ISO_DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoCalendarDate(dateStr: string): boolean {
  if (!ISO_DATE_PARAM_RE.test(dateStr)) return false;
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateStr;
}

interface DietPlanGetRow {
  plan_id: string;
  raw_text: string;
  weekly_free_meals_limit: number;
  slot_id: string | null;
  slot_name: string | null;
  time_hint: string | null;
  slot_sort_order: number | null;
  daily_limit: number | null;
  option_id: string | null;
  option_title: string | null;
  items_json: unknown;
  est_calories: number | null;
  est_protein_g: number | null;
  est_carbs_g: number | null;
  est_fat_g: number | null;
  option_sort_order: number | null;
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const dateParam = new URL(req.url).searchParams.get("date");

  if (dateParam !== null && !isValidIsoCalendarDate(dateParam)) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid date parameter (expected YYYY-MM-DD)" }, 400),
      auth
    );
  }

  try {
    const userRes = await query<{
      timezone: string | null;
      daily_water_goal_ml: number;
    }>(
      `
      SELECT timezone, daily_water_goal_ml
      FROM users
      WHERE id = $1
      LIMIT 1
      `,
      [auth.userId]
    );

    const userRow = userRes.rows[0];
    if (!userRow) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "User not found" }, 404),
        auth
      );
    }

    const todayInfo = getLocalDateInfo(userRow.timezone);
    const selectedDate = dateParam ?? todayInfo.localDate;
    const selectedDateInfo = getLocalDateInfo(
      userRow.timezone,
      new Date(`${selectedDate}T12:00:00Z`)
    );

    const [planRes, logsRes, weeklyFreeRes, waterRes] = await Promise.all([
      query<DietPlanGetRow>(
        `
        SELECT
          dp.id AS plan_id,
          dp.raw_text,
          dp.weekly_free_meals_limit,
          ms.id AS slot_id,
          ms.name AS slot_name,
          ms.time_hint,
          ms.sort_order AS slot_sort_order,
          ms.daily_limit,
          mo.id AS option_id,
          mo.title AS option_title,
          mo.items_json,
          mo.est_calories,
          mo.est_protein_g,
          mo.est_carbs_g,
          mo.est_fat_g,
          mo.sort_order AS option_sort_order
        FROM diet_plans dp
        LEFT JOIN meal_slots ms ON ms.plan_id = dp.id
        LEFT JOIN meal_options mo ON mo.slot_id = ms.id
        WHERE dp.user_id = $1 AND dp.is_active = true
        ORDER BY ms.sort_order ASC, mo.sort_order ASC
        `,
        [auth.userId]
      ),
      query<MealLogRow>(
        `
        SELECT
          ml.id,
          ml.user_id,
          ml.couple_id,
          ml.slot_id,
          ml.option_id,
          ml.custom_title,
          ml.is_free_meal,
          ml.photo_url,
          ml.logged_date::text AS logged_date,
          ml.idempotency_key,
          ml.created_at
        FROM meal_logs ml
        LEFT JOIN meal_slots ms ON ms.id = ml.slot_id
        LEFT JOIN diet_plans dp
          ON dp.id = ms.plan_id
         AND dp.user_id = $1
         AND dp.is_active = true
        WHERE ml.user_id = $1
          AND ml.logged_date = $2::date
          AND (ml.is_free_meal = true OR ml.slot_id IS NULL OR dp.id IS NOT NULL)
        ORDER BY ml.created_at ASC
        `,
        [auth.userId, selectedDate]
      ),
      query<{ count: number }>(
        `
        SELECT COUNT(*)::int AS count
        FROM meal_logs
        WHERE user_id = $1
          AND is_free_meal = true
          AND logged_date >= $2::date
          AND logged_date <= $3::date
        `,
        [auth.userId, selectedDateInfo.weekStartDate, selectedDateInfo.weekEndDate]
      ),
      query<{ total_ml: number }>(
        `
        SELECT COALESCE(SUM(amount_ml), 0)::int AS total_ml
        FROM water_logs
        WHERE user_id = $1 AND logged_date = $2::date
        `,
        [auth.userId, selectedDate]
      ),
    ]);

    const firstPlanRow = planRes.rows[0];
    const slotsMap = new Map<
      string,
      {
        id: string;
        name: string;
        timeHint: string | null;
        sortOrder: number;
        dailyLimit: number;
        options: Array<{
          id: string;
          title: string;
          items: string[];
          estCalories: number | null;
          estProteinG: number | null;
          estCarbsG: number | null;
          estFatG: number | null;
        }>;
      }
    >();

    for (const row of planRes.rows) {
      if (!row.slot_id) continue;
      let slot = slotsMap.get(row.slot_id);
      if (!slot) {
        slot = {
          id: row.slot_id,
          name: row.slot_name ?? "Refeição",
          timeHint: row.time_hint,
          sortOrder: row.slot_sort_order ?? 0,
          dailyLimit: row.daily_limit ?? 1,
          options: [],
        };
        slotsMap.set(row.slot_id, slot);
      }
      if (row.option_id) {
        slot.options.push({
          id: row.option_id,
          title: row.option_title ?? "Opção",
          items: Array.isArray(row.items_json)
            ? row.items_json.map((x) => String(x))
            : [],
          estCalories: row.est_calories,
          estProteinG: row.est_protein_g,
          estCarbsG: row.est_carbs_g,
          estFatG: row.est_fat_g,
        });
      }
    }

    const slots = Array.from(slotsMap.values());
    const logs = logsRes.rows.map(serializeMealLog);
    const loggedSlotIds = new Set(
      logs
        .filter((l) => !l.isFreeMeal && l.slotId && slotsMap.has(l.slotId))
        .map((l) => l.slotId as string)
    );

    return applyRefreshedCookies(
      jsonNoStore(
        {
          date: selectedDate,
          localDate: todayInfo.localDate,
          isToday: selectedDate === todayInfo.localDate,
          paired: Boolean(auth.coupleId),
          plan: firstPlanRow
            ? {
                id: firstPlanRow.plan_id,
                rawText: firstPlanRow.raw_text,
                weeklyFreeMealsLimit: firstPlanRow.weekly_free_meals_limit,
                slots,
              }
            : null,
          logs,
          loggedSlotsCount: loggedSlotIds.size,
          totalActiveSlots: slots.length,
          requiredSlotsForCompletion:
            slots.length > 0 ? Math.ceil((slots.length * 4) / 5) : 0,
          freeMealsUsedThisWeek: weeklyFreeRes.rows[0]?.count ?? 0,
          weeklyFreeMealsLimit: firstPlanRow?.weekly_free_meals_limit ?? 1,
          water: {
            totalMl: waterRes.rows[0]?.total_ml ?? 0,
            goalMl: userRow.daily_water_goal_ml,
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
          type: "diet_logs_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load diet day logs" }, 500),
      auth
    );
  }
}

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req, { requirePaired: true });
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const coupleId = auth.coupleId;
  if (!coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const signals = getRequestSignals(req);

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:diet:log:${auth.userId}`, 120, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "diet_log_ratelimit_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Service temporarily unavailable" }, 503),
      auth
    );
  }

  if (!rl.allowed) {
    return applyRefreshedCookies(
      jsonNoStore(
        { error: "Too many meal log attempts, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, createMealLogSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const photoCheck = validateCouplePhotoUrl(parsed.data.photoUrl, coupleId);
  if (!photoCheck.ok) {
    if (photoCheck.status === 403) {
      await writeAuditLog({
        actorUserId: auth.userId,
        action: "diet.log.forbidden_photo",
        target: "api/diet/logs",
        ipHash: signals.ipHash,
      });
    }
    return applyRefreshedCookies(
      jsonNoStore({ error: photoCheck.error }, photoCheck.status),
      auth
    );
  }

  try {
    const outcome = await withTransaction<PostOutcome>(async (tx) => {
      const userRes = await tx.query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
      );
      const dateInfo = getLocalDateInfo(userRes.rows[0]?.timezone);

      let resolvedSlotId = parsed.data.slotId ?? null;
      const resolvedOptionId = parsed.data.optionId ?? null;
      let optionTitle: string | null = null;
      let optionItems: string[] | undefined;
      let optionMacros: ReturnType<typeof computeOptionMacros> = null;

      if (resolvedSlotId) {
        const slotRes = await tx.query<{
          id: string;
          user_id: string;
          is_active: boolean;
        }>(
          `
          SELECT ms.id, dp.user_id, dp.is_active
          FROM meal_slots ms
          INNER JOIN diet_plans dp ON dp.id = ms.plan_id
          WHERE ms.id = $1
          LIMIT 1
          `,
          [resolvedSlotId]
        );
        const slotRow = slotRes.rows[0];
        if (!slotRow) {
          return { ok: false, status: 404, error: "Meal slot not found" };
        }
        if (slotRow.user_id !== auth.userId) {
          await writeAuditLog(
            {
              actorUserId: auth.userId,
              action: "diet.log.slot_idor_attempt",
              target: `meal_slot:${resolvedSlotId}`,
              ipHash: signals.ipHash,
            },
            tx
          );
          return { ok: false, status: 403, error: "Forbidden" };
        }
        if (slotRow.is_active === false) {
          return {
            ok: false,
            status: 404,
            error: "Meal slot is not in active diet plan",
          };
        }
      }

      if (resolvedOptionId) {
        const optRes = await tx.query<{
          id: string;
          slot_id: string;
          title: string;
          items_json: unknown;
          est_calories: number | null;
          est_protein_g: number | null;
          est_carbs_g: number | null;
          est_fat_g: number | null;
          user_id: string;
          is_active: boolean;
        }>(
          `
          SELECT
            mo.id,
            mo.slot_id,
            mo.title,
            mo.items_json,
            mo.est_calories,
            mo.est_protein_g,
            mo.est_carbs_g,
            mo.est_fat_g,
            dp.user_id,
            dp.is_active
          FROM meal_options mo
          INNER JOIN meal_slots ms ON ms.id = mo.slot_id
          INNER JOIN diet_plans dp ON dp.id = ms.plan_id
          WHERE mo.id = $1
          LIMIT 1
          `,
          [resolvedOptionId]
        );
        const optRow = optRes.rows[0];
        if (!optRow) {
          return { ok: false, status: 404, error: "Meal option not found" };
        }
        if (optRow.user_id !== auth.userId) {
          await writeAuditLog(
            {
              actorUserId: auth.userId,
              action: "diet.log.option_idor_attempt",
              target: `meal_option:${resolvedOptionId}`,
              ipHash: signals.ipHash,
            },
            tx
          );
          return { ok: false, status: 403, error: "Forbidden" };
        }
        if (optRow.is_active === false) {
          return {
            ok: false,
            status: 404,
            error: "Meal option is not in active diet plan",
          };
        }
        if (resolvedSlotId && resolvedSlotId !== optRow.slot_id) {
          return {
            ok: false,
            status: 400,
            error: "Meal option does not belong to specified slot",
          };
        }
        resolvedSlotId = optRow.slot_id;
        optionTitle = optRow.title;
        optionItems = Array.isArray(optRow.items_json)
          ? optRow.items_json.map((x) => String(x))
          : undefined;
        optionMacros = computeOptionMacros({
          title: optRow.title,
          items: optionItems ?? [],
          estCalories: optRow.est_calories,
          estProteinG: optRow.est_protein_g,
          estCarbsG: optRow.est_carbs_g,
          estFatG: optRow.est_fat_g,
        });
      }

      let resolvedFoodTitle: string | null = null;
      let resolvedFoodGrams: number | null = parsed.data.grams ?? null;
      let resolvedFoodMacros:
        | { calories: number; proteinG: number; carbsG: number; fatG: number }
        | null = null;

      if (parsed.data.foodId) {
        const foodRes = await tx.query<{
          id: string;
          owner_user_id: string | null;
          couple_id: string | null;
          name: string;
          default_grams: string | number;
          kcal_per_100g: string | number;
          protein_per_100g: string | number;
          carbs_per_100g: string | number;
          fat_per_100g: string | number;
        }>(
          `
          SELECT
            id,
            owner_user_id,
            couple_id,
            name,
            default_grams,
            kcal_per_100g,
            protein_per_100g,
            carbs_per_100g,
            fat_per_100g
          FROM foods
          WHERE id = $1
          LIMIT 1
          `,
          [parsed.data.foodId]
        );
        const foodRow = foodRes.rows[0];
        if (!foodRow) {
          return { ok: false, status: 404, error: "Food not found" };
        }
        const canUseFood =
          foodRow.owner_user_id === null ||
          foodRow.owner_user_id === auth.userId ||
          foodRow.couple_id === coupleId;
        if (!canUseFood) {
          return { ok: false, status: 403, error: "Forbidden" };
        }

        const grams =
          parsed.data.grams ?? (Number(foodRow.default_grams) || 100);
        const factor = grams / 100;
        resolvedFoodTitle = foodRow.name;
        resolvedFoodGrams = Math.round(grams * 100) / 100;
        resolvedFoodMacros = {
          calories: Math.round(Number(foodRow.kcal_per_100g) * factor),
          proteinG:
            Math.round(Number(foodRow.protein_per_100g) * factor * 10) / 10,
          carbsG:
            Math.round(Number(foodRow.carbs_per_100g) * factor * 10) / 10,
          fatG: Math.round(Number(foodRow.fat_per_100g) * factor * 10) / 10,
        };
      }

      const customTitle =
        parsed.data.customTitle ??
        resolvedFoodTitle ??
        (parsed.data.isFreeMeal && !optionTitle ? "Refeição Livre" : null);
      const idempotencyKey = parsed.data.idempotencyKey ?? null;

      let row: MealLogRow | undefined;
      let deduplicated = false;

      if (idempotencyKey) {
        const inserted = await tx.query<MealLogRow>(
          `
          INSERT INTO meal_logs (
            user_id,
            couple_id,
            slot_id,
            option_id,
            custom_title,
            is_free_meal,
            photo_url,
            logged_date,
            idempotency_key
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9)
          ON CONFLICT (user_id, idempotency_key) DO NOTHING
          RETURNING
            id,
            user_id,
            couple_id,
            slot_id,
            option_id,
            custom_title,
            is_free_meal,
            photo_url,
            logged_date::text AS logged_date,
            idempotency_key,
            created_at
          `,
          [
            auth.userId,
            coupleId,
            resolvedSlotId,
            resolvedOptionId,
            customTitle,
            parsed.data.isFreeMeal,
            photoCheck.value,
            dateInfo.localDate,
            idempotencyKey,
          ]
        );
        row = inserted.rows[0];
        if (!row) {
          const existingRes = await tx.query<MealLogRow>(
            `
            SELECT
              id,
              user_id,
              couple_id,
              slot_id,
              option_id,
              custom_title,
              is_free_meal,
              photo_url,
              logged_date::text AS logged_date,
              idempotency_key,
              created_at
            FROM meal_logs
            WHERE user_id = $1 AND idempotency_key = $2
            LIMIT 1
            `,
            [auth.userId, idempotencyKey]
          );
          row = existingRes.rows[0];
          deduplicated = true;
        }
      } else {
        const inserted = await tx.query<MealLogRow>(
          `
          INSERT INTO meal_logs (
            user_id,
            couple_id,
            slot_id,
            option_id,
            custom_title,
            is_free_meal,
            photo_url,
            logged_date
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date)
          RETURNING
            id,
            user_id,
            couple_id,
            slot_id,
            option_id,
            custom_title,
            is_free_meal,
            photo_url,
            logged_date::text AS logged_date,
            idempotency_key,
            created_at
          `,
          [
            auth.userId,
            coupleId,
            resolvedSlotId,
            resolvedOptionId,
            customTitle,
            parsed.data.isFreeMeal,
            photoCheck.value,
            dateInfo.localDate,
          ]
        );
        row = inserted.rows[0];
      }

      if (!row) {
        throw new Error("Failed to persist meal log");
      }

      const persistedMacros = parsed.data.macros ?? resolvedFoodMacros;
      if (
        !deduplicated &&
        (parsed.data.foodId || resolvedFoodGrams !== null || persistedMacros)
      ) {
        await tx.query(
          `
          UPDATE meal_logs
          SET
            food_id = $2,
            grams = $3,
            calories = $4,
            protein_g = $5,
            carbs_g = $6,
            fat_g = $7
          WHERE id = $1
          `,
          [
            row.id,
            parsed.data.foodId ?? null,
            resolvedFoodGrams,
            persistedMacros ? Math.round(persistedMacros.calories) : null,
            persistedMacros ? persistedMacros.proteinG : null,
            persistedMacros ? persistedMacros.carbsG : null,
            persistedMacros ? persistedMacros.fatG : null,
          ]
        );
      }

      let pendingFeedPost: {
        postId: string;
        partnerId: string | null;
        authorName: string;
        preview: string;
      } | null = null;

      if (!deduplicated && parsed.data.shareToFeed) {
        const feedCaption =
          parsed.data.caption ?? customTitle ?? optionTitle ?? "Refeição registrada";
        const feedRes = await tx.query<{ id: string }>(
          `
          INSERT INTO feed_posts (
            couple_id,
            author_id,
            post_type,
            ref_id,
            caption,
            media_url,
            metadata_json
          )
          VALUES ($1, $2, 'meal', $3, $4, $5, $6::jsonb)
          RETURNING id
          `,
          [
            coupleId,
            auth.userId,
            row.id,
            feedCaption,
            photoCheck.value,
            JSON.stringify({
              slotId: resolvedSlotId,
              optionId: resolvedOptionId,
              isFreeMeal: parsed.data.isFreeMeal,
              mealTitle: customTitle ?? optionTitle ?? "Refeição",
              items: parsed.data.macros?.items ?? optionItems,
              calories:
                parsed.data.macros?.calories ?? optionMacros?.calories ?? null,
              proteinG:
                parsed.data.macros?.proteinG ?? optionMacros?.proteinG ?? null,
              carbsG:
                parsed.data.macros?.carbsG ?? optionMacros?.carbsG ?? null,
              fatG: parsed.data.macros?.fatG ?? optionMacros?.fatG ?? null,
            }),
          ]
        );

        const authorRes = await tx.query<{
          display_name: string;
          partner_id: string | null;
        }>(
          `
          SELECT
            u.display_name,
            CASE
              WHEN c.partner_a_id = $1 THEN c.partner_b_id
              ELSE c.partner_a_id
            END AS partner_id
          FROM users u
          INNER JOIN couples c
            ON c.id = $2
           AND (c.partner_a_id = u.id OR c.partner_b_id = u.id)
          WHERE u.id = $1
          LIMIT 1
          `,
          [auth.userId, coupleId]
        );

        pendingFeedPost = {
          postId: feedRes.rows[0]?.id ?? row.id,
          partnerId: authorRes.rows[0]?.partner_id ?? null,
          authorName: authorRes.rows[0]?.display_name ?? "Seu par",
          preview: feedCaption,
        };
      }

      const completion = await evaluateUserDayCompletion(
        tx,
        auth.userId,
        dateInfo
      );
      let streak: AtomicStreakCheckInResult | null = null;
      if (completion.completed) {
        streak = await applyAtomicStreakCheckIn(tx, {
          userId: auth.userId,
          coupleId,
          localDate: dateInfo.localDate,
        });
      }

      if (pendingFeedPost && !pendingFeedPost.partnerId && streak?.partnerId) {
        pendingFeedPost.partnerId = streak.partnerId;
      }

      return {
        ok: true,
        status: deduplicated ? 200 : 201,
        deduplicated,
        sharedToFeed: !deduplicated && Boolean(parsed.data.shareToFeed),
        feedNotification: pendingFeedPost,
        log: serializeMealLog(row),
        localDate: dateInfo.localDate,
        completion,
        streak,
      };
    });

    if (!outcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: outcome.error }, outcome.status),
        auth
      );
    }

    await safeInvalidateTodayCache(auth.userId, outcome.localDate);
    if (outcome.sharedToFeed) {
      await safeInvalidateFeedCache(coupleId);
    }
    if (outcome.feedNotification?.partnerId) {
      await safeEnqueueFeedPostPush({
        partnerId: outcome.feedNotification.partnerId,
        coupleId,
        postId: outcome.feedNotification.postId,
        authorId: auth.userId,
        authorName: outcome.feedNotification.authorName,
        postType: "meal",
        preview: outcome.feedNotification.preview,
      });
    }
    if (outcome.streak?.partnerId && outcome.streak.partnerLocalDate) {
      await safeInvalidateTodayCache(
        outcome.streak.partnerId,
        outcome.streak.partnerLocalDate
      );
    }

    return applyRefreshedCookies(
      jsonNoStore(
        {
          deduplicated: outcome.deduplicated,
          log: outcome.log,
          completion: outcome.completion,
          streak: outcome.streak,
        },
        outcome.status
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "diet_log_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to save meal log" }, 500),
      auth
    );
  }
}

type DeleteOutcome =
  | {
      ok: true;
      id: string;
      loggedDate: string;
      localDate: string;
      partnerId: string | null;
      partnerLocalDate: string | null;
      streakRolledBack: boolean;
    }
  | {
      ok: false;
      status: 403 | 404;
      error: string;
    };

export async function DELETE(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req, { requirePaired: true });
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const signals = getRequestSignals(req);

  const queryId = new URL(req.url).searchParams.get("id");
  let logId: string;

  if (queryId !== null) {
    const idCheck = z.string().uuid().safeParse(queryId);
    if (!idCheck.success) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Invalid meal log id" }, 400),
        auth
      );
    }
    logId = idCheck.data;
  } else {
    const parsed = await parseJsonBody(req, deleteMealLogSchema);
    if (!parsed.ok) {
      return applyRefreshedCookies(parsed.response, auth);
    }
    logId = parsed.data.id;
  }

  try {
    const outcome = await withTransaction<DeleteOutcome>(async (tx) => {
      const existingRes = await tx.query<{
        id: string;
        user_id: string;
        logged_date: string | Date;
      }>(
        `
        SELECT id, user_id, logged_date::text AS logged_date
        FROM meal_logs
        WHERE id = $1
        LIMIT 1
        `,
        [logId]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        return { ok: false, status: 404, error: "Meal log not found" };
      }

      if (existing.user_id !== auth.userId) {
        await writeAuditLog(
          {
            actorUserId: auth.userId,
            action: "diet.log.delete_idor_attempt",
            target: `meal_log:${logId}`,
            ipHash: signals.ipHash,
          },
          tx
        );
        return { ok: false, status: 403, error: "Forbidden" };
      }

      const userRes = await tx.query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
      );
      const dateInfo = getLocalDateInfo(userRes.rows[0]?.timezone);
      const localDate = dateInfo.localDate;
      const loggedDate = normalizeDateString(existing.logged_date) ?? localDate;

      await tx.query(
        `DELETE FROM meal_logs WHERE id = $1 AND user_id = $2`,
        [logId, auth.userId]
      );

      let streakRolledBack = false;
      let partnerId: string | null = null;
      let partnerLocalDate: string | null = null;

      if (loggedDate === localDate) {
        const completionNow = await evaluateUserDayCompletion(
          tx,
          auth.userId,
          dateInfo
        );

        if (!completionNow.completed) {
          let coupleRow: {
            id: string;
            partner_a_id: string;
            partner_b_id: string | null;
            couple_streak: number;
            last_both_completed_date: string | Date | null;
          } | null = null;

          if (auth.coupleId) {
            const coupleRes = await tx.query<{
              id: string;
              partner_a_id: string;
              partner_b_id: string | null;
              couple_streak: number;
              last_both_completed_date: string | Date | null;
            }>(
              `
              SELECT
                id,
                partner_a_id,
                partner_b_id,
                couple_streak,
                last_both_completed_date::text AS last_both_completed_date
              FROM couples
              WHERE id = $1
              FOR UPDATE
              `,
              [auth.coupleId]
            );
            coupleRow = coupleRes.rows[0] ?? null;
          }

          const streakRes = await tx.query<{
            user_id: string;
            current_streak: number;
            freeze_tokens: number;
            last_completed_date: string | Date | null;
          }>(
            `
            SELECT
              user_id,
              current_streak,
              freeze_tokens,
              last_completed_date::text AS last_completed_date
            FROM user_streaks
            WHERE user_id = $1
            FOR UPDATE
            `,
            [auth.userId]
          );

          const streakRow = streakRes.rows[0];
          const lastCompleted = normalizeDateString(
            streakRow?.last_completed_date
          );

          if (streakRow && lastCompleted === localDate) {
            const prevStreak = streakRow.current_streak;
            const nextStreak = Math.max(0, prevStreak - 1);
            const nextLastCompleted =
              prevStreak > 1 ? shiftLocalDate(localDate, -1) : null;
            const nextFreezeTokens =
              prevStreak > 0 &&
              prevStreak % 7 === 0 &&
              streakRow.freeze_tokens > 0
                ? streakRow.freeze_tokens - 1
                : streakRow.freeze_tokens;

            await tx.query(
              `
              UPDATE user_streaks
              SET
                current_streak = $2,
                freeze_tokens = $3,
                last_completed_date = $4::date,
                updated_at = NOW()
              WHERE user_id = $1
              `,
              [auth.userId, nextStreak, nextFreezeTokens, nextLastCompleted]
            );
            streakRolledBack = true;
          }

          const lastBoth = normalizeDateString(
            coupleRow?.last_both_completed_date
          );
          if (coupleRow && lastBoth === localDate) {
            const prevCoupleStreak = coupleRow.couple_streak;
            const nextCoupleStreak = Math.max(0, prevCoupleStreak - 1);
            const nextLastBoth =
              prevCoupleStreak > 1 ? shiftLocalDate(localDate, -1) : null;

            await tx.query(
              `
              UPDATE couples
              SET
                couple_streak = $2,
                last_both_completed_date = $3::date
              WHERE id = $1
              `,
              [coupleRow.id, nextCoupleStreak, nextLastBoth]
            );

            partnerId =
              coupleRow.partner_a_id === auth.userId
                ? coupleRow.partner_b_id
                : coupleRow.partner_a_id;
            if (partnerId) {
              const partnerRes = await tx.query<{ timezone: string | null }>(
                `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
                [partnerId]
              );
              partnerLocalDate = getLocalDateInfo(
                partnerRes.rows[0]?.timezone
              ).localDate;
            }
          }
        }
      }

      return {
        ok: true,
        id: existing.id,
        loggedDate,
        localDate,
        partnerId,
        partnerLocalDate,
        streakRolledBack,
      };
    });

    if (!outcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: outcome.error }, outcome.status),
        auth
      );
    }

    await safeInvalidateTodayCache(
      auth.userId,
      outcome.loggedDate,
      outcome.localDate
    );
    if (outcome.partnerId && outcome.partnerLocalDate) {
      await safeInvalidateTodayCache(
        outcome.partnerId,
        outcome.partnerLocalDate
      );
    }

    return applyRefreshedCookies(
      jsonNoStore(
        {
          deleted: true,
          id: outcome.id,
          loggedDate: outcome.loggedDate,
          streakRolledBack: outcome.streakRolledBack,
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "diet_log_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete meal log" }, 500),
      auth
    );
  }
}
