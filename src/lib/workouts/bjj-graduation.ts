import {
  getIsoDateDayOfWeek,
  getLocalDateInfo,
  normalizeDateString,
  shiftLocalDate,
  type QueryableClient,
} from "@/lib/streak/engine";
import {
  BJJ_BELT_DEFAULTS,
  BJJ_BELT_LABELS,
  BJJ_BELT_ORDER,
  type BjjBelt,
  type BjjGraduationHistoryItem,
  type BjjGraduationPayload,
  type BjjGraduationProfile,
  type BjjGraduationProgress,
  type BjjWorkoutProgressSnapshot,
} from "./bjj-graduation-types";

export * from "./bjj-graduation-types";

export function normalizeBjjBelt(raw: unknown): BjjBelt {
  if (typeof raw === "string") {
    const clean = raw.trim().toLowerCase() as BjjBelt;
    if (BJJ_BELT_ORDER.includes(clean)) {
      return clean;
    }
  }
  return "blue";
}

export function normalizeReminderDays(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [1, 3, 5];
  const valid = Array.from(
    new Set(
      raw
        .map((item) => Number(item))
        .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
    )
  ).sort((a, b) => a - b);
  return valid;
}

export function calendarDayDiff(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = fromIso.split("-").map((p) => Number.parseInt(p, 10));
  const [ty, tm, td] = toIso.split("-").map((p) => Number.parseInt(p, 10));
  if (![fy, fm, fd, ty, tm, td].every((n) => Number.isFinite(n))) {
    return 0;
  }
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.max(0, Math.round((toUtc - fromUtc) / 86_400_000));
}

function getWeekStartMonday(isoDate: string): string {
  const dow = getIsoDateDayOfWeek(isoDate); // 0 = Sun .. 6 = Sat
  const daysSinceMonday = dow === 0 ? 6 : dow - 1;
  return shiftLocalDate(isoDate, -daysSinceMonday);
}

export function formatDegreeLabel(stripes: number): string {
  const safe = Math.min(4, Math.max(0, Math.floor(stripes)));
  return safe === 0 ? "Lisa (0º grau)" : `${safe}º grau`;
}

export function computeNextMilestone(
  belt: BjjBelt,
  stripes: number
): { nextBelt: BjjBelt | null; nextStripes: number; nextMilestoneLabel: string } {
  const safeStripes = Math.min(4, Math.max(0, Math.floor(stripes)));
  if (safeStripes < 4) {
    const nextStripes = safeStripes + 1;
    return {
      nextBelt: null,
      nextStripes,
      nextMilestoneLabel: `${nextStripes}º grau`,
    };
  }
  const idx = BJJ_BELT_ORDER.indexOf(belt);
  if (idx >= 0 && idx + 1 < BJJ_BELT_ORDER.length) {
    const nextBelt = BJJ_BELT_ORDER[idx + 1];
    return {
      nextBelt,
      nextStripes: 0,
      nextMilestoneLabel: BJJ_BELT_LABELS[nextBelt],
    };
  }
  return {
    nextBelt: null,
    nextStripes: 4,
    nextMilestoneLabel: "Grau avançado",
  };
}

/**
 * Pure BJJ graduation progression calculator.
 * Automatically tracks total classes, degree classes, days since last promotion,
 * valid training weeks (>= `minClassesPerValidWeek`), and current week progress.
 */
