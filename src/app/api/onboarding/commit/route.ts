import type { NextRequest } from "next/server";
import {
  onboardingCommitSchema,
  type OnboardingCommitInput,
} from "@/lib/ai/schemas";
import { checkRateLimit, delCacheKeys } from "@/lib/cache/redis";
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
import { getLocalDateInfo, safeInvalidateTodayCache } from "@/lib/streak/engine";

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const signals = getRequestSignals(req);

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:onboarding:commit:${auth.userId}`, 20, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "onboarding_commit_ratelimit_error",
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
    await writeAuditLog({
      actorUserId: auth.userId,
      action: "onboarding.commit.rate_limited",
      target: "api/onboarding/commit",
      ipHash: signals.ipHash,
    });
    return applyRefreshedCookies(
      jsonNoStore(
        { error: "Too many commit attempts, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, onboardingCommitSchema, 131_072);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const data = parsed.data as OnboardingCommitInput;
  const resolvedWaterGoal =
    data.dailyWaterGoalMl ?? data.dietPlan?.dailyWaterGoalMl ?? null;
  const hasKcalUpdate =
    data.dailyKcalTarget !== undefined ||
    (data.dietPlan?.dailyKcalTarget !== undefined &&
      data.dietPlan.dailyKcalTarget !== null);
  const resolvedKcalTarget =
    data.dailyKcalTarget !== undefined
      ? data.dailyKcalTarget
      : (data.dietPlan?.dailyKcalTarget ?? null);

  try {
    const result = await withTransaction(async (tx) => {
      let dietPlanId: string | null = null;
      let workoutRoutineId: string | null = null;

      if (data.dietPlan) {
        await tx.query(
          `
          UPDATE diet_plans
          SET is_active = false
          WHERE user_id = $1 AND is_active = true
          `,
          [auth.userId]
        );

        const planRes = await tx.query<{ id: string }>(
          `
          INSERT INTO diet_plans (user_id, raw_text, is_active, weekly_free_meals_limit)
          VALUES ($1, $2, true, $3)
          RETURNING id
          `,
          [
            auth.userId,
            data.rawDietText ?? "",
            data.dietPlan.weeklyFreeMealsLimit,
          ]
        );
        dietPlanId = planRes.rows[0]?.id ?? null;
        if (!dietPlanId) {
          throw new Error("Failed to insert diet plan");
        }

        for (let slotIdx = 0; slotIdx < data.dietPlan.slots.length; slotIdx += 1) {
          const slot = data.dietPlan.slots[slotIdx];
          const slotRes = await tx.query<{ id: string }>(
            `
            INSERT INTO meal_slots (plan_id, name, time_hint, sort_order, daily_limit)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id
            `,
            [
              dietPlanId,
              slot.name,
              slot.timeHint ?? null,
              slotIdx,
              slot.dailyLimit,
            ]
          );
          const slotId = slotRes.rows[0]?.id;
          if (!slotId) {
            throw new Error("Failed to insert meal slot");
          }

          for (let optIdx = 0; optIdx < slot.options.length; optIdx += 1) {
            const option = slot.options[optIdx];
            await tx.query(
              `
              INSERT INTO meal_options (
                slot_id,
                title,
                items_json,
                est_calories,
                est_protein_g,
                est_carbs_g,
                est_fat_g,
                sort_order
              )
              VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8)
              `,
              [
                slotId,
                option.title,
                JSON.stringify(option.items),
                option.estCalories ?? null,
                option.estProteinG ?? null,
                option.estCarbsG ?? null,
                option.estFatG ?? null,
                optIdx,
              ]
            );
          }
        }
      }

      if (data.workoutRoutine) {
        await tx.query(
          `
          UPDATE workout_routines
          SET is_active = false
          WHERE user_id = $1 AND is_active = true
          `,
          [auth.userId]
        );

        const routineRes = await tx.query<{ id: string }>(
          `
          INSERT INTO workout_routines (user_id, name, raw_text, is_active)
          VALUES ($1, $2, $3, true)
          RETURNING id
          `,
          [
            auth.userId,
            data.workoutRoutine.name,
            data.rawWorkoutText ?? "",
          ]
        );
        workoutRoutineId = routineRes.rows[0]?.id ?? null;
        if (!workoutRoutineId) {
          throw new Error("Failed to insert workout routine");
        }

        const insertedDayIds: string[] = [];
        for (let dayIdx = 0; dayIdx < data.workoutRoutine.days.length; dayIdx += 1) {
          const day = data.workoutRoutine.days[dayIdx];
          const backwardMirrorId =
            day.mirrorsDayIndex !== null &&
            day.mirrorsDayIndex !== undefined &&
            day.mirrorsDayIndex < dayIdx
              ? (insertedDayIds[day.mirrorsDayIndex] ?? null)
              : null;

          const dayRes = await tx.query<{ id: string }>(
            `
            INSERT INTO workout_days (
              routine_id,
              day_of_week,
              label,
              focus_muscles,
              mirrors_day_id,
              sort_order
            )
            VALUES ($1, $2, $3, $4::text[], $5, $6)
            RETURNING id
            `,
            [
              workoutRoutineId,
              day.dayOfWeek ?? null,
              day.label,
              day.focusMuscles,
              backwardMirrorId,
              dayIdx,
            ]
          );
          const dayId = dayRes.rows[0]?.id;
          if (!dayId) {
            throw new Error("Failed to insert workout day");
          }
          insertedDayIds.push(dayId);
        }

        for (let dayIdx = 0; dayIdx < data.workoutRoutine.days.length; dayIdx += 1) {
          const day = data.workoutRoutine.days[dayIdx];
          const dayId = insertedDayIds[dayIdx];

          if (
            day.mirrorsDayIndex !== null &&
            day.mirrorsDayIndex !== undefined &&
            day.mirrorsDayIndex > dayIdx
          ) {
            const forwardMirrorId = insertedDayIds[day.mirrorsDayIndex];
            if (forwardMirrorId) {
              await tx.query(
                `UPDATE workout_days SET mirrors_day_id = $1 WHERE id = $2`,
                [forwardMirrorId, dayId]
              );
            }
          }

          for (let exIdx = 0; exIdx < day.exercises.length; exIdx += 1) {
            const ex = day.exercises[exIdx];
            await tx.query(
              `
              INSERT INTO workout_exercises (
                day_id,
                name,
                muscle_group,
                target_sets,
                target_reps,
                rest_seconds,
                is_open_slot,
                notes,
                sort_order
              )
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
              `,
              [
                dayId,
                ex.name,
                ex.muscleGroup ?? null,
                ex.targetSets,
                ex.targetReps,
                ex.restSeconds,
                ex.isOpenSlot,
                ex.notes ?? null,
                exIdx,
              ]
            );
          }
        }
      }

      const userRes = await tx.query<{ timezone: string | null }>(
        `
        UPDATE users
        SET
          onboarding_completed = true,
          daily_water_goal_ml = COALESCE($2, daily_water_goal_ml),
          daily_kcal_target = CASE WHEN $3::boolean THEN $4 ELSE daily_kcal_target END
        WHERE id = $1
        RETURNING timezone
        `,
        [auth.userId, resolvedWaterGoal, hasKcalUpdate, resolvedKcalTarget]
      );

      await writeAuditLog(
        {
          actorUserId: auth.userId,
          action: "onboarding.commit.success",
          target: `user:${auth.userId}`,
          ipHash: signals.ipHash,
          metadata: {
            hasDietPlan: Boolean(dietPlanId),
            hasWorkoutRoutine: Boolean(workoutRoutineId),
          },
        },
        tx
      );

      return {
        onboardingCompleted: true,
        dietPlanId,
        workoutRoutineId,
        timezone: userRes.rows[0]?.timezone ?? null,
      };
    });

    try {
      await delCacheKeys(`today:${auth.userId}`);
    } catch (cacheErr) {
      console.warn(
        JSON.stringify(
          redactSensitive({
            type: "onboarding_commit_cache_invalidation_error",
            error: cacheErr,
          })
        )
      );
    }

    const localDate = getLocalDateInfo(result.timezone).localDate;
    await safeInvalidateTodayCache(auth.userId, localDate);

    return applyRefreshedCookies(
      jsonNoStore(
        {
          onboardingCompleted: result.onboardingCompleted,
          dietPlanId: result.dietPlanId,
          workoutRoutineId: result.workoutRoutineId,
        },
        201
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "onboarding_commit_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to save onboarding plans" }, 500),
      auth
    );
  }
}
