import type { NextRequest } from "next/server";
import { z } from "zod";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import { APP_ACCENT_IDS } from "@/lib/theme/appearance";
import {
  enforceRouteRateLimit,
  getUserLocalDateContext,
  normalizeGoalMetric,
  resolveDeleteTargetId,
  roundTo,
  toIsoTimestamp,
  toNullableNumber,
  uuidSchema,
  type DbGoalMetric,
} from "@/lib/tracking/helpers";

const GOAL_PERIODS = ["weekly", "monthly", "yearly", "custom"] as const;

const createGoalSchema = z
  .object({
    code: z.string().trim().max(64).optional().default(""),
    title: z.string().trim().min(1).max(120),
    subtitle: z.string().trim().max(240).optional().default(""),
    period: z.enum(GOAL_PERIODS).optional().default("weekly"),
    metric: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .transform((v, ctx) => {
        const normalized = normalizeGoalMetric(v);
        if (!normalized) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Unsupported goal metric",
          });
          return z.NEVER;
        }
        return normalized;
      })
      .optional()
      .default("workouts"),
    targetCount: z.number().int().min(1).max(100_000).optional().default(1),
    targetValue: z.number().min(0).max(100_000).nullable().optional(),
    unit: z.string().trim().max(32).nullable().optional(),
    manualProgress: z.number().int().min(0).max(100_000).optional().default(0),
    accent: z.enum(APP_ACCENT_IDS).optional().default("orange"),
    isShared: z.boolean().optional().default(false),
  })
  .strict();

const updateGoalSchema = z
  .object({
    id: uuidSchema,
    title: z.string().trim().min(1).max(120).optional(),
    subtitle: z.string().trim().max(240).optional(),
    period: z.enum(GOAL_PERIODS).optional(),
    metric: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .transform((v, ctx) => {
        const normalized = normalizeGoalMetric(v);
        if (!normalized) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Unsupported goal metric",
          });
          return z.NEVER;
        }
        return normalized;
      })
      .optional(),
    targetCount: z.number().int().min(1).max(100_000).optional(),
    targetValue: z.number().min(0).max(100_000).nullable().optional(),
    unit: z.string().trim().max(32).nullable().optional(),
    manualProgress: z.number().int().min(0).max(100_000).optional(),
    incrementBy: z.number().int().min(-1000).max(1000).optional(),
    accent: z.enum(APP_ACCENT_IDS).optional(),
    isShared: z.boolean().optional(),
    isCelebrated: z.boolean().optional(),
    completed: z.boolean().optional(),
  })
  .strict();

