import type { NextRequest } from "next/server";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { redactSensitive } from "@/lib/security/logger";
import { sanitizeMediaUrl } from "@/lib/social/feed-helpers";
import { getLocalDateInfo, shiftLocalDate } from "@/lib/streak/engine";
import {
  normalizeAvatarRingColor,
  type AvatarRingColorId,
} from "@/lib/theme/appearance";

interface MemberUserRow {
  id: string;
  display_name: string;
  avatar_url: string | null;
  avatar_ring_color?: string | null;
  timezone: string | null;
  daily_water_goal_ml: number;
  current_streak: number;
  longest_streak: number;
  freeze_tokens: number;
}

interface CouplePartnerLeaderboardRow {
  couple_streak: number;
  partner_id: string | null;
  partner_display_name: string | null;
  partner_avatar_url: string | null;
  partner_avatar_ring_color?: string | null;
  partner_timezone: string | null;
  partner_daily_water_goal_ml: number | null;
  partner_current_streak: number | null;
  partner_longest_streak: number | null;
  partner_freeze_tokens: number | null;
}

interface MemberWindowStatsRow {
  weekly_workouts: number;
  today_workouts: number;
  weekly_meals: number;
  today_meals_logged: number;
  water_goal_days: number;
  today_water_ml: number;
  weekly_active_days: number;
  today_meal_target: number | null;
}

export interface LeaderboardMemberStats {
  userId: string;
  name: string;
  avatarUrl: string | null;
  avatarRingColor?: AvatarRingColorId;
  dailyWaterGoalMl: number;
  currentStreak: number;
  longestStreak: number;
  freezeTokens: number;
  weeklyWorkouts: number;
  weeklyMeals: number;
  waterGoalDays: number;
  weeklyActiveDays: number;
  todayMealsLogged: number;
  todayMealTarget: number;
  todayWorkouts: number;
  todayWaterMl: number;
  weeklyScore: number;
}

const DEFAULT_MEAL_TARGET = 4;
const APOLLO_BENCHMARK = 120;

function computeWeeklyScore(params: {
  weeklyWorkouts: number;
  weeklyMeals: number;
  waterGoalDays: number;
  currentStreak: number;
  todayWorkouts: number;
}): number {
  return (
    params.weeklyWorkouts * 35 +
    params.weeklyMeals * 5 +
    params.waterGoalDays * 15 +
    params.currentStreak * 10 +
    (params.todayWorkouts > 0 ? 15 : 0)
  );
}

