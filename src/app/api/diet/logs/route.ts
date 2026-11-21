import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { withTransaction } from "@/lib/db/pool";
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
  validateCouplePhotoUrl,
  type AtomicStreakCheckInResult,
  type EvaluatedDayCompletion,
} from "@/lib/streak/engine";
import { safeInvalidateFeedCache } from "@/lib/social/feed-helpers";

const createMealLogSchema = z
  .object({
    slotId: z.string().uuid().nullable().optional(),
    optionId: z.string().uuid().nullable().optional(),
    customTitle: z.string().trim().min(1).max(160).nullable().optional(),
    isFreeMeal: z.boolean().optional().default(false),
    photoUrl: z.string().trim().min(1).max(300).nullable().optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
    shareToFeed: z.boolean().optional().default(false),
    caption: z.string().trim().min(1).max(500).nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      Boolean(
        data.slotId || data.optionId || data.customTitle || data.isFreeMeal
      ),
    {
      message: "Must specify slotId, optionId, customTitle, or isFreeMeal",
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
  couple_id: string;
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
          user_id: string;
          is_active: boolean;
        }>(
          `
          SELECT mo.id, mo.slot_id, mo.title, dp.user_id, dp.is_active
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
      }

      const customTitle =
        parsed.data.customTitle ??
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

      if (!deduplicated && parsed.data.shareToFeed) {
        await tx.query(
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
          `,
          [
            coupleId,
            auth.userId,
            row.id,
            parsed.data.caption ?? customTitle ?? optionTitle ?? "Refeição registrada",
            photoCheck.value,
            JSON.stringify({
              slotId: resolvedSlotId,
              optionId: resolvedOptionId,
              isFreeMeal: parsed.data.isFreeMeal,
            }),
          ]
        );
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

      return {
        ok: true,
        status: deduplicated ? 200 : 201,
        deduplicated,
        sharedToFeed: !deduplicated && Boolean(parsed.data.shareToFeed),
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
      const localDate = getLocalDateInfo(userRes.rows[0]?.timezone).localDate;

      await tx.query(
        `DELETE FROM meal_logs WHERE id = $1 AND user_id = $2`,
        [logId, auth.userId]
      );

      return {
        ok: true,
        id: existing.id,
        loggedDate: normalizeDateString(existing.logged_date) ?? localDate,
        localDate,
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

    return applyRefreshedCookies(
      jsonNoStore(
        {
          deleted: true,
          id: outcome.id,
          loggedDate: outcome.loggedDate,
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