interface GoalRow {
  id: string;
  user_id: string;
  couple_id: string | null;
  code: string;
  title: string;
  subtitle: string;
  period: (typeof GOAL_PERIODS)[number];
  metric: DbGoalMetric;
  target_count: number;
  target_value: string | number | null;
  unit: string | null;
  manual_progress: number;
  accent: string;
  is_shared: boolean;
  is_celebrated: boolean;
  completed_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface GoalLiveCounters {
  currentStreak: number;
  weeklyWorkouts: number;
  monthlyWorkouts: number;
  yearlyWorkouts: number;
  weeklyCardio: number;
  monthlyCardio: number;
  weeklyJiujitsu: number;
  monthlyJiujitsu: number;
  weeklyCoupleWorkouts: number;
  monthlyCoupleWorkouts: number;
  latestWeightKg: number | null;
}

function resolveGoalCurrentProgress(
  row: GoalRow,
  counters: GoalLiveCounters | null
): number {
  if (!counters) {
    return row.manual_progress;
  }

  switch (row.metric) {
    case "check_ins":
      return counters.currentStreak;
    case "workouts":
      if (row.period === "weekly") return counters.weeklyWorkouts;
      if (row.period === "monthly") return counters.monthlyWorkouts;
      if (row.period === "yearly") return counters.yearlyWorkouts;
      return counters.weeklyWorkouts + row.manual_progress;
    case "cardio":
      return row.period === "monthly"
        ? counters.monthlyCardio
        : counters.weeklyCardio;
    case "jiujitsu":
      return row.period === "monthly"
        ? counters.monthlyJiujitsu
        : counters.weeklyJiujitsu;
    case "couple_workouts":
      return row.period === "monthly"
        ? counters.monthlyCoupleWorkouts
        : counters.weeklyCoupleWorkouts;
    case "weight_kg":
      return counters.latestWeightKg ?? 0;
    case "manual":
    default:
      return row.manual_progress;
  }
}

function serializeGoal(row: GoalRow, counters: GoalLiveCounters | null = null) {
  const targetValue = toNullableNumber(row.target_value);
  const currentValue = resolveGoalCurrentProgress(row, counters);
  const denominator =
    row.metric === "weight_kg" && targetValue && targetValue > 0
      ? targetValue
      : Math.max(1, row.target_count);

  const progressPct =
    row.metric === "weight_kg"
      ? targetValue && currentValue > 0
        ? Math.min(100, Math.max(0, Math.round((targetValue / currentValue) * 100)))
        : 0
      : Math.min(100, Math.max(0, Math.round((currentValue / denominator) * 100)));

  return {
    id: row.id,
    userId: row.user_id,
    coupleId: row.couple_id,
    code: row.code,
    title: row.title,
    subtitle: row.subtitle,
    period: row.period,
    metric: row.metric,
    targetCount: row.target_count,
    targetValue,
    unit: row.unit,
    manualProgress: row.manual_progress,
    currentValue: roundTo(currentValue, 1),
    progressPct,
    accent: row.accent,
    isShared: row.is_shared,
    isCelebrated: row.is_celebrated,
    completedAt: row.completed_at ? toIsoTimestamp(row.completed_at) : null,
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
    const userContext = await getUserLocalDateContext(auth.userId);
    if (!userContext) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "User not found" }, 404),
        auth
      );
    }

    const { dateInfo } = userContext;
    const monthStart = `${dateInfo.localDate.slice(0, 7)}-01`;
    const yearStart = `${dateInfo.localDate.slice(0, 4)}-01-01`;

    const [goalsRes, streakRes, workoutsRes, coupleWorkoutsRes, latestWeightRes] =
      await Promise.all([
        query<GoalRow>(
          `
          SELECT
            id,
            user_id,
            couple_id,
            code,
            title,
            subtitle,
            period,
            metric,
            target_count,
            target_value,
            unit,
            manual_progress,
            accent,
            is_shared,
            is_celebrated,
            completed_at,
            created_at,
            updated_at
          FROM user_goals
          WHERE user_id = $1
             OR ($2::uuid IS NOT NULL AND couple_id = $2::uuid AND is_shared = TRUE)
          ORDER BY (completed_at IS NOT NULL) ASC, created_at DESC
          `,
          [auth.userId, auth.coupleId]
        ),
        query<{ current_streak: number }>(
          `SELECT current_streak FROM user_streaks WHERE user_id = $1 LIMIT 1`,
          [auth.userId]
        ),
        query<{
          weekly_workouts: number;
          monthly_workouts: number;
          yearly_workouts: number;
          weekly_cardio: number;
          monthly_cardio: number;
          weekly_jiujitsu: number;
          monthly_jiujitsu: number;
        }>(
          `
          SELECT
            COUNT(*) FILTER (WHERE DATE(started_at AT TIME ZONE $2) >= $3::date)::int AS weekly_workouts,
            COUNT(*) FILTER (WHERE DATE(started_at AT TIME ZONE $2) >= $4::date)::int AS monthly_workouts,
            COUNT(*) FILTER (WHERE DATE(started_at AT TIME ZONE $2) >= $5::date)::int AS yearly_workouts,
            COUNT(*) FILTER (WHERE modality = 'cardio' AND DATE(started_at AT TIME ZONE $2) >= $3::date)::int AS weekly_cardio,
            COUNT(*) FILTER (WHERE modality = 'cardio' AND DATE(started_at AT TIME ZONE $2) >= $4::date)::int AS monthly_cardio,
            COUNT(*) FILTER (WHERE modality = 'jiujitsu' AND DATE(started_at AT TIME ZONE $2) >= $3::date)::int AS weekly_jiujitsu,
            COUNT(*) FILTER (WHERE modality = 'jiujitsu' AND DATE(started_at AT TIME ZONE $2) >= $4::date)::int AS monthly_jiujitsu
          FROM workout_sessions
          WHERE user_id = $1
            AND finished_at IS NOT NULL
            AND DATE(started_at AT TIME ZONE $2) >= $5::date
          `,
          [auth.userId, dateInfo.timezone, dateInfo.weekStartDate, monthStart, yearStart]
        ),
        auth.coupleId
          ? query<{ weekly_couple: number; monthly_couple: number }>(
              `
              SELECT
                COUNT(*) FILTER (WHERE workout_date >= $2::date)::int AS weekly_couple,
                COUNT(*) FILTER (WHERE workout_date >= $3::date)::int AS monthly_couple
              FROM couple_workouts
              WHERE couple_id = $1
                AND status = 'completed'
                AND workout_date >= $3::date
              `,
              [auth.coupleId, dateInfo.weekStartDate, monthStart]
            )
          : Promise.resolve({ rows: [{ weekly_couple: 0, monthly_couple: 0 }] }),
        query<{ weight_kg: string | number | null }>(
          `
          SELECT weight_kg
          FROM body_measurements
          WHERE user_id = $1 AND weight_kg IS NOT NULL
          ORDER BY measured_date DESC, created_at DESC
          LIMIT 1
          `,
          [auth.userId]
        ),
      ]);

    const workoutStats = workoutsRes.rows[0];
    const coupleStats = coupleWorkoutsRes.rows[0];
    const counters: GoalLiveCounters = {
      currentStreak: streakRes.rows[0]?.current_streak ?? 0,
      weeklyWorkouts: workoutStats?.weekly_workouts ?? 0,
      monthlyWorkouts: workoutStats?.monthly_workouts ?? 0,
      yearlyWorkouts: workoutStats?.yearly_workouts ?? 0,
      weeklyCardio: workoutStats?.weekly_cardio ?? 0,
      monthlyCardio: workoutStats?.monthly_cardio ?? 0,
      weeklyJiujitsu: workoutStats?.weekly_jiujitsu ?? 0,
      monthlyJiujitsu: workoutStats?.monthly_jiujitsu ?? 0,
      weeklyCoupleWorkouts: coupleStats?.weekly_couple ?? 0,
      monthlyCoupleWorkouts: coupleStats?.monthly_couple ?? 0,
      latestWeightKg: toNullableNumber(latestWeightRes.rows[0]?.weight_kg),
    };

    const goals = goalsRes.rows.map((row) => serializeGoal(row, counters));

    return applyRefreshedCookies(
      jsonNoStore(
        {
          goals,
          counters,
          summary: {
            total: goals.length,
            completed: goals.filter((g) => g.completedAt !== null).length,
            shared: goals.filter((g) => g.isShared).length,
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
          type: "goals_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load goals" }, 500),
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
    `rl:goals:write:${auth.userId}`,
    60,
    900,
    "goals_post_ratelimit_error",
    "Too many goal requests, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const parsed = await parseJsonBody(req, createGoalSchema, 16_384);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const d = parsed.data;
  if (d.isShared && !auth.coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required for shared goals" }, 400),
      auth
    );
  }

  try {
    const inserted = await query<GoalRow>(
      `
      INSERT INTO user_goals (
        user_id,
        couple_id,
        code,
        title,
        subtitle,
        period,
        metric,
        target_count,
        target_value,
        unit,
        manual_progress,
        accent,
        is_shared
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING
        id,
        user_id,
        couple_id,
        code,
        title,
        subtitle,
        period,
        metric,
        target_count,
        target_value,
        unit,
        manual_progress,
        accent,
        is_shared,
        is_celebrated,
        completed_at,
        created_at,
        updated_at
      `,
      [
        auth.userId,
        auth.coupleId,
        d.code,
        d.title,
        d.subtitle,
        d.period,
        d.metric,
        d.targetCount,
        d.targetValue ?? null,
        d.unit ?? null,
        d.manualProgress,
        d.accent,
        d.isShared,
      ]
    );

    const row = inserted.rows[0];
    if (!row) {
      throw new Error("Failed to insert goal");
    }

    return applyRefreshedCookies(
      jsonNoStore({ goal: serializeGoal(row) }, 201),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "goals_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to create goal" }, 500),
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
    `rl:goals:write:${auth.userId}`,
    60,
    900,
    "goals_patch_ratelimit_error",
    "Too many goal updates, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const parsed = await parseJsonBody(req, updateGoalSchema, 16_384);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const d = parsed.data;
  if (d.isShared && !auth.coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required for shared goals" }, 400),
      auth
    );
  }

  try {
    const existingRes = await query<GoalRow>(
      `
      SELECT
        id,
        user_id,
        couple_id,
        code,
        title,
        subtitle,
        period,
        metric,
        target_count,
        target_value,
        unit,
        manual_progress,
        accent,
        is_shared,
        is_celebrated,
        completed_at,
        created_at,
        updated_at
      FROM user_goals
      WHERE id = $1
      LIMIT 1
      `,
      [d.id]
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Goal not found" }, 404),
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

    const nextTargetCount = d.targetCount ?? existing.target_count;
    let nextManualProgress = d.manualProgress ?? existing.manual_progress;
    if (d.incrementBy !== undefined) {
      nextManualProgress = Math.max(0, Math.min(100_000, nextManualProgress + d.incrementBy));
    }

    let nextCompletedAt: string | Date | null = existing.completed_at;
    if (d.completed === true) {
      nextCompletedAt = existing.completed_at ?? new Date().toISOString();
    } else if (d.completed === false) {
      nextCompletedAt = null;
    } else if (
      (d.manualProgress !== undefined || d.incrementBy !== undefined) &&
      (d.metric ?? existing.metric) === "manual" &&
      nextManualProgress >= nextTargetCount &&
      !existing.completed_at
    ) {
      nextCompletedAt = new Date().toISOString();
    }

    const nextIsCelebrated = d.isCelebrated ?? existing.is_celebrated;
    if (nextIsCelebrated && !nextCompletedAt) {
      nextCompletedAt = new Date().toISOString();
    }

    const updatedRes = await query<GoalRow>(
      `
      UPDATE user_goals
      SET
        title = $2,
        subtitle = $3,
        period = $4,
        metric = $5,
        target_count = $6,
        target_value = $7,
        unit = $8,
        manual_progress = $9,
        accent = $10,
        is_shared = $11,
        is_celebrated = $12,
        completed_at = $13,
        updated_at = NOW()
      WHERE id = $1
      RETURNING
        id,
        user_id,
        couple_id,
        code,
        title,
        subtitle,
        period,
        metric,
        target_count,
        target_value,
        unit,
        manual_progress,
        accent,
        is_shared,
        is_celebrated,
        completed_at,
        created_at,
        updated_at
      `,
      [
        existing.id,
        d.title ?? existing.title,
        d.subtitle ?? existing.subtitle,
        d.period ?? existing.period,
        d.metric ?? existing.metric,
        nextTargetCount,
        d.targetValue !== undefined ? d.targetValue : toNullableNumber(existing.target_value),
        d.unit !== undefined ? d.unit : existing.unit,
        nextManualProgress,
        d.accent ?? existing.accent,
        d.isShared ?? existing.is_shared,
        nextIsCelebrated,
        nextCompletedAt instanceof Date ? nextCompletedAt.toISOString() : nextCompletedAt,
      ]
    );

    const row = updatedRes.rows[0];
    if (!row) {
      throw new Error("Failed to update goal");
    }

    return applyRefreshedCookies(
      jsonNoStore({ goal: serializeGoal(row) }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "goals_patch_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to update goal" }, 500),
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
    `rl:goals:write:${auth.userId}`,
    60,
    900,
    "goals_delete_ratelimit_error",
    "Too many goal delete attempts, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const resolvedTarget = await resolveDeleteTargetId(
    req,
    auth,
    "Valid goal id is required"
  );
  if (!resolvedTarget.ok) return resolvedTarget.response;
  const targetId = resolvedTarget.id;

  try {
    const existingRes = await query<{ id: string; user_id: string }>(
      `SELECT id, user_id FROM user_goals WHERE id = $1 LIMIT 1`,
      [targetId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Goal not found" }, 404),
        auth
      );
    }
    if (existing.user_id !== auth.userId) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden" }, 403),
        auth
      );
    }

    await query(`DELETE FROM user_goals WHERE id = $1 AND user_id = $2`, [
      targetId,
      auth.userId,
    ]);

    return applyRefreshedCookies(
      jsonNoStore({ deletedId: targetId }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "goals_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete goal" }, 500),
      auth
    );
  }
}