async function fetchMemberLeaderboardStats(member: {
  userId: string;
  name: string;
  avatarUrl: string | null;
  avatarRingColor?: string | null;
  defaultRingColor?: AvatarRingColorId;
  timezone: string | null;
  dailyWaterGoalMl: number;
  currentStreak: number;
  longestStreak: number;
  freezeTokens: number;
}): Promise<{
  stats: LeaderboardMemberStats;
  weekStart: string;
  today: string;
}> {
  const dateInfo = getLocalDateInfo(member.timezone);
  const today = dateInfo.localDate;
  const weekStart = shiftLocalDate(today, -6);

  const statsRes = await query<MemberWindowStatsRow>(
    `
    WITH workout_days_7 AS (
      SELECT
        (finished_at AT TIME ZONE $2)::date AS active_date,
        COUNT(id)::int AS session_count
      FROM workout_sessions
      WHERE user_id = $1
        AND finished_at IS NOT NULL
        AND (finished_at AT TIME ZONE $2)::date >= $3::date
        AND (finished_at AT TIME ZONE $2)::date <= $4::date
      GROUP BY (finished_at AT TIME ZONE $2)::date
    ),
    meal_days_7 AS (
      SELECT
        logged_date AS active_date,
        COUNT(id)::int AS meal_count
      FROM meal_logs
      WHERE user_id = $1
        AND logged_date >= $3::date
        AND logged_date <= $4::date
      GROUP BY logged_date
    ),
    water_days_7 AS (
      SELECT
        logged_date,
        COALESCE(SUM(amount_ml), 0)::int AS total_ml
      FROM water_logs
      WHERE user_id = $1
        AND logged_date >= $3::date
        AND logged_date <= $4::date
      GROUP BY logged_date
    ),
    active_union AS (
      SELECT active_date FROM workout_days_7
      UNION
      SELECT active_date FROM meal_days_7
    ),
    active_diet AS (
      SELECT COUNT(ms.id)::int AS slot_count
      FROM diet_plans dp
      LEFT JOIN meal_slots ms ON ms.plan_id = dp.id
      WHERE dp.user_id = $1 AND dp.is_active = true
      GROUP BY dp.id, dp.created_at
      ORDER BY dp.created_at DESC
      LIMIT 1
    )
    SELECT
      COALESCE((SELECT SUM(session_count)::int FROM workout_days_7), 0) AS weekly_workouts,
      COALESCE((SELECT session_count FROM workout_days_7 WHERE active_date = $4::date), 0) AS today_workouts,
      COALESCE((SELECT SUM(meal_count)::int FROM meal_days_7), 0) AS weekly_meals,
      COALESCE((SELECT meal_count FROM meal_days_7 WHERE active_date = $4::date), 0) AS today_meals_logged,
      COALESCE((SELECT COUNT(logged_date)::int FROM water_days_7 WHERE total_ml >= $5), 0) AS water_goal_days,
      COALESCE((SELECT total_ml FROM water_days_7 WHERE logged_date = $4::date), 0) AS today_water_ml,
      COALESCE((SELECT COUNT(active_date)::int FROM active_union), 0) AS weekly_active_days,
      (SELECT slot_count FROM active_diet) AS today_meal_target
    `,
    [
      member.userId,
      dateInfo.timezone,
      weekStart,
      today,
      member.dailyWaterGoalMl,
    ]
  );

  const row = statsRes.rows[0];
  const weeklyWorkouts = Number(row?.weekly_workouts ?? 0);
  const todayWorkouts = Number(row?.today_workouts ?? 0);
  const weeklyMeals = Number(row?.weekly_meals ?? 0);
  const todayMealsLogged = Number(row?.today_meals_logged ?? 0);
  const waterGoalDays = Number(row?.water_goal_days ?? 0);
  const todayWaterMl = Number(row?.today_water_ml ?? 0);
  const weeklyActiveDays = Number(row?.weekly_active_days ?? 0);
  const rawMealTarget = row?.today_meal_target;
  const todayMealTarget =
    rawMealTarget !== null &&
    rawMealTarget !== undefined &&
    Number(rawMealTarget) > 0
      ? Number(rawMealTarget)
      : DEFAULT_MEAL_TARGET;

  const weeklyScore = computeWeeklyScore({
    weeklyWorkouts,
    weeklyMeals,
    waterGoalDays,
    currentStreak: member.currentStreak,
    todayWorkouts,
  });

  return {
    weekStart,
    today,
    stats: {
      userId: member.userId,
      name: member.name,
      avatarUrl: sanitizeMediaUrl(member.avatarUrl),
      ...(member.avatarRingColor !== undefined && member.avatarRingColor !== null
        ? {
            avatarRingColor: normalizeAvatarRingColor(
              member.avatarRingColor,
              member.defaultRingColor ?? "mint"
            ),
          }
        : {}),
      dailyWaterGoalMl: member.dailyWaterGoalMl,
      currentStreak: member.currentStreak,
      longestStreak: member.longestStreak,
      freezeTokens: member.freezeTokens,
      weeklyWorkouts,
      weeklyMeals,
      waterGoalDays,
      weeklyActiveDays,
      todayMealsLogged,
      todayMealTarget,
      todayWorkouts,
      todayWaterMl,
      weeklyScore,
    },
  };
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;

  try {
    const [meRes, coupleRes] = await Promise.all([
      query<MemberUserRow>(
        `
        SELECT
          u.id,
          u.display_name,
          u.avatar_url,
          u.avatar_ring_color,
          u.timezone,
          u.daily_water_goal_ml,
          COALESCE(us.current_streak, 0)::int AS current_streak,
          COALESCE(us.longest_streak, 0)::int AS longest_streak,
          COALESCE(us.freeze_tokens, 0)::int AS freeze_tokens
        FROM users u
        LEFT JOIN user_streaks us ON us.user_id = u.id
        WHERE u.id = $1
        LIMIT 1
        `,
        [auth.userId]
      ),
      auth.coupleId
        ? query<CouplePartnerLeaderboardRow>(
            `
            SELECT
              c.couple_streak,
              CASE WHEN c.partner_a_id = $1 THEN c.partner_b_id ELSE c.partner_a_id END AS partner_id,
              pu.display_name AS partner_display_name,
              pu.avatar_url AS partner_avatar_url,
              pu.avatar_ring_color AS partner_avatar_ring_color,
              pu.timezone AS partner_timezone,
              pu.daily_water_goal_ml AS partner_daily_water_goal_ml,
              COALESCE(pus.current_streak, 0)::int AS partner_current_streak,
              COALESCE(pus.longest_streak, 0)::int AS partner_longest_streak,
              COALESCE(pus.freeze_tokens, 0)::int AS partner_freeze_tokens
            FROM couples c
            LEFT JOIN users pu
              ON pu.id = CASE WHEN c.partner_a_id = $1 THEN c.partner_b_id ELSE c.partner_a_id END
            LEFT JOIN user_streaks pus
              ON pus.user_id = pu.id
            WHERE c.id = $2
              AND (c.partner_a_id = $1 OR c.partner_b_id = $1)
            LIMIT 1
            `,
            [auth.userId, auth.coupleId]
          )
        : Promise.resolve({ rows: [] as CouplePartnerLeaderboardRow[] }),
    ]);

    const meRow = meRes.rows[0];
    if (!meRow) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "User not found" }, 404),
        auth
      );
    }

    const coupleRow = coupleRes.rows[0];
    const hasPartner = Boolean(coupleRow?.partner_id && coupleRow?.partner_display_name);

    const [meResult, partnerResult] = await Promise.all([
      fetchMemberLeaderboardStats({
        userId: meRow.id,
        name: meRow.display_name,
        avatarUrl: meRow.avatar_url,
        avatarRingColor: meRow.avatar_ring_color,
        defaultRingColor: "mint",
        timezone: meRow.timezone,
        dailyWaterGoalMl: Number(meRow.daily_water_goal_ml) || 2000,
        currentStreak: Number(meRow.current_streak ?? 0),
        longestStreak: Number(meRow.longest_streak ?? 0),
        freezeTokens: Number(meRow.freeze_tokens ?? 0),
      }),
      hasPartner && coupleRow?.partner_id
        ? fetchMemberLeaderboardStats({
            userId: coupleRow.partner_id,
            name: coupleRow.partner_display_name ?? "Parceiro(a)",
            avatarUrl: coupleRow.partner_avatar_url,
            avatarRingColor: coupleRow.partner_avatar_ring_color,
            defaultRingColor: "violet",
            timezone: coupleRow.partner_timezone,
            dailyWaterGoalMl: Number(coupleRow.partner_daily_water_goal_ml) || 2000,
            currentStreak: Number(coupleRow.partner_current_streak ?? 0),
            longestStreak: Number(coupleRow.partner_longest_streak ?? 0),
            freezeTokens: Number(coupleRow.partner_freeze_tokens ?? 0),
          })
        : Promise.resolve(null),
    ]);

    const me = meResult.stats;
    const partner = partnerResult ? partnerResult.stats : null;
    const coupleStreak =
      auth.coupleId && coupleRow ? Number(coupleRow.couple_streak ?? 0) : 0;

    const ranking = (partner ? [me, partner] : [me]).sort((a, b) => {
      if (b.weeklyScore !== a.weeklyScore) {
        return b.weeklyScore - a.weeklyScore;
      }
      if (b.currentStreak !== a.currentStreak) {
        return b.currentStreak - a.currentStreak;
      }
      return b.weeklyWorkouts - a.weeklyWorkouts;
    });

    return applyRefreshedCookies(
      jsonNoStore(
        {
          coupleStreak,
          weekStart: meResult.weekStart,
          today: meResult.today,
          me,
          partner,
          ranking,
          apolloBenchmark: APOLLO_BENCHMARK,
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_leaderboard_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load leaderboard" }, 500),
      auth
    );
  }
}
