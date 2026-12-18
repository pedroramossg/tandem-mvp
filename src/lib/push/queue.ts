import Redis from "ioredis";
import { Queue, type ConnectionOptions, type Job, type JobsOptions } from "bullmq";
import webPush from "web-push";
import { query } from "@/lib/db/pool";
import { redactSensitive } from "@/lib/security/logger";
import { isAllowedPushEndpoint } from "./validation";

export { isAllowedPushEndpoint };

export const PUSH_QUEUE_NAME = "tandem-push";

const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DEFAULT_MEAL_REMINDERS = ["09:00", "12:30", "16:00", "20:00"];
const DEFAULT_STREAK_WARNING_HOUR = 20;

export interface ParsedNotificationPrefs {
  mealReminders: string[];
  streakWarningHour: number;
  pushPartnerEvents: boolean;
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

export type PushJobType =
  | "nudge"
  | "feed_post"
  | "feed_comment"
  | "feed_reaction"
  | "meal_reminder"
  | "streak_warning"
  | "bjj_graduation_reminder"
  | "bjj_graduation_milestone"
  | "midnight_rollover";

export interface WebPushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export type PushJobData =
  | {
      type: "nudge";
      userId: string;
      coupleId: string;
      senderId: string;
      senderName: string;
      message: string;
      nudgeId?: string;
    }
  | {
      type: "feed_post";
      userId: string;
      coupleId: string;
      postId: string;
      authorId: string;
      authorName: string;
      postType: "meal" | "workout" | "streak" | "chat";
      preview?: string | null;
    }
  | {
      type: "feed_comment";
      userId: string;
      coupleId: string;
      postId: string;
      authorId: string;
      authorName: string;
      commentPreview: string;
    }
  | {
      type: "feed_reaction";
      userId: string;
      coupleId: string;
      postId: string;
      actorId: string;
      actorName: string;
      reactionLabel: string;
    }
  | {
      type: "meal_reminder";
      userId: string;
      localDate: string;
      reminderTime: string;
    }
  | {
      type: "streak_warning";
      userId: string;
      localDate: string;
      currentStreak: number;
      warningHour: number;
    }
  | {
      type: "bjj_graduation_reminder";
      userId: string;
      localDate: string;
      nextMilestoneLabel: string;
      classesInDegree: number;
      targetClassesInDegree: number;
      classesRemainingThisWeek: number;
    }
  | {
      type: "bjj_graduation_milestone";
      userId: string;
      localDate: string;
      headline: string;
      body: string;
    }
  | {
      type: "midnight_rollover";
      triggeredAt?: string;
    };

const globalForPush = globalThis as unknown as {
  __tandemPushQueue?: Queue<PushJobData> | null;
  __tandemPushRedis?: Redis | null;
};

function isRedisDisabledInTests(): boolean {
  if (process.env.NODE_ENV === "production") {
    return false;
  }
  const url = process.env.REDIS_URL?.trim();
  return !url || url === "disabled" || url === "none";
}

/**
 * Creates a dedicated `ioredis` connection configured for BullMQ (`maxRetriesPerRequest: null`).
 * Returns `null` when Redis is intentionally disabled in non-production / unit tests.
 */
export function createBullMqRedisConnection(): Redis | null {
  if (isRedisDisabledInTests()) {
    return null;
  }

  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    throw new Error("REDIS_URL environment variable is required in production");
  }

  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
  });

  client.on("error", (err: Error) => {
    console.warn(
      JSON.stringify(
        redactSensitive({
          type: "bullmq_redis_error",
          error: err,
        })
      )
    );
  });

  return client;
}

/**
 * Lazily returns the singleton BullMQ `tandem-push` queue, never connecting during Next.js build time.
 */
export function getPushQueue(): Queue<PushJobData> | null {
  if (isRedisDisabledInTests()) {
    return null;
  }

  if (globalForPush.__tandemPushQueue) {
    return globalForPush.__tandemPushQueue;
  }

  const redis = globalForPush.__tandemPushRedis ?? createBullMqRedisConnection();
  if (!redis) {
    return null;
  }

  globalForPush.__tandemPushRedis = redis;
  const queue = new Queue<PushJobData>(PUSH_QUEUE_NAME, {
    connection: redis as unknown as ConnectionOptions,
  });

  if (typeof queue.on === "function") {
    queue.on("error", (err: Error) => {
      console.warn(
        JSON.stringify(
          redactSensitive({
            type: "bullmq_queue_error",
            error: err,
          })
        )
      );
    });
  }

  globalForPush.__tandemPushQueue = queue;
  return queue;
}

