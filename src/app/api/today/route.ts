import type { NextRequest } from "next/server";
import { getCachedJson, setCachedJson } from "@/lib/cache/redis";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { redactSensitive } from "@/lib/security/logger";
import {
  computeApolloState,
  computeDayCompletion,
  getLocalDateInfo,
  isStreakGraceDayOfWeek,
  normalizeDateString,
  shiftLocalDate,
} from "@/lib/streak/engine";
import {
  normalizeAppAccent,
  normalizeAvatarRingColor,
} from "@/lib/theme/appearance";
import {
  normalizeWorkoutModality,
  parseSessionDetails,
} from "@/lib/workouts/modalities";

const TODAY_CACHE_TTL_SECONDS = 60;

interface UserProfileRow {
  id: string;
  display_name: string;
  avatar_url: string | null;
  accent_color?: string | null;
  avatar_ring_color?: string | null;
  timezone: string | null;
  daily_water_goal_ml: number;
  daily_kcal_target: number | null;
  onboarding_completed: boolean;
}

interface StreakRow {
  current_streak: number;
  longest_streak: number;
  freeze_tokens: number;
  last_completed_date: string | Date | null;
}

interface CouplePartnerRow {
  couple_id: string;
  couple_streak: number;
  last_both_completed_date: string | Date | null;
  partner_id: string | null;
  partner_display_name: string | null;
  partner_avatar_url: string | null;
  partner_avatar_ring_color?: string | null;
  partner_timezone: string | null;
  partner_current_streak: number | null;
  partner_longest_streak: number | null;
  partner_freeze_tokens: number | null;
  partner_last_completed_date: string | Date | null;
}

interface DietPlanFlatRow {
  plan_id: string;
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

interface TodayMealLogRow {
  id: string;
  slot_id: string | null;
  option_id: string | null;
  custom_title: string | null;
  is_free_meal: boolean;
  photo_url: string | null;
  logged_date: string | Date;
  created_at: string | Date;
}

interface WorkoutDayFlatRow {
  routine_id: string;
  routine_name: string;
  day_id: string;
  day_of_week: number | null;
  day_label: string;
  focus_muscles: string[];
  mirrors_day_id: string | null;
  exercise_id: string | null;
  exercise_name: string | null;
  muscle_group: string | null;
  target_sets: number | null;
  target_reps: string | null;
  rest_seconds: number | null;
  is_open_slot: boolean | null;
  notes: string | null;
}

interface FinishedSessionRow {
  id: string;
  day_id: string | null;
  modality?: string | null;
  details_json?: unknown;
  title: string;
  started_at: string | Date;
  finished_at: string | Date;
  duration_seconds: number | null;
  total_volume_kg: string | number;
  photo_url: string | null;
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;