export function computeBjjGraduationProgress(
  profile: BjjGraduationProfile,
  loggedSessionDates: string[],
  todayLocalDate: string
): BjjGraduationProgress {
  const normalizedDates = loggedSessionDates
    .map((d) => normalizeDateString(d))
    .filter((d): d is string => d !== null)
    .sort();

  const promotionDate =
    normalizeDateString(profile.lastPromotionDate) ?? todayLocalDate;
  const loggedSincePromotion = normalizedDates.filter((d) => d >= promotionDate);

  const loggedTotalClasses = normalizedDates.length;
  const loggedClassesInDegree = loggedSincePromotion.length;

  const totalClasses =
    Math.max(0, Math.floor(profile.baselineTotalClasses)) + loggedTotalClasses;
  const classesInCurrentDegree =
    Math.max(0, Math.floor(profile.baselineClassesInDegree)) +
    loggedClassesInDegree;

  const minDaysInDegree = Math.max(1, Math.floor(profile.minDaysInDegree));
  const targetClassesInDegree = Math.max(
    1,
    Math.floor(profile.targetClassesInDegree)
  );
  const minClassesPerValidWeek = Math.max(
    1,
    Math.floor(profile.minClassesPerValidWeek)
  );

  const daysInCurrentDegree = calendarDayDiff(promotionDate, todayLocalDate);
  const daysRemaining = Math.max(0, minDaysInDegree - daysInCurrentDegree);
  const classesRemaining = Math.max(
    0,
    targetClassesInDegree - classesInCurrentDegree
  );

  const targetValidWeeks = Math.max(1, Math.round(minDaysInDegree / 7));
  const weekCounts = new Map<string, number>();
  for (const sessionDate of loggedSincePromotion) {
    const ws = getWeekStartMonday(sessionDate);
    weekCounts.set(ws, (weekCounts.get(ws) ?? 0) + 1);
  }

  let loggedValidWeeks = 0;
  for (const count of weekCounts.values()) {
    if (count >= minClassesPerValidWeek) {
      loggedValidWeeks += 1;
    }
  }

  const currentWeekStart = getWeekStartMonday(todayLocalDate);
  const classesThisWeek = loggedSincePromotion.filter(
    (d) => d >= currentWeekStart && d <= todayLocalDate
  ).length;
  const classesRemainingThisWeek = Math.max(
    0,
    minClassesPerValidWeek - classesThisWeek
  );

  const currentWeekCounted = (weekCounts.get(currentWeekStart) ?? 0) >= minClassesPerValidWeek;
  const baselineValidWeeks =
    profile.baselineClassesInDegree >= minClassesPerValidWeek
      ? Math.floor(profile.baselineClassesInDegree / minClassesPerValidWeek)
      : 0;
  // Avoid double counting if baseline already covers the current calendar week when today has sessions
  const validWeeksCount = Math.min(
    targetValidWeeks,
    loggedValidWeeks +
      (currentWeekCounted && baselineValidWeeks > 0
        ? Math.max(0, baselineValidWeeks - 1)
        : baselineValidWeeks)
  );

  const milestone = computeNextMilestone(profile.belt, profile.stripes);
  const beltIdx = BJJ_BELT_ORDER.indexOf(profile.belt);
  const futureBelts =
    beltIdx >= 0
      ? BJJ_BELT_ORDER.slice(beltIdx + 1).map((belt) => ({
          belt,
          label: BJJ_BELT_LABELS[belt],
        }))
      : [];

  return {
    beltLabel: BJJ_BELT_LABELS[profile.belt],
    degreeLabel: formatDegreeLabel(profile.stripes),
    nextMilestoneLabel: milestone.nextMilestoneLabel,
    nextBelt: milestone.nextBelt,
    nextStripes: milestone.nextStripes,
    futureBelts,
    totalClasses,
    loggedTotalClasses,
    loggedClassesInDegree,
    classesInCurrentDegree,
    targetClassesInDegree,
    classesRemaining,
    daysInCurrentDegree,
    minDaysInDegree,
    daysRemaining,
    targetValidWeeks,
    validWeeksCount,
    classesThisWeek,
    minClassesPerValidWeek,
    classesRemainingThisWeek,
    daysProgressPct: Math.min(
      100,
      Math.round((daysInCurrentDegree / minDaysInDegree) * 100)
    ),
    classesProgressPct: Math.min(
      100,
      Math.round((classesInCurrentDegree / targetClassesInDegree) * 100)
    ),
    lastSessionDate:
      normalizedDates.length > 0
        ? normalizedDates[normalizedDates.length - 1]
        : null,
    isReadyForPromotion: daysRemaining === 0 && classesRemaining === 0,
  };
}

interface ProfileRow {
  belt: string;
  stripes: number;
  last_promotion_date: string | Date;
  baseline_total_classes: number;
  baseline_classes_in_degree: number;
  min_days_in_degree: number;
  target_classes_in_degree: number;
  min_classes_per_valid_week: number;
  competitions_count: number;
  instructor_name: string | null;
  academy_name: string | null;
  reminders_enabled: boolean;
  reminder_days: number[] | null;
  reminder_hour: number;
  reminder_minute: number;
}

interface HistoryRow {
  id: string;
  belt: string;
  stripes: number;
  promoted_on: string | Date;
  instructor_name: string | null;
  notes: string | null;
  classes_at_promotion: number | null;
  created_at: string | Date;
}

/**
 * Loads the user's BJJ graduation profile, history, and live class tally from `workout_sessions`.
 */