/**
 * Returns `true` when push notifications should be delivered inline inside the
 * HTTP request (serverless Vercel deployments without a persistent worker).
 */
export function shouldDeliverPushInline(): boolean {
  const mode = process.env.PUSH_DELIVERY_MODE?.trim().toLowerCase();
  if (mode === "inline") {
    return true;
  }
  if (mode === "queue") {
    return false;
  }
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return false;
  }
  return process.env.VERCEL === "1";
}

/**
 * Checks recipient notification preferences (for partner events) and sends the
 * formatted Web Push notification immediately.
 */
export async function deliverPushJob(
  data: PushJobData
): Promise<{ sent?: number; pruned?: number; skipped?: boolean; reason?: string }> {
  if (!data || typeof data !== "object") {
    return { skipped: true, reason: "missing_job_data" };
  }

  if (data.type === "midnight_rollover") {
    return { sent: 0, pruned: 0, skipped: true };
  }

  if (!("userId" in data)) {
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
    return { sent: 0, pruned: 0, skipped: true };
  }

  return sendWebPushToUser(data.userId, payload);
}

/**
 * Enqueues an asynchronous push notification or maintenance job onto `tandem-push`,
 * or delivers it immediately inline when running in serverless `inline` mode.
 */
export async function enqueuePushNotification(
  job: PushJobData,
  opts?: JobsOptions
): Promise<Job<PushJobData> | null> {
  if (shouldDeliverPushInline()) {
    await deliverPushJob(job);
    return null;
  }

  const queue = getPushQueue();
  if (!queue) {
    return null;
  }

  return queue.add(job.type, job, {
    removeOnComplete: 500,
    removeOnFail: 200,
    attempts: 3,
    backoff: {
      type: "exponential",
      delay: 2000,
    },
    ...opts,
  });
}

/**
 * Gracefully closes the singleton BullMQ queue and its dedicated Redis connection.
 */
export async function closePushQueue(): Promise<void> {
  const queue = globalForPush.__tandemPushQueue;
  const redis = globalForPush.__tandemPushRedis;
  globalForPush.__tandemPushQueue = undefined;
  globalForPush.__tandemPushRedis = undefined;

  if (queue) {
    await queue.close();
  }
  if (redis) {
    await redis.quit();
  }
}

/**
 * Resets cached BullMQ queue and Redis singletons for isolated unit tests.
 */
export function resetPushQueueForTests(): void {
  globalForPush.__tandemPushQueue = undefined;
  if (globalForPush.__tandemPushRedis) {
    globalForPush.__tandemPushRedis.disconnect();
    globalForPush.__tandemPushRedis = undefined;
  }
}

/**
 * Builds a `public/sw.js`-compatible notification payload (`{ title, body, url, tag }`).
 */
