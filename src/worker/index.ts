import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, type ConnectionOptions, type Job } from "bullmq";
import { closeRedis } from "@/lib/cache/redis";
import { closePool } from "@/lib/db/pool";
import {
  PUSH_QUEUE_NAME,
  closePushQueue,
  createBullMqRedisConnection,
  deliverPushJob,
  getPushQueue,
  parseNotificationPrefs,
  type ParsedNotificationPrefs,
  type PushJobData,
} from "@/lib/push/queue";
import {
  runHourlyNotificationCheck,
  type HourlySweepSummary,
} from "@/lib/push/sweep";
import { redactSensitive } from "@/lib/security/logger";
import { processMidnightRollover } from "@/lib/streak/engine";

export const HOURLY_CHECK_JOB = "hourly_notification_sweep";
export const MIDNIGHT_ROLLOVER_JOB = "midnight_rollover";

export {
  parseNotificationPrefs,
  runHourlyNotificationCheck,
  type HourlySweepSummary,
  type ParsedNotificationPrefs,
};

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

  return deliverPushJob(data);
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
