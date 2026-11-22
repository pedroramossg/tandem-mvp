import { getRedis } from "@/lib/cache/redis";
import { getPool, query } from "@/lib/db/pool";
import { enqueuePushNotification, parseNotificationPrefs } from "@/lib/push/queue";
import {
  evaluateUserDayCompletion,
  getLocalDateInfo,
  normalizeDateString,
  resolveSafeTimeZone,
} from "@/lib/streak/engine";

const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface HourlySweepSummary {
  evaluatedUsers: number;
  mealRemindersQueued: number;
  streakWarningsQueued: number;
}

interface SubscribedUserRow {
  id: string;
  display_name: string;
  timezone: string | null;
  notification_prefs: unknown;
  current_streak: number | null;
  last_completed_date: string | Date | null;
}

function getLocalMinute(
  timezone: string | null | undefined,
  referenceDate: Date
): number {
  const safeTz = resolveSafeTimeZone(timezone);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(referenceDate);

  const minPart = parts.find((p) => p.type === "minute")?.value ?? "0";
  const parsed = Number.parseInt(minPart, 10);
  return Number.isFinite(parsed) ? parsed % 60 : 0;
}

async function tryClaimNotificationOnce(dedupKey: string): Promise<boolean> {
  try {
    const redis = getRedis();
    if (!redis) {
      return true;
    }
    const res = await redis.set(dedupKey, "1", "EX", 90_000, "NX");
    return res === "OK";
  } catch {
    return true;
  }
}

/**
 * Evaluates subscribed users in their own local timezones and triggers Apollo meal reminders
 * and streak-warning alerts only when today is not yet completed.
 */
export async function runHourlyNotificationCheck(
  referenceDate: Date = new Date()
): Promise<HourlySweepSummary> {
  const usersRes = await query<SubscribedUserRow>(
    `
    SELECT
      u.id,
      u.display_name,
      u.timezone,
      u.notification_prefs,
      us.current_streak,
      us.last_completed_date::text AS last_completed_date
    FROM users u
    LEFT JOIN user_streaks us ON us.user_id = u.id
    WHERE u.onboarding_completed = TRUE
      AND EXISTS (
        SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = u.id
      )
    ORDER BY u.id ASC
    `
  );

  let mealRemindersQueued = 0;
  let streakWarningsQueued = 0;
  const pool = getPool();

  for (const user of usersRes.rows) {
    const prefs = parseNotificationPrefs(user.notification_prefs);
    const dateInfo = getLocalDateInfo(user.timezone, referenceDate);
    const localMinute = getLocalMinute(user.timezone, referenceDate);
    const currentBucket = Math.floor(localMinute / 30);

    const matchingReminders = prefs.mealReminders.filter((timeStr) => {
      const match = HH_MM_RE.exec(timeStr);
      if (!match) return false;
      const hh = Number.parseInt(match[1], 10);
      const mm = Number.parseInt(match[2], 10);
      return hh === dateInfo.localHour && Math.floor(mm / 30) === currentBucket;
    });

    const matchesStreakWarning = prefs.streakWarningHour === dateInfo.localHour;
    if (matchingReminders.length === 0 && !matchesStreakWarning) {
      continue;
    }

    const lastCompleted = normalizeDateString(user.last_completed_date);
    if (lastCompleted === dateInfo.localDate) {
      continue;
    }

    const completion = await evaluateUserDayCompletion(pool, user.id, dateInfo);
    if (completion.completed) {
      continue;
    }

    for (const reminderTime of matchingReminders) {
      const claimed = await tryClaimNotificationOnce(
        `notif:meal:${user.id}:${dateInfo.localDate}:${reminderTime}`
      );
      if (!claimed) continue;

      await enqueuePushNotification({
        type: "meal_reminder",
        userId: user.id,
        localDate: dateInfo.localDate,
        reminderTime,
      });
      mealRemindersQueued += 1;
    }

    if (matchesStreakWarning) {
      const claimed = await tryClaimNotificationOnce(
        `notif:streak:${user.id}:${dateInfo.localDate}:${prefs.streakWarningHour}`
      );
      if (claimed) {
        await enqueuePushNotification({
          type: "streak_warning",
          userId: user.id,
          localDate: dateInfo.localDate,
          currentStreak: user.current_streak ?? 0,
          warningHour: prefs.streakWarningHour,
        });
        streakWarningsQueued += 1;
      }
    }
  }

  return {
    evaluatedUsers: usersRes.rows.length,
    mealRemindersQueued,
    streakWarningsQueued,
  };
}