  try {
    const userRes = await query<UserProfileRow>(
      `
      SELECT
        id,
        display_name,
        avatar_url,
        accent_color,
        avatar_ring_color,
        timezone,
        daily_water_goal_ml,
        daily_kcal_target,
        onboarding_completed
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

    const dateInfo = getLocalDateInfo(userRow.timezone);
    const cacheKey = `today:${auth.userId}:${dateInfo.localDate}`;

    try {
      const cached = await getCachedJson<Record<string, unknown>>(cacheKey);
      if (cached) {
        return applyRefreshedCookies(jsonNoStore(cached, 200), auth);
      }
    } catch (cacheReadErr) {
      console.warn(
        JSON.stringify(
          redactSensitive({
            type: "today_cache_read_error",
            error: cacheReadErr,
          })
        )
      );
    }

    const [
      streakRes,
      coupleRes,
      dietRes,
      mealLogsRes,
      weeklyFreeRes,
      waterRes,
      workoutRes,
      finishedSessionsRes,
    ] = await Promise.all([
      query<StreakRow>(
        `
        SELECT
          current_streak,
          longest_streak,
          freeze_tokens,
          last_completed_date::text AS last_completed_date
        FROM user_streaks
        WHERE user_id = $1
        LIMIT 1
        `,
        [auth.userId]
      ),
      auth.coupleId
        ? query<CouplePartnerRow>(
            `
            SELECT
              c.id AS couple_id,
              c.couple_streak,
              c.last_both_completed_date::text AS last_both_completed_date,
              CASE WHEN c.partner_a_id = $1 THEN c.partner_b_id ELSE c.partner_a_id END AS partner_id,
              pu.display_name AS partner_display_name,
              pu.avatar_url AS partner_avatar_url,
              pu.avatar_ring_color AS partner_avatar_ring_color,
              pu.timezone AS partner_timezone,
              ps.current_streak AS partner_current_streak,
              ps.longest_streak AS partner_longest_streak,
              ps.freeze_tokens AS partner_freeze_tokens,
              ps.last_completed_date::text AS partner_last_completed_date
            FROM couples c
            LEFT JOIN users pu
              ON pu.id = CASE WHEN c.partner_a_id = $1 THEN c.partner_b_id ELSE c.partner_a_id END
            LEFT JOIN user_streaks ps
              ON ps.user_id = pu.id
            WHERE c.id = $2
            LIMIT 1
            `,
            [auth.userId, auth.coupleId]
          )
        : Promise.resolve({ rows: [] as CouplePartnerRow[] }),
      query<DietPlanFlatRow>(
        `
        SELECT
          dp.id AS plan_id,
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
      query<TodayMealLogRow>(
        `
        SELECT
          ml.id,
          ml.slot_id,
          ml.option_id,
          ml.custom_title,
          ml.is_free_meal,
          ml.photo_url,
          ml.logged_date::text AS logged_date,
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
        [auth.userId, dateInfo.localDate]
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
        [auth.userId, dateInfo.weekStartDate, dateInfo.weekEndDate]
      ),
      query<{ total_ml: number }>(
        `
        SELECT COALESCE(SUM(amount_ml), 0)::int AS total_ml
        FROM water_logs
        WHERE user_id = $1 AND logged_date = $2::date
        `,
        [auth.userId, dateInfo.localDate]
      ),
      query<WorkoutDayFlatRow>(
        `
        SELECT
          wr.id AS routine_id,
          wr.name AS routine_name,
          wd.id AS day_id,
          wd.day_of_week,
          wd.label AS day_label,
          wd.focus_muscles,
          wd.mirrors_day_id,
          we.id AS exercise_id,
          we.name AS exercise_name,
          we.muscle_group,
          we.target_sets,
          we.target_reps,
          we.rest_seconds,
          we.is_open_slot,
          we.notes
        FROM workout_routines wr
        INNER JOIN workout_days wd ON wd.routine_id = wr.id
        LEFT JOIN workout_exercises we ON we.day_id = COALESCE(wd.mirrors_day_id, wd.id)
        WHERE wr.user_id = $1
          AND wr.is_active = true
          AND wd.day_of_week = $2
        ORDER BY wd.sort_order ASC, we.sort_order ASC
        `,
        [auth.userId, dateInfo.dayOfWeek]
      ),
      query<FinishedSessionRow>(
        `
        SELECT
          id,
          day_id,
          modality,
          details_json,
          title,
          started_at,
          finished_at,
          duration_seconds,
          total_volume_kg,
          photo_url
        FROM workout_sessions
        WHERE user_id = $1
          AND finished_at IS NOT NULL
          AND (finished_at AT TIME ZONE $2)::date = $3::date
        ORDER BY finished_at DESC
        `,
        [auth.userId, dateInfo.timezone, dateInfo.localDate]
      ),
    ]);

    // Group active diet slots & options
    const dietPlanId = dietRes.rows[0]?.plan_id ?? null;
    const weeklyFreeMealsLimit = dietRes.rows[0]?.weekly_free_meals_limit ?? 1;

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

    for (const row of dietRes.rows) {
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
    const totalActiveSlots = slots.length;
    const requiredSlotsForCompletion =
      totalActiveSlots > 0 ? Math.ceil((totalActiveSlots * 4) / 5) : 0;

    const distinctLoggedSlotIds = new Set<string>();
    let freeMealsToday = 0;
    const logs = mealLogsRes.rows.map((row) => {
      if (row.is_free_meal) {
        freeMealsToday += 1;
      } else if (row.slot_id && slotsMap.has(row.slot_id)) {
        distinctLoggedSlotIds.add(row.slot_id);
      }
      return {
        id: row.id,
        slotId: row.slot_id,
        optionId: row.option_id,
        customTitle: row.custom_title,
        isFreeMeal: row.is_free_meal,
        photoUrl: row.photo_url,
        loggedDate: normalizeDateString(row.logged_date) ?? dateInfo.localDate,
        createdAt:
          row.created_at instanceof Date
            ? row.created_at.toISOString()
            : String(row.created_at),
      };
    });

    const freeMealsUsedThisWeek = weeklyFreeRes.rows[0]?.count ?? 0;

    // Group scheduled workout days & exercises
    const scheduledDaysMap = new Map<
      string,
      {
        id: string;
        dayOfWeek: number | null;
        label: string;
        focusMuscles: string[];
        mirrorsDayId: string | null;
        exercises: Array<{
          id: string;
          name: string;
          muscleGroup: string | null;
          targetSets: number;
          targetReps: string;
          restSeconds: number;
          isOpenSlot: boolean;
          notes: string | null;
        }>;
      }
    >();

    for (const row of workoutRes.rows) {
      let day = scheduledDaysMap.get(row.day_id);
      if (!day) {
        day = {
          id: row.day_id,
          dayOfWeek: row.day_of_week,
          label: row.day_label,
          focusMuscles: Array.isArray(row.focus_muscles) ? row.focus_muscles : [],
          mirrorsDayId: row.mirrors_day_id,
          exercises: [],
        };
        scheduledDaysMap.set(row.day_id, day);
      }
      if (row.exercise_id) {
        day.exercises.push({
          id: row.exercise_id,
          name: row.exercise_name ?? "",
          muscleGroup: row.muscle_group,
          targetSets: row.target_sets ?? 3,
          targetReps: row.target_reps ?? "8-12",
          restSeconds: row.rest_seconds ?? 90,
          isOpenSlot: Boolean(row.is_open_slot),
          notes: row.notes,
        });
      }
    }

    const scheduledDays = Array.from(scheduledDaysMap.values());
    const hasScheduledWorkoutToday = scheduledDays.length > 0;
    const finishedSessionsToday = finishedSessionsRes.rows.map((s) => {
      const mod = normalizeWorkoutModality(s.modality);
      return {
        id: s.id,
        dayId: s.day_id,
        modality: mod,
        details: parseSessionDetails(mod, s.details_json),
        title: s.title,
        startedAt:
          s.started_at instanceof Date
            ? s.started_at.toISOString()
            : String(s.started_at),
        finishedAt:
          s.finished_at instanceof Date
            ? s.finished_at.toISOString()
            : String(s.finished_at),
        durationSeconds: s.duration_seconds,
        totalVolumeKg: Number(s.total_volume_kg),
        photoUrl: s.photo_url,
      };
    });

    const mealCompleted = computeDayCompletion({
      loggedSlots: distinctLoggedSlotIds.size,
      totalActiveSlots,
      freeMealsToday,
      freeMealsUsedThisWeek,
      weeklyFreeMealsLimit,
      hasScheduledWorkoutToday: false,
      finishedWorkoutsToday: finishedSessionsToday.length,
    });

    const isGraceWorkoutDay = isStreakGraceDayOfWeek(dateInfo.dayOfWeek);
    const workoutCompleted =
      isGraceWorkoutDay || !hasScheduledWorkoutToday || finishedSessionsToday.length >= 1;

    const dayCompleted = computeDayCompletion({
      loggedSlots: distinctLoggedSlotIds.size,
      totalActiveSlots,
      freeMealsToday,
      freeMealsUsedThisWeek,
      weeklyFreeMealsLimit,
      hasScheduledWorkoutToday,
      finishedWorkoutsToday: finishedSessionsToday.length,
      dayOfWeek: dateInfo.dayOfWeek,
    });

    const myStreakRow = streakRes.rows[0];
    const myLastCompleted = normalizeDateString(myStreakRow?.last_completed_date);
    const myCompletedToday =
      dayCompleted || myLastCompleted === dateInfo.localDate;
    const myCurrentStreak = myStreakRow?.current_streak ?? 0;
    const myLongestStreak = myStreakRow?.longest_streak ?? 0;

    const apolloState = computeApolloState({
      currentStreak: myCurrentStreak,
      longestStreak: myLongestStreak,
      completedToday: myCompletedToday,
      localHour: dateInfo.localHour,
      dayOfWeek: dateInfo.dayOfWeek,
    });

    const coupleRow = coupleRes.rows[0];
    const partnerDateInfo = coupleRow?.partner_id
      ? getLocalDateInfo(coupleRow.partner_timezone)
      : null;
    const partnerLocalDate = partnerDateInfo?.localDate ?? null;
    let partnerWorkoutsToday = 0;
    if (coupleRow?.partner_id && partnerDateInfo) {
      const partnerWorkoutRes = await query<{ finished_count: number }>(
        `
        SELECT COUNT(*)::int AS finished_count
        FROM workout_sessions
        WHERE user_id = $1
          AND finished_at IS NOT NULL
          AND (finished_at AT TIME ZONE $2)::date = $3::date
        `,
        [coupleRow.partner_id, partnerDateInfo.timezone, partnerDateInfo.localDate]
      );
      partnerWorkoutsToday = partnerWorkoutRes.rows[0]?.finished_count ?? 0;
    }
    const partnerLastCompleted = normalizeDateString(
      coupleRow?.partner_last_completed_date
    );
    const partnerCompletedToday =
      partnerLocalDate !== null && partnerLastCompleted === partnerLocalDate;
    const partnerCurrentStreak = coupleRow?.partner_current_streak ?? 0;

    const WEEK_SHORT_LABELS = ["S", "T", "Q", "Q", "S", "S", "D"] as const;
    const isDateInStreakRange = (
      dateStr: string,
      lastDate: string | null,
      streakLen: number,
      completedTodayFlag: boolean,
      refTodayDate: string
    ): boolean => {
      if (dateStr === refTodayDate && completedTodayFlag) {
        return true;
      }
      if (!lastDate || streakLen <= 0) {
        return false;
      }
      const startDate = shiftLocalDate(lastDate, -(streakLen - 1));
      return dateStr >= startDate && dateStr <= lastDate;
    };

    const weekDays = WEEK_SHORT_LABELS.map((label, idx) => {
      const dateStr = shiftLocalDate(dateInfo.weekStartDate, idx);
      return {
        date: dateStr,
        label,
        isToday: dateStr === dateInfo.localDate,
        meCompleted: isDateInStreakRange(
          dateStr,
          myLastCompleted,
          myCurrentStreak,
          myCompletedToday,
          dateInfo.localDate
        ),
        partnerCompleted: coupleRow?.partner_id
          ? isDateInStreakRange(
              dateStr,
              partnerLastCompleted,
              partnerCurrentStreak,
              partnerCompletedToday,
              partnerLocalDate ?? dateInfo.localDate
            )
          : false,
      };
    });

    const payload = {
      localDate: dateInfo.localDate,
      dayOfWeek: dateInfo.dayOfWeek,
      timezone: dateInfo.timezone,
      paired: Boolean(auth.coupleId),
      apolloState,
      apollo: { state: apolloState },
      user: {
        id: userRow.id,
        displayName: userRow.display_name,
        avatarUrl: userRow.avatar_url,
        accentColor: normalizeAppAccent(userRow.accent_color ?? "mint"),
        avatarRingColor: normalizeAvatarRingColor(
          userRow.avatar_ring_color,
          "mint"
        ),
        dailyWaterGoalMl: userRow.daily_water_goal_ml,
        dailyKcalTarget: userRow.daily_kcal_target,
        onboardingCompleted: userRow.onboarding_completed,
      },
      streak: {
        me: {
          currentStreak: myCurrentStreak,
          longestStreak: myLongestStreak,
          freezeTokens: myStreakRow?.freeze_tokens ?? 0,
          lastCompletedDate: myLastCompleted,
          completedToday: myCompletedToday,
        },
        partner: coupleRow?.partner_id
          ? {
              id: coupleRow.partner_id,
              displayName: coupleRow.partner_display_name ?? "Parceiro(a)",
              avatarUrl: coupleRow.partner_avatar_url,
              avatarRingColor: normalizeAvatarRingColor(
                coupleRow.partner_avatar_ring_color,
                "violet"
              ),
              currentStreak: partnerCurrentStreak,
              longestStreak: coupleRow.partner_longest_streak ?? 0,
              freezeTokens: coupleRow.partner_freeze_tokens ?? 0,
              lastCompletedDate: partnerLastCompleted,
              completedToday: partnerCompletedToday,
            }
          : null,
        coupleStreak: coupleRow?.couple_streak ?? 0,
        lastBothCompletedDate: normalizeDateString(
          coupleRow?.last_both_completed_date
        ),
        weekDays,
      },
      diet: {
        planId: dietPlanId,
        totalActiveSlots,
        requiredSlotsForCompletion,
        loggedSlotsCount: distinctLoggedSlotIds.size,
        freeMealsToday,
        freeMealsUsedThisWeek,
        weeklyFreeMealsLimit,
        slots,
        logs,
      },
      water: {
        totalMl: waterRes.rows[0]?.total_ml ?? 0,
        goalMl: userRow.daily_water_goal_ml,
      },
      workout: {
        routineName: workoutRes.rows[0]?.routine_name ?? null,
        hasScheduledWorkoutToday,
        scheduledDays,
        partnerWorkoutsToday,
        finishedSessionsToday,
      },
      completion: {
        completed: dayCompleted,
        mealCompleted,
        workoutCompleted,
      },
    };

    try {
      await setCachedJson(cacheKey, payload, TODAY_CACHE_TTL_SECONDS);
    } catch (cacheWriteErr) {
      console.warn(
        JSON.stringify(
          redactSensitive({
            type: "today_cache_write_error",
            error: cacheWriteErr,
          })
        )
      );
    }

    return applyRefreshedCookies(jsonNoStore(payload, 200), auth);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "today_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load today summary" }, 500),
      auth
    );
  }
}