export function buildPushPayload(
  job: PushJobData
): WebPushNotificationPayload | null {
  switch (job.type) {
    case "nudge":
      return {
        title: `${job.senderName.slice(0, 60)} cutucou você no Tandem`,
        body: job.message.slice(0, 240),
        url: "/tandem",
        tag: `tandem-nudge-${job.coupleId}`.slice(0, 64),
      };
    case "feed_post": {
      const fallbackBody =
        job.postType === "meal"
          ? "Registrou uma refeição no Tandem."
          : job.postType === "workout"
            ? "Finalizou um treino no Tandem."
            : job.postType === "streak"
              ? "Completou a meta diária do streak!"
              : "Enviou uma mensagem no chat do casal.";
      const bodyText =
        typeof job.preview === "string" && job.preview.trim().length > 0
          ? job.preview.trim()
          : fallbackBody;

      return {
        title: `${job.authorName.slice(0, 60)} no Tandem`,
        body: bodyText.slice(0, 240),
        url: "/tandem",
        tag: `tandem-feed-${job.postId}`.slice(0, 64),
      };
    }
    case "feed_comment":
      return {
        title: `${job.authorName} comentou no seu post`,
        body: job.commentPreview.slice(0, 180),
        url: "/tandem",
        tag: `tandem-comment-${job.postId}`.slice(0, 64),
      };
    case "feed_reaction":
      return {
        title: `${job.actorName} reagiu no Tandem`,
        body: `Curtiu sua publicação com ${job.reactionLabel}!`,
        url: "/tandem",
        tag: `tandem-react-${job.postId}`.slice(0, 64),
      };
    case "meal_reminder":
      return {
        title: "Apollo está de olho na dieta",
        body: `Lembrete das ${job.reminderTime}: registre sua refeição para proteger o streak.`,
        url: "/dieta",
        tag: `tandem-meal-${job.localDate}-${job.reminderTime}`.slice(0, 64),
      };
    case "streak_warning":
      return {
        title: "Apollo avisa: streak em risco!",
        body:
          job.currentStreak > 0
            ? `Seu streak de ${job.currentStreak} dias precisa de você hoje. Ainda dá tempo!`
            : "Ainda dá tempo de completar suas metas de hoje no Tandem!",
        url: "/",
        tag: `tandem-streak-${job.localDate}`.slice(0, 64),
      };
    case "bjj_graduation_reminder":
      return {
        title: `Tatame rumo ao ${job.nextMilestoneLabel}`,
        body:
          job.classesRemainingThisWeek > 0
            ? `${job.classesInDegree}/${job.targetClassesInDegree} aulas · falta${job.classesRemainingThisWeek === 1 ? "" : "m"} ${job.classesRemainingThisWeek} treino${job.classesRemainingThisWeek === 1 ? "" : "s"} esta semana para manter o ritmo!`
            : `${job.classesInDegree}/${job.targetClassesInDegree} aulas concluídas neste grau. Bora para o tatame!`,
        url: "/treino",
        tag: `tandem-bjj-${job.localDate}`.slice(0, 64),
      };
    case "bjj_graduation_milestone":
      return {
        title: job.headline.slice(0, 120),
        body: job.body.slice(0, 240),
        url: "/treino",
        tag: `tandem-bjj-milestone-${job.localDate}`.slice(0, 64),
      };
    case "midnight_rollover":
      return null;
  }
}

interface PushSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Sends a Web Push notification to all active subscriptions of `userId`,
 * automatically pruning expired `404` / `410` subscriptions from `push_subscriptions`.
 */
export async function sendWebPushToUser(
  userId: string,
  payload: WebPushNotificationPayload
): Promise<{ sent: number; pruned: number; skipped?: boolean }> {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() ?? "";
  const subject =
    process.env.VAPID_SUBJECT?.trim() || "mailto:admin@tandem.local";

  if (!publicKey || !privateKey) {
    return { sent: 0, pruned: 0, skipped: true };
  }

  webPush.setVapidDetails(subject, publicKey, privateKey);

  const subRes = await query<PushSubscriptionRow>(
    `
    SELECT id, endpoint, p256dh, auth
    FROM push_subscriptions
    WHERE user_id = $1
    `,
    [userId]
  );

  if (subRes.rows.length === 0) {
    return { sent: 0, pruned: 0 };
  }

  const normalizedPayload: WebPushNotificationPayload = {
    title: payload.title.slice(0, 120),
    body: payload.body.slice(0, 240),
    url: payload.url.startsWith("/") ? payload.url : "/",
    tag: payload.tag.slice(0, 64),
  };
  const serializedPayload = JSON.stringify(normalizedPayload);

  const results = await Promise.allSettled(
    subRes.rows.map((sub) =>
      webPush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
        },
        serializedPayload
      )
    )
  );

  let sent = 0;
  let transientFailures = 0;
  const expiredIds: string[] = [];

  for (let i = 0; i < results.length; i += 1) {
    const outcome = results[i];
    const row = subRes.rows[i];
    if (outcome.status === "fulfilled") {
      sent += 1;
      continue;
    }

    const statusCode = Number(
      (outcome.reason as { statusCode?: number } | undefined)?.statusCode ?? 0
    );
    if (statusCode === 404 || statusCode === 410) {
      expiredIds.push(row.id);
    } else {
      transientFailures += 1;
      console.warn(
        JSON.stringify(
          redactSensitive({
            type: "web_push_delivery_error",
            userId,
            subscriptionId: row.id,
            statusCode,
            error: outcome.reason,
          })
        )
      );
    }
  }

  if (expiredIds.length > 0) {
    await query(
      `DELETE FROM push_subscriptions WHERE id = ANY($1::uuid[])`,
      [expiredIds]
    );
  }

  if (sent === 0 && transientFailures > 0) {
    throw new Error(
      `WEB_PUSH_TRANSIENT_FAILURE: failed across ${transientFailures} subscription(s)`
    );
  }

  return {
    sent,
    pruned: expiredIds.length,
  };
}