export async function loadUserBjjGraduation(
  client: QueryableClient,
  userId: string,
  timezone?: string | null,
  referenceDate: Date = new Date()
): Promise<BjjGraduationPayload> {
  const dateInfo = getLocalDateInfo(timezone, referenceDate);

  const [profileRes, historyRes, sessionsRes] = await Promise.all([
    client.query<ProfileRow>(
      `
      SELECT
        belt,
        stripes,
        last_promotion_date::text AS last_promotion_date,
        baseline_total_classes,
        baseline_classes_in_degree,
        min_days_in_degree,
        target_classes_in_degree,
        min_classes_per_valid_week,
        competitions_count,
        instructor_name,
        academy_name,
        reminders_enabled,
        reminder_days,
        reminder_hour,
        reminder_minute
      FROM bjj_graduation_profiles
      WHERE user_id = $1
      LIMIT 1
      `,
      [userId]
    ),
    client.query<HistoryRow>(
      `
      SELECT
        id,
        belt,
        stripes,
        promoted_on::text AS promoted_on,
        instructor_name,
        notes,
        classes_at_promotion,
        created_at
      FROM bjj_graduation_history
      WHERE user_id = $1
      ORDER BY promoted_on DESC, created_at DESC
      LIMIT 30
      `,
      [userId]
    ),
    client.query<{ session_date: string }>(
      `
      SELECT (finished_at AT TIME ZONE $2)::date::text AS session_date
      FROM workout_sessions
      WHERE user_id = $1
        AND modality = 'jiujitsu'
        AND finished_at IS NOT NULL
      ORDER BY finished_at ASC
      `,
      [userId, dateInfo.timezone]
    ),
  ]);

  const row = profileRes.rows[0];
  const configured = Boolean(row);
  const belt = normalizeBjjBelt(row?.belt ?? "blue");
  const defaults = BJJ_BELT_DEFAULTS[belt];

  const profile: BjjGraduationProfile = row
    ? {
        belt,
        stripes: Math.min(4, Math.max(0, row.stripes ?? 0)),
        lastPromotionDate:
          normalizeDateString(row.last_promotion_date) ?? dateInfo.localDate,
        baselineTotalClasses: Math.max(0, row.baseline_total_classes ?? 0),
        baselineClassesInDegree: Math.max(0, row.baseline_classes_in_degree ?? 0),
        minDaysInDegree: Math.max(1, row.min_days_in_degree ?? defaults.minDaysInDegree),
        targetClassesInDegree: Math.max(
          1,
          row.target_classes_in_degree ?? defaults.targetClassesInDegree
        ),
        minClassesPerValidWeek: Math.max(
          1,
          row.min_classes_per_valid_week ?? defaults.minClassesPerValidWeek
        ),
        competitionsCount: Math.max(0, row.competitions_count ?? 0),
        instructorName: row.instructor_name ?? null,
        academyName: row.academy_name ?? null,
        remindersEnabled: row.reminders_enabled ?? true,
        reminderDays: normalizeReminderDays(row.reminder_days),
        reminderHour: Math.min(23, Math.max(0, row.reminder_hour ?? 18)),
        reminderMinute: Math.min(59, Math.max(0, row.reminder_minute ?? 0)),
      }
    : {
        belt: "blue",
        stripes: 0,
        lastPromotionDate: dateInfo.localDate,
        baselineTotalClasses: 0,
        baselineClassesInDegree: 0,
        minDaysInDegree: defaults.minDaysInDegree,
        targetClassesInDegree: defaults.targetClassesInDegree,
        minClassesPerValidWeek: defaults.minClassesPerValidWeek,
        competitionsCount: 0,
        instructorName: null,
        academyName: null,
        remindersEnabled: true,
        reminderDays: [1, 3, 5],
        reminderHour: 18,
        reminderMinute: 0,
      };

  const sessionDates = sessionsRes.rows
    .map((r) => normalizeDateString(r.session_date))
    .filter((d): d is string => d !== null);

  const progress = computeBjjGraduationProgress(
    profile,
    sessionDates,
    dateInfo.localDate
  );

  const history: BjjGraduationHistoryItem[] = historyRes.rows.map((h) => ({
    id: h.id,
    belt: normalizeBjjBelt(h.belt),
    stripes: Math.min(4, Math.max(0, h.stripes ?? 0)),
    promotedOn: normalizeDateString(h.promoted_on) ?? dateInfo.localDate,
    instructorName: h.instructor_name ?? null,
    notes: h.notes ?? null,
    classesAtPromotion: h.classes_at_promotion ?? null,
    createdAt:
      h.created_at instanceof Date
        ? h.created_at.toISOString()
        : String(h.created_at),
  }));

  return {
    configured,
    todayLocalDate: dateInfo.localDate,
    profile,
    progress,
    history,
  };
}

export function buildBjjWorkoutSnapshot(
  payload: BjjGraduationPayload
): BjjWorkoutProgressSnapshot {
  return {
    configured: payload.configured,
    belt: payload.profile.belt,
    stripes: payload.profile.stripes,
    nextMilestoneLabel: payload.progress.nextMilestoneLabel,
    totalClasses: payload.progress.totalClasses,
    classesInCurrentDegree: payload.progress.classesInCurrentDegree,
    targetClassesInDegree: payload.progress.targetClassesInDegree,
    classesRemaining: payload.progress.classesRemaining,
    daysInCurrentDegree: payload.progress.daysInCurrentDegree,
    minDaysInDegree: payload.progress.minDaysInDegree,
    daysRemaining: payload.progress.daysRemaining,
    validWeeksCount: payload.progress.validWeeksCount,
    targetValidWeeks: payload.progress.targetValidWeeks,
    classesThisWeek: payload.progress.classesThisWeek,
    minClassesPerValidWeek: payload.progress.minClassesPerValidWeek,
    isReadyForPromotion: payload.progress.isReadyForPromotion,
  };
}
