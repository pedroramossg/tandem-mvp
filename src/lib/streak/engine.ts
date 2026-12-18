import type { QueryResultRow } from "pg";
import type { ApolloState } from "@/components/apollo/apollo-map";
import { delCacheKeys } from "@/lib/cache/redis";
import { withTransaction } from "@/lib/db/pool";
import { canAccessUpload, parseUploadId } from "@/lib/security/magic-bytes";
import { redactSensitive } from "@/lib/security/logger";

export const DEFAULT_TIMEZONE = "America/Sao_Paulo";
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface QueryableClient {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: R[] }>;
}

export interface LocalDateInfo {
  timezone: string;
  localDate: string;
  yesterdayDate: string;
  weekStartDate: string;
  weekEndDate: string;
  dayOfWeek: number; // 0 = Sun .. 6 = Sat
  localHour: number; // 0 .. 23
}

export interface DayCompletionInput {
  loggedSlots: number;
  totalActiveSlots: number;
  freeMealsToday?: number;
  freeMealsUsedThisWeek?: number;
  weeklyFreeMealsLimit?: number;
  hasScheduledWorkoutToday: boolean;
  finishedWorkoutsToday: number;
  /** Local weekday (`0 = Sun .. 5 = Fri .. 6 = Sat`); Friday grants workout grace. */
  dayOfWeek?: number;
}

export interface StreakState {
  currentStreak: number;
  longestStreak: number;
  freezeTokens: number;
  lastCompletedDate: string | null;
}

export interface RolloverInput {
  currentStreak: number;
  freezeTokens: number;
}

export interface RolloverState {
  currentStreak: number;
  freezeTokens: number;
  resetCouple: boolean;
}

export interface AtomicStreakCheckInResult {
  advanced: boolean;
  currentStreak: number;
  longestStreak: number;
  freezeTokens: number;
  lastCompletedDate: string | null;
  coupleStreak: number;
  coupleAdvanced: boolean;
  earnedFreezeToken: boolean;
  partnerId?: string | null;
  partnerLocalDate?: string | null;
}

export interface EvaluatedDayCompletion {
  completed: boolean;
  mealCompleted: boolean;
  workoutCompleted: boolean;
  loggedSlots: number;
  totalActiveSlots: number;
  requiredSlots: number;
  freeMealsToday: number;
  freeMealsUsedThisWeek: number;
  weeklyFreeMealsLimit: number;
  hasScheduledWorkoutToday: boolean;
  finishedWorkoutsToday: number;
}

export interface RolloverSummary {
  evaluatedUsers: number;
  freezesUsed: number;
  streaksReset: number;
}

export interface WorkoutSetVolumeInput {
  isWarmup?: boolean;
  weightKg: number;
  reps: number;
  completed?: boolean;
}

/**
 * Normalizes a SQL `DATE` (`string | Date | null`) into `YYYY-MM-DD`, or `null`.
 */
