import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import { closeRedis, getRedis } from "@/lib/cache/redis";
import { closePool, getPool, query } from "@/lib/db/pool";
import {
  PUSH_QUEUE_NAME,
  buildPushPayload,
  closePushQueue,
  createBullMqRedisConnection,
  enqueuePushNotification,
  getPushQueue,
  sendWebPushToUser,
  type PushJobData,
} from "@/lib/push/queue";
import { redactSensitive } from "@/lib/security/logger";
import {
  evaluateUserDayCompletion,
  getLocalDateInfo,
  normalizeDateString,
  processMidnightRollover,
  resolveSafeTimeZone,
} from "@/lib/streak/engine";

export const HOURLY_CHECK_JOB = "hourly_notification_sweep";
export const MIDNIGHT_ROLLOVER_JOB = "midnight_rollover";

const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DEFAULT_MEAL_REMINDERS = ["09:00", "12:30", "16:00", "20:00"];
const DEFAULT_STREAK_WARNING_HOUR = 20;

export interface ParsedNotificationPrefs {
  mealReminders: string[];
  streakWarningHour: number;
  pushPartnerEvents: boolean;
}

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

/**
 * Normalizes `users.notification_prefs` JSONB with safe defaults.
 */
export function parseNotificationPrefs(raw: unknown): ParsedNotificationPrefs {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const rawReminders = Array.isArray(obj.mealReminders)
    ? obj.mealReminders
    : DEFAULT_MEAL_REMINDERS;
  const mealReminders = Array.from(
    new Set(
      rawReminders
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => HH_MM_RE.test(item))
    )
  ).slice(0, 12);

  const rawHour =
    typeof obj.streakWarningHour === "number" &&
    Number.isInteger(obj.streakWarningHour) &&
    obj.streakWarningHour >= 0 &&
    obj.streakWarningHour <= 23
      ? obj.streakWarningHour
      : DEFAULT_STREAK_WARNING_HOUR;

  const pushPartnerEvents =
    typeof obj.pushPartnerEvents === "boolean" ? obj.pushPartnerEvents : true;

  return {
    mealReminders,
    streakWarningHour: rawHour,
    pushPartnerEvents,
  };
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
 * Evaluates subscribed users in their own local timezones and enqueues Apollo meal reminders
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

/**
 * Processes a single BullMQ job from the `tandem-push` queue.
 */
export async function processPushJob(
  job: Job<PushJobData | Record<string, never>, unknown, string>
): Promise<unknown> {
  if (job.name === HOURLY_CHECK_JOB) {
    return runHourlyNotificationCheck(new Date());
  }

  const data = job.data as PushJobData;
  if (job.name === MIDNIGHT_ROLLOVER_JOB || data?.type === "midnight_rollover") {
    return processMidnightRollover(new Date());
  }

  if (!data || typeof data !== "object" || !("userId" in data)) {
    return { skipped: true, reason: "missing_job_data" };
  }

  if (
    data.type === "nudge" ||
    data.type === "feed_post" ||
    data.type === "feed_comment" ||
    data.type === "feed_reaction"
  ) {
    const prefRes = await query<{ notification_prefs: unknown }>(
      `SELECT notification_prefs FROM users WHERE id = $1 LIMIT 1`,
      [data.userId]
    );
    const prefs = parseNotificationPrefs(prefRes.rows[0]?.notification_prefs);
    if (!prefs.pushPartnerEvents) {
      return { skipped: true, reason: "partner_events_disabled" };
    }
  }

  const payload = buildPushPayload(data);
  if (!payload) {
    return { skipped: true };
  }

  return sendWebPushToUser(data.userId, payload);
}

/**
 * Registers repeatable schedules (`hourly_notification_sweep` & `midnight_rollover`)
 * and starts the standalone BullMQ worker with graceful SIGINT/SIGTERM shutdown.
 */
export async function startWorker(): Promise<{
  shutdown: () => Promise<void>;
}> {
  const queue = getPushQueue();
  const workerConnection = createBullMqRedisConnection();

  if (!queue || !workerConnection) {
    throw new Error("REDIS_URL must be configured to start the Tandem worker");
  }

  await queue.upsertJobScheduler(
    HOURLY_CHECK_JOB,
    { pattern: "0,30 * * * *" },
    { name: HOURLY_CHECK_JOB, data: {} as never }
  );

  await queue.upsertJobScheduler(
    MIDNIGHT_ROLLOVER_JOB,
    { pattern: "5 * * * *" },
    {
      name: MIDNIGHT_ROLLOVER_JOB,
      data: { type: "midnight_rollover" },
    }
  );

  const worker = new Worker<PushJobData>(
    PUSH_QUEUE_NAME,
    async (job) => processPushJob(job),
    {
      connection: workerConnection as unknown as ConnectionOptions,
      concurrency: 5,
    }
  );

  worker.on("failed", (job, err) => {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "worker_job_failed",
          jobId: job?.id ?? null,
          jobName: job?.name ?? null,
          error: err,
        })
      )
    );
  });

  worker.on("error", (err) => {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "worker_error",
          error: err,
        })
      )
    );
  });

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      console.info(JSON.stringify({ type: "worker_shutdown_start" }));
      const workerResult = await Promise.allSettled([worker.close()]);
      const resourceResults = await Promise.allSettled([
        closePushQueue(),
        workerConnection.quit(),
        closeRedis(),
        closePool(),
      ]);
      for (const result of [...workerResult, ...resourceResults]) {
        if (result.status === "rejected") {
          console.error(
            JSON.stringify(
              redactSensitive({
                type: "worker_shutdown_error",
                error: result.reason,
              })
            )
          );
        }
      }
    })();
    return shutdownPromise;
  };

  const onSignal = (signal: string) => {
    console.info(JSON.stringify({ type: "worker_signal_received", signal }));
    void shutdown().finally(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));

  console.info(
    JSON.stringify({
      type: "worker_started",
      queue: PUSH_QUEUE_NAME,
    })
  );

  return { shutdown };
}

function isMainModule(): boolean {
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return false;
  }
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const currentFile = fileURLToPath(import.meta.url);
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(currentFile);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  void startWorker().catch((err) => {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "worker_boot_error",
          error: err,
        })
      )
    );
    process.exit(1);
  });
}