export function normalizeDateString(
  value: string | Date | null | undefined
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 10);
  }
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  if (ISO_DATE_RE.test(trimmed)) {
    return trimmed;
  }
  const prefix = trimmed.slice(0, 10);
  if (ISO_DATE_RE.test(prefix)) {
    return prefix;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

/**
 * Adds `deltaDays` calendar days to a `YYYY-MM-DD` date string without DST drift.
 */
export function shiftLocalDate(localDate: string, deltaDays: number): string {
  const [y, m, d] = localDate.split("-").map((part) => Number.parseInt(part, 10));
  const shifted = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return shifted.toISOString().slice(0, 10);
}

/**
 * Returns `0 = Sun .. 5 = Fri .. 6 = Sat` for a normalized `YYYY-MM-DD` local date.
 */
export function getIsoDateDayOfWeek(localDate: string): number {
  const [y, m, d] = localDate.split("-").map((part) => Number.parseInt(part, 10));
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Weekend days (`0 = Sun`, `6 = Sat`) grant accountability grace ("colher de chá")
 * so missing weekend check-ins or evening activity never penalizes users.
 */
export function isWeekendDayOfWeek(dayOfWeek: number): boolean {
  return dayOfWeek === 0 || dayOfWeek === 6;
}

export function isWeekendDate(localDate: string): boolean {
  return isWeekendDayOfWeek(getIsoDateDayOfWeek(localDate));
}

/**
 * Friday (`5`), Saturday (`6`), and Sunday (`0`) grant workout / streak grace:
 * weekly discipline is enforced Monday through Friday.
 */
export function isStreakGraceDayOfWeek(dayOfWeek: number): boolean {
  return dayOfWeek === 5 || dayOfWeek === 6 || dayOfWeek === 0;
}

export function isStreakGraceDate(localDate: string): boolean {
  return isStreakGraceDayOfWeek(getIsoDateDayOfWeek(localDate));
}

/**
 * Friday (`dayOfWeek === 5`) receives weekly streak grace.
 */
export function isFridayDate(localDate: string): boolean {
  return getIsoDateDayOfWeek(localDate) === 5;
}

/**
 * Returns `true` only when at least one uncovered weekday missed day exists strictly
 * between `lastDate` and `localDate` (all Fri/Sat/Sun grace gaps stay connected).
 */
export function isStreakBrokenAcrossDates(
  lastDate: string | null,
  localDate: string
): boolean {
  if (lastDate === null) return false;
  const yesterday = shiftLocalDate(localDate, -1);
  if (lastDate >= yesterday) return false;

  let cursor = yesterday;
  for (let i = 0; i < 7 && cursor > lastDate; i += 1) {
    if (!isStreakGraceDate(cursor)) {
      return true;
    }
    cursor = shiftLocalDate(cursor, -1);
  }
  return cursor > lastDate;
}

/**
 * Resolves a safe IANA timezone string, falling back to `America/Sao_Paulo`.
 */
export function resolveSafeTimeZone(timezone?: string | null): string {
  const candidate = timezone?.trim() || DEFAULT_TIMEZONE;
  try {
    Intl.DateTimeFormat("en-CA", { timeZone: candidate });
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/**
 * Computes the user's local calendar date (`YYYY-MM-DD`), weekday (`0=Sun..6=Sat`),
 * local hour, yesterday, and Monday–Sunday week bounds in their configured timezone.
 */
export function getLocalDateInfo(
  timezone?: string | null,
  referenceDate: Date = new Date()
): LocalDateInfo {
  const safeTz = resolveSafeTimeZone(timezone);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(referenceDate);
  const byType = new Map<string, string>();
  for (const part of parts) {
    byType.set(part.type, part.value);
  }

  const year = byType.get("year") ?? "1970";
  const month = byType.get("month") ?? "01";
  const day = byType.get("day") ?? "01";
  const rawHour = Number.parseInt(byType.get("hour") ?? "0", 10);
  const localHour = Number.isFinite(rawHour) ? rawHour % 24 : 0;

  const localDate = `${year}-${month}-${day}`;
  const dayOfWeek = new Date(
    Date.UTC(Number(year), Number(month) - 1, Number(day))
  ).getUTCDay();
  const yesterdayDate = shiftLocalDate(localDate, -1);

  // Monday-to-Sunday calendar week bounds for weekly free-meal allowance
  const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const weekStartDate = shiftLocalDate(localDate, -daysSinceMonday);
  const weekEndDate = shiftLocalDate(weekStartDate, 6);

  return {
    timezone: safeTz,
    localDate,
    yesterdayDate,
    weekStartDate,
    weekEndDate,
    dayOfWeek,
    localHour,
  };
}

/**
 * Pure daily completion rule (Spec Section 5):
 * - Meal adherence >= 80% (`Math.ceil(activeSlots * 0.8)`) of active meal slots
 *   (counting today's `is_free_meal` logs up to `weeklyFreeMealsLimit`).
 * - Scheduled workout days also require >= 1 finished workout session on `localDate`.
 *   Rest days require diet adherence only.
 */
export function computeDayCompletion(input: DayCompletionInput): boolean {
  const totalActiveSlots = Math.max(0, Math.floor(input.totalActiveSlots));
  if (totalActiveSlots <= 0) {
    return false;
  }

  // Exact integer arithmetic avoids IEEE-754 drift (e.g. 5 * 0.8 === 4).
  const requiredSlots = Math.ceil((totalActiveSlots * 4) / 5);

  let effectiveLoggedSlots = Math.max(0, Math.floor(input.loggedSlots));
  if (input.freeMealsToday !== undefined) {
    const freeToday = Math.max(0, Math.floor(input.freeMealsToday));
    if (freeToday > 0) {
      const limit = Math.max(0, Math.floor(input.weeklyFreeMealsLimit ?? 1));
      const usedThisWeek = Math.max(
        freeToday,
        Math.floor(input.freeMealsUsedThisWeek ?? freeToday)
      );
      const usedPrior = Math.max(0, usedThisWeek - freeToday);
      const qualifyingFreeToday = Math.max(
        0,
        Math.min(freeToday, limit - usedPrior)
      );
      effectiveLoggedSlots = Math.min(
        totalActiveSlots,
        effectiveLoggedSlots + qualifyingFreeToday
      );
    }
  } else if (input.freeMealsUsedThisWeek !== undefined) {
    const freeUsed = Math.max(0, Math.floor(input.freeMealsUsedThisWeek));
    const limit = Math.max(0, Math.floor(input.weeklyFreeMealsLimit ?? 1));
    if (freeUsed > 0 && freeUsed <= limit) {
      effectiveLoggedSlots = Math.min(
        totalActiveSlots,
        effectiveLoggedSlots + freeUsed
      );
    }
  }

  if (effectiveLoggedSlots < requiredSlots) {
    return false;
  }

  const isGraceDay =
    input.dayOfWeek !== undefined && isStreakGraceDayOfWeek(input.dayOfWeek);
  if (
    input.hasScheduledWorkoutToday &&
    !isGraceDay &&
    input.finishedWorkoutsToday < 1
  ) {
    return false;
  }

  return true;
}

/**
 * Pure idempotent streak state transition for `localDate`, suitable for serialized
 * `SELECT ... FOR UPDATE` transactions or concurrency unit tests.
 */
export function applyConcurrentSafeCheckIn(
  state: StreakState,
  localDate: string
): StreakState {
  const lastCompleted = normalizeDateString(state.lastCompletedDate);
  if (lastCompleted !== null && lastCompleted >= localDate) {
    return {
      currentStreak: state.currentStreak,
      longestStreak: state.longestStreak,
      freezeTokens: state.freezeTokens,
      lastCompletedDate: lastCompleted,
    };
  }

  const isConsecutive =
    state.currentStreak > 0 &&
    lastCompleted !== null &&
    !isStreakBrokenAcrossDates(lastCompleted, localDate);
  const nextStreak = isConsecutive ? state.currentStreak + 1 : 1;
  const longestStreak = Math.max(state.longestStreak, nextStreak);
  const earnedFreeze = nextStreak > 0 && nextStreak % 7 === 0 ? 1 : 0;
  const freezeTokens = Math.min(2, Math.max(0, state.freezeTokens) + earnedFreeze);

  return {
    currentStreak: nextStreak,
    longestStreak,
    freezeTokens,
    lastCompletedDate: localDate,
  };
}

/**
 * Pure midnight rollover state transition (Spec Section 5 + Fri/Sat/Sun grace):
 * preserves streak without spending freeze tokens when `yesterdayDate` is Friday,
 * Saturday, or Sunday; consumes 1 freeze token if missed a weekday with `freezeTokens > 0`;
 * otherwise resets `currentStreak = 0` and flags `resetCouple = true`.
 */
export function computeMidnightRolloverState(
  streakRow: RolloverInput,
  missedYesterday = true,
  yesterdayDate?: string
): RolloverState {
  if (!missedYesterday || streakRow.currentStreak <= 0) {
    return {
      currentStreak: Math.max(0, streakRow.currentStreak),
      freezeTokens: Math.max(0, streakRow.freezeTokens),
      resetCouple: false,
    };
  }

  if (yesterdayDate && isStreakGraceDate(yesterdayDate)) {
    return {
      currentStreak: streakRow.currentStreak,
      freezeTokens: Math.max(0, streakRow.freezeTokens),
      resetCouple: false,
    };
  }

  if (streakRow.freezeTokens > 0) {
    return {
      currentStreak: streakRow.currentStreak,
      freezeTokens: streakRow.freezeTokens - 1,
      resetCouple: false,
    };
  }

  return {
    currentStreak: 0,
    freezeTokens: 0,
    resetCouple: true,
  };
}

/**
 * Computes Apollo's home-screen emotional state (`fire` | `idle` | `sad` | `frozen`).
 * On Saturday and Sunday, avoids guilty `sad` states in the evening (keeps `idle`).
 */
export function computeApolloState(input: {
  currentStreak: number;
  longestStreak: number;
  completedToday: boolean;
  localHour: number;
  dayOfWeek?: number;
}): ApolloState {
  if (input.completedToday) {
    return "fire";
  }
  if (input.longestStreak > 0 && input.currentStreak === 0) {
    return "frozen";
  }
  const isWeekend =
    input.dayOfWeek !== undefined && isWeekendDayOfWeek(input.dayOfWeek);
  if (input.localHour >= 19 && !isWeekend) {
    return "sad";
  }
  if (input.currentStreak > 0) {
    return "fire";
  }
  return "idle";
}

/**
 * Server-side workout volume calculator: sums `weightKg * reps` across completed
 * non-warmup working sets (never trusting any client-supplied total).
 */
export function computeWorkoutVolumeKg(sets: WorkoutSetVolumeInput[]): number {
  let total = 0;
  for (const s of sets) {
    if (s.completed === false || s.isWarmup === true) {
      continue;
    }
    const weight = Number.isFinite(s.weightKg) && s.weightKg > 0 ? s.weightKg : 0;
    const reps = Number.isFinite(s.reps) && s.reps > 0 ? s.reps : 0;
    total += weight * reps;
  }
  return Math.round(total * 100) / 100;
}

/**
 * Validates that an optional `photoUrl` points exclusively to the authenticated
 * couple's own `/api/uploads/<coupleUuid>_<fileUuid>.webp` proxy resource.
 */
export function validateCouplePhotoUrl(
  photoUrl: string | null | undefined,
  coupleId: string
): { ok: true; value: string | null } | { ok: false; status: 400 | 403; error: string } {
  if (photoUrl === null || photoUrl === undefined || photoUrl === "") {
    return { ok: true, value: null };
  }
  const prefix = "/api/uploads/";
  if (!photoUrl.startsWith(prefix)) {
    return { ok: false, status: 400, error: "Invalid photo upload reference" };
  }
  const rawId = photoUrl.slice(prefix.length);
  const parsed = parseUploadId(rawId);
  if (!parsed) {
    return { ok: false, status: 400, error: "Invalid photo upload identifier" };
  }
  if (!canAccessUpload(coupleId, parsed.coupleId)) {
    return { ok: false, status: 403, error: "Forbidden photo upload reference" };
  }
  return { ok: true, value: `${prefix}${parsed.id}` };
}

/**
 * Evaluates today's diet & scheduled-workout completion inside a DB client/transaction.
 */
export async function evaluateUserDayCompletion(
  client: QueryableClient,
  userId: string,
  dateInfo: LocalDateInfo
): Promise<EvaluatedDayCompletion> {
  const [dietRes, mealLogStatsRes, weeklyFreeRes, workoutDayRes, finishedWorkoutRes] =
    await Promise.all([
      client.query<{
        weekly_free_meals_limit: number;
        total_active_slots: number;
      }>(
        `
        SELECT
          dp.weekly_free_meals_limit,
          COUNT(ms.id)::int AS total_active_slots
        FROM diet_plans dp
        LEFT JOIN meal_slots ms ON ms.plan_id = dp.id
        WHERE dp.user_id = $1 AND dp.is_active = true
        GROUP BY dp.id, dp.weekly_free_meals_limit, dp.created_at
        ORDER BY dp.created_at DESC
        LIMIT 1
        `,
        [userId]
      ),
      client.query<{
        logged_slots: number;
        free_meals_today: number;
      }>(
        `
        SELECT
          COUNT(DISTINCT ml.slot_id) FILTER (
            WHERE ml.is_free_meal = false
              AND dp.id IS NOT NULL
          )::int AS logged_slots,
          COUNT(*) FILTER (WHERE ml.is_free_meal = true)::int AS free_meals_today
        FROM meal_logs ml
        LEFT JOIN meal_slots ms ON ms.id = ml.slot_id
        LEFT JOIN diet_plans dp
          ON dp.id = ms.plan_id
         AND dp.user_id = $1
         AND dp.is_active = true
        WHERE ml.user_id = $1 AND ml.logged_date = $2::date
        `,
        [userId, dateInfo.localDate]
      ),
      client.query<{ free_meals_week: number }>(
        `
        SELECT COUNT(*)::int AS free_meals_week
        FROM meal_logs
        WHERE user_id = $1
          AND is_free_meal = true
          AND logged_date >= $2::date
          AND logged_date <= $3::date
        `,
        [userId, dateInfo.weekStartDate, dateInfo.weekEndDate]
      ),
      client.query<{ scheduled_count: number }>(
        `
        SELECT COUNT(wd.id)::int AS scheduled_count
        FROM workout_routines wr
        INNER JOIN workout_days wd ON wd.routine_id = wr.id
        WHERE wr.user_id = $1
          AND wr.is_active = true
          AND wd.day_of_week = $2
        `,
        [userId, dateInfo.dayOfWeek]
      ),
      client.query<{ finished_count: number }>(
        `
        SELECT COUNT(*)::int AS finished_count
        FROM workout_sessions
        WHERE user_id = $1
          AND finished_at IS NOT NULL
          AND (finished_at AT TIME ZONE $2)::date = $3::date
        `,
        [userId, dateInfo.timezone, dateInfo.localDate]
      ),
    ]);

  const totalActiveSlots = dietRes.rows[0]?.total_active_slots ?? 0;
  const weeklyFreeMealsLimit = dietRes.rows[0]?.weekly_free_meals_limit ?? 1;
  const loggedSlots = mealLogStatsRes.rows[0]?.logged_slots ?? 0;
  const freeMealsToday = mealLogStatsRes.rows[0]?.free_meals_today ?? 0;
  const freeMealsUsedThisWeek = weeklyFreeRes.rows[0]?.free_meals_week ?? 0;
  const hasScheduledWorkoutToday =
    (workoutDayRes.rows[0]?.scheduled_count ?? 0) > 0;
  const finishedWorkoutsToday = finishedWorkoutRes.rows[0]?.finished_count ?? 0;

  const requiredSlots =
    totalActiveSlots > 0 ? Math.ceil((totalActiveSlots * 4) / 5) : 0;

  const mealCompleted = computeDayCompletion({
    loggedSlots,
    totalActiveSlots,
    freeMealsToday,
    freeMealsUsedThisWeek,
    weeklyFreeMealsLimit,
    hasScheduledWorkoutToday: false,
    finishedWorkoutsToday,
  });

  const isGraceDay = isStreakGraceDayOfWeek(dateInfo.dayOfWeek);
  const workoutCompleted =
    isGraceDay || !hasScheduledWorkoutToday || finishedWorkoutsToday >= 1;

  const completed = computeDayCompletion({
    loggedSlots,
    totalActiveSlots,
    freeMealsToday,
    freeMealsUsedThisWeek,
    weeklyFreeMealsLimit,
    hasScheduledWorkoutToday,
    finishedWorkoutsToday,
    dayOfWeek: dateInfo.dayOfWeek,
  });

  return {
    completed,
    mealCompleted,
    workoutCompleted,
    loggedSlots,
    totalActiveSlots,
    requiredSlots,
    freeMealsToday,
    freeMealsUsedThisWeek,
    weeklyFreeMealsLimit,
    hasScheduledWorkoutToday,
    finishedWorkoutsToday,
  };
}

/**
 * Alias matching adherence evaluation terminology.
 */
export const evaluateUserDayAdherence = evaluateUserDayCompletion;

interface LockedCoupleRow {
  id: string;
  partner_a_id: string;
  partner_b_id: string | null;
  couple_streak: number;
  last_both_completed_date: string | Date | null;
}

interface LockedStreakRow {
  user_id: string;
  current_streak: number;
  longest_streak: number;
  freeze_tokens: number;
  last_completed_date: string | Date | null;
}

/**
 * Atomically checks in `localDate` for `userId` inside an active DB transaction.
 * Deadlock prevention: ALWAYS locks `couples` (`FOR UPDATE`) BEFORE `user_streaks`
 * (`FOR UPDATE`) so simultaneous Partner A / Partner B check-ins never lock in opposite order.
 */
export async function applyAtomicStreakCheckIn(
  client: QueryableClient,
  params: {
    userId: string;
    coupleId: string | null;
    localDate: string;
    referenceDate?: Date;
  }
): Promise<AtomicStreakCheckInResult> {
  let coupleRow: LockedCoupleRow | null = null;
  if (params.coupleId) {
    const coupleRes = await client.query<LockedCoupleRow>(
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
      [params.coupleId]
    );
    coupleRow = coupleRes.rows[0] ?? null;
  }

  await client.query(
    `INSERT INTO user_streaks (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
    [params.userId]
  );

  const streakRes = await client.query<LockedStreakRow>(
    `
    SELECT
      user_id,
      current_streak,
      longest_streak,
      freeze_tokens,
      last_completed_date::text AS last_completed_date
    FROM user_streaks
    WHERE user_id = $1
    FOR UPDATE
    `,
    [params.userId]
  );

  const existing = streakRes.rows[0] ?? {
    user_id: params.userId,
    current_streak: 0,
    longest_streak: 0,
    freeze_tokens: 0,
    last_completed_date: null,
  };

  const currentLastCompleted = normalizeDateString(existing.last_completed_date);
  const currentState: StreakState = {
    currentStreak: existing.current_streak,
    longestStreak: existing.longest_streak,
    freezeTokens: existing.freeze_tokens,
    lastCompletedDate: currentLastCompleted,
  };

  const nextState = applyConcurrentSafeCheckIn(currentState, params.localDate);
  const advanced =
    currentLastCompleted === null || currentLastCompleted < params.localDate;
  const earnedFreezeToken =
    advanced && nextState.freezeTokens > currentState.freezeTokens;

  if (advanced) {
    await client.query(
      `
      UPDATE user_streaks
      SET
        current_streak = $2,
        longest_streak = $3,
        freeze_tokens = $4,
        last_completed_date = $5::date,
        updated_at = NOW()
      WHERE user_id = $1
      `,
      [
        params.userId,
        nextState.currentStreak,
        nextState.longestStreak,
        nextState.freezeTokens,
        nextState.lastCompletedDate,
      ]
    );
  }

  let coupleStreak = coupleRow?.couple_streak ?? 0;
  let coupleAdvanced = false;
  let partnerId: string | null = null;
  let partnerLocalDate: string | null = null;

  if (coupleRow) {
    partnerId =
      coupleRow.partner_a_id === params.userId
        ? coupleRow.partner_b_id
        : coupleRow.partner_a_id;
    const lastBoth = normalizeDateString(coupleRow.last_both_completed_date);
    const callerBroken =
      existing.current_streak > 0 &&
      isStreakBrokenAcrossDates(currentLastCompleted, params.localDate);

    if (partnerId) {
      const partnerRes = await client.query<{
        last_completed_date: string | Date | null;
        current_streak?: number;
        partner_timezone: string | null;
      }>(
        `
        SELECT
          us.last_completed_date::text AS last_completed_date,
          us.current_streak AS current_streak,
          u.timezone AS partner_timezone
        FROM users u
        LEFT JOIN user_streaks us ON us.user_id = u.id
        WHERE u.id = $1
        LIMIT 1
        `,
        [partnerId]
      );
      const partnerRow = partnerRes.rows[0];
      const partnerLast = normalizeDateString(partnerRow?.last_completed_date);
      const partnerCurrentStreak = partnerRow?.current_streak ?? 0;

      const partnerInfo = getLocalDateInfo(
        partnerRow?.partner_timezone,
        params.referenceDate
      );
      // If caller passed a synthetic localDate far from wall-clock today without referenceDate,
      // align partner clock to params.localDate so cross-timezone math stays deterministic.
      const diffMs = Math.abs(
        Date.parse(`${params.localDate}T00:00:00Z`) -
          Date.parse(`${partnerInfo.localDate}T00:00:00Z`)
      );
      const usePartnerClock =
        params.referenceDate !== undefined || diffMs <= 36 * 60 * 60 * 1000;
      partnerLocalDate = usePartnerClock
        ? partnerInfo.localDate
        : params.localDate;

      const partnerBroken =
        partnerCurrentStreak > 0 &&
        isStreakBrokenAcrossDates(partnerLast, partnerLocalDate);
      const bothUncoveredYesterday =
        lastBoth !== null &&
        isStreakBrokenAcrossDates(lastBoth, params.localDate) &&
        (currentLastCompleted === null ||
          isStreakBrokenAcrossDates(currentLastCompleted, params.localDate) ||
          partnerLast === null ||
          isStreakBrokenAcrossDates(partnerLast, partnerLocalDate));

      const coupleShouldReset =
        coupleRow.couple_streak > 0 &&
        (callerBroken || partnerBroken || bothUncoveredYesterday);

      const willAdvanceCouple =
        nextState.lastCompletedDate === params.localDate &&
        (lastBoth === null || lastBoth < params.localDate) &&
        partnerLast === params.localDate;

      if (coupleShouldReset && !willAdvanceCouple) {
        await client.query(
          `UPDATE couples SET couple_streak = 0 WHERE id = $1`,
          [coupleRow.id]
        );
        coupleStreak = 0;
      } else if (coupleShouldReset && willAdvanceCouple) {
        const resetAndAdvance = await client.query<{ couple_streak: number }>(
          `
          UPDATE couples
          SET
            couple_streak = 1,
            last_both_completed_date = $2::date
          WHERE id = $1
          RETURNING couple_streak
          `,
          [coupleRow.id, params.localDate]
        );
        coupleStreak = resetAndAdvance.rows[0]?.couple_streak ?? 1;
        coupleAdvanced = true;
      } else if (willAdvanceCouple) {
        const updatedCouple = await client.query<{ couple_streak: number }>(
          `
          UPDATE couples
          SET
            couple_streak = couple_streak + 1,
            last_both_completed_date = $2::date
          WHERE id = $1
          RETURNING couple_streak
          `,
          [coupleRow.id, params.localDate]
        );
        coupleStreak = updatedCouple.rows[0]?.couple_streak ?? coupleStreak + 1;
        coupleAdvanced = true;
      }
    } else if (callerBroken && coupleRow.couple_streak > 0) {
      await client.query(
        `UPDATE couples SET couple_streak = 0 WHERE id = $1`,
        [coupleRow.id]
      );
      coupleStreak = 0;
    }
  }

  return {
    advanced,
    currentStreak: nextState.currentStreak,
    longestStreak: nextState.longestStreak,
    freezeTokens: nextState.freezeTokens,
    lastCompletedDate: nextState.lastCompletedDate,
    coupleStreak,
    coupleAdvanced,
    earnedFreezeToken,
    partnerId,
    partnerLocalDate,
  };
}

/**
 * Evaluates yesterday in every user's local timezone and either consumes 1 freeze token
 * (setting `last_completed_date = yesterdayDate` so repeated cron runs on the same day
 * are 100% idempotent without extra columns) or resets `current_streak` and `couple_streak`.
 */
export async function processMidnightRollover(
  referenceDate: Date = new Date()
): Promise<RolloverSummary> {
  const { query } = await import("@/lib/db/pool");
  const usersRes = await query<{
    id: string;
    timezone: string | null;
    couple_id: string | null;
  }>(
    `
    SELECT
      u.id,
      u.timezone,
      c.id AS couple_id
    FROM users u
    LEFT JOIN couples c
      ON c.partner_a_id = u.id OR c.partner_b_id = u.id
    ORDER BY c.id NULLS LAST, u.id ASC
    `
  );

  let freezesUsed = 0;
  let streaksReset = 0;

  for (const user of usersRes.rows) {
    const dateInfo = getLocalDateInfo(user.timezone, referenceDate);

    const outcome = await withTransaction<{
      freezeUsed: boolean;
      streakReset: boolean;
    }>(async (tx) => {
      // Same lock ordering as check-in: couples BEFORE user_streaks.
      if (user.couple_id) {
        await tx.query<{ id: string }>(
          `SELECT id FROM couples WHERE id = $1 FOR UPDATE`,
          [user.couple_id]
        );
      }

      await tx.query(
        `INSERT INTO user_streaks (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
        [user.id]
      );

      const streakRes = await tx.query<LockedStreakRow>(
        `
        SELECT
          user_id,
          current_streak,
          longest_streak,
          freeze_tokens,
          last_completed_date::text AS last_completed_date
        FROM user_streaks
        WHERE user_id = $1
        FOR UPDATE
        `,
        [user.id]
      );

      const row = streakRes.rows[0];
      if (!row || row.current_streak <= 0) {
        return { freezeUsed: false, streakReset: false };
      }

      const lastCompleted = normalizeDateString(row.last_completed_date);
      const missedYesterday =
        lastCompleted === null || lastCompleted < dateInfo.yesterdayDate;

      if (!missedYesterday) {
        return { freezeUsed: false, streakReset: false };
      }

      const next = computeMidnightRolloverState(
        {
          currentStreak: row.current_streak,
          freezeTokens: row.freeze_tokens,
        },
        true,
        dateInfo.yesterdayDate
      );

      if (!next.resetCouple) {
        const freezeConsumed = next.freezeTokens < row.freeze_tokens;
        // Mark yesterday covered (freeze token or Friday grace) so repeated runs on the same day are idempotent.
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
          [user.id, next.currentStreak, next.freezeTokens, dateInfo.yesterdayDate]
        );
        return { freezeUsed: freezeConsumed, streakReset: false };
      }

      await tx.query(
        `
        UPDATE user_streaks
        SET
          current_streak = 0,
          freeze_tokens = 0,
          updated_at = NOW()
        WHERE user_id = $1
        `,
        [user.id]
      );

      if (user.couple_id) {
        await tx.query(
          `
          UPDATE couples
          SET couple_streak = 0
          WHERE id = $1
            AND (
              last_both_completed_date IS NULL
              OR last_both_completed_date < $2::date
            )
          `,
          [user.couple_id, dateInfo.yesterdayDate]
        );
      }

      return { freezeUsed: false, streakReset: true };
    });

    if (outcome.freezeUsed) freezesUsed += 1;
    if (outcome.streakReset) streaksReset += 1;

    if (outcome.freezeUsed || outcome.streakReset) {
      await safeInvalidateTodayCache(
        user.id,
        dateInfo.localDate,
        dateInfo.yesterdayDate
      );
    }
  }

  return {
    evaluatedUsers: usersRes.rows.length,
    freezesUsed,
    streaksReset,
  };
}

/**
 * Invalidates Redis `today:<userId>:<localDate>` cache keys without failing mutations on Redis hiccups.
 */
export async function safeInvalidateTodayCache(
  userId: string,
  ...dates: string[]
): Promise<void> {
  const uniqueKeys = Array.from(
    new Set(dates.filter(Boolean).map((d) => `today:${userId}:${d}`))
  );
  if (uniqueKeys.length === 0) return;

  try {
    await delCacheKeys(...uniqueKeys);
  } catch (err) {
    console.warn(
      JSON.stringify(
        redactSensitive({
          type: "today_cache_invalidation_error",
          userId,
          error: err,
        })
      )
    );
  }
}
