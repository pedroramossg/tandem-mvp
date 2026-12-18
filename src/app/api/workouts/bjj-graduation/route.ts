import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { getPool, query, withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import { getRequestSignals } from "@/lib/security/session";
import {
  loadUserBjjGraduation,
  normalizeReminderDays,
} from "@/lib/workouts/bjj-graduation";

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida (use YYYY-MM-DD)");

const updateBjjGraduationSchema = z
  .object({
    belt: z.enum(["white", "blue", "purple", "brown", "black"]),
    stripes: z.number().int().min(0).max(4),
    lastPromotionDate: isoDateSchema,
    baselineTotalClasses: z.number().int().min(0).max(20_000),
    baselineClassesInDegree: z.number().int().min(0).max(5_000),
    minDaysInDegree: z.number().int().min(1).max(3_650),
    targetClassesInDegree: z.number().int().min(1).max(2_000),
    minClassesPerValidWeek: z.number().int().min(1).max(14),
    competitionsCount: z.number().int().min(0).max(1_000).optional().default(0),
    instructorName: z.string().trim().max(120).nullable().optional(),
    academyName: z.string().trim().max(120).nullable().optional(),
    remindersEnabled: z.boolean().optional().default(true),
    reminderDays: z.array(z.number().int().min(0).max(6)).max(7).optional().default([1, 3, 5]),
    reminderHour: z.number().int().min(0).max(23).optional().default(18),
    reminderMinute: z.number().int().min(0).max(59).optional().default(0),
    recordInitialHistory: z.boolean().optional().default(false),
  })
  .strict();

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;

  try {
    const userRes = await query<{ timezone: string | null }>(
      `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
      [auth.userId]
    );
    const timezone = userRes.rows[0]?.timezone ?? null;
    const payload = await loadUserBjjGraduation(getPool(), auth.userId, timezone);

    return applyRefreshedCookies(jsonNoStore(payload, 200), auth);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "bjj_graduation_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load BJJ graduation data" }, 500),
      auth
    );
  }
}

export async function PUT(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const signals = getRequestSignals(req);
  const rl = await checkRateLimit(
    `bjj-graduation-update:${auth.userId}:${signals.ipHash}`,
    60,
    3600
  );
  if (!rl.allowed) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Too many graduation updates. Please wait a bit." }, 429),
      auth
    );
  }

  const parsed = await parseJsonBody(req, updateBjjGraduationSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const data = parsed.data;
  const reminderDays = normalizeReminderDays(data.reminderDays);
  const instructorName =
    data.instructorName && data.instructorName.length > 0
      ? data.instructorName
      : null;
  const academyName =
    data.academyName && data.academyName.length > 0 ? data.academyName : null;

  try {
    const payload = await withTransaction(async (tx) => {
      const userRes = await tx.query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
      );
      const timezone = userRes.rows[0]?.timezone ?? null;

      await tx.query(
        `
        INSERT INTO bjj_graduation_profiles (
          user_id,
          belt,
          stripes,
          last_promotion_date,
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
          reminder_minute,
          updated_at
        ) VALUES (
          $1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::smallint[], $15, $16, NOW()
        )
        ON CONFLICT (user_id) DO UPDATE SET
          belt = EXCLUDED.belt,
          stripes = EXCLUDED.stripes,
          last_promotion_date = EXCLUDED.last_promotion_date,
          baseline_total_classes = EXCLUDED.baseline_total_classes,
          baseline_classes_in_degree = EXCLUDED.baseline_classes_in_degree,
          min_days_in_degree = EXCLUDED.min_days_in_degree,
          target_classes_in_degree = EXCLUDED.target_classes_in_degree,
          min_classes_per_valid_week = EXCLUDED.min_classes_per_valid_week,
          competitions_count = EXCLUDED.competitions_count,
          instructor_name = EXCLUDED.instructor_name,
          academy_name = EXCLUDED.academy_name,
          reminders_enabled = EXCLUDED.reminders_enabled,
          reminder_days = EXCLUDED.reminder_days,
          reminder_hour = EXCLUDED.reminder_hour,
          reminder_minute = EXCLUDED.reminder_minute,
          updated_at = NOW()
        `,
        [
          auth.userId,
          data.belt,
          data.stripes,
          data.lastPromotionDate,
          data.baselineTotalClasses,
          data.baselineClassesInDegree,
          data.minDaysInDegree,
          data.targetClassesInDegree,
          data.minClassesPerValidWeek,
          data.competitionsCount,
          instructorName,
          academyName,
          data.remindersEnabled,
          reminderDays,
          data.reminderHour,
          data.reminderMinute,
        ]
      );

      if (data.recordInitialHistory) {
        const existingHistRes = await tx.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM bjj_graduation_history WHERE user_id = $1`,
          [auth.userId]
        );
        if ((existingHistRes.rows[0]?.cnt ?? 0) === 0) {
          await tx.query(
            `
            INSERT INTO bjj_graduation_history (
              user_id, belt, stripes, promoted_on, instructor_name, notes, classes_at_promotion
            ) VALUES ($1, $2, $3, $4::date, $5, $6, $7)
            `,
            [
              auth.userId,
              data.belt,
              data.stripes,
              data.lastPromotionDate,
              instructorName,
              "Graduação inicial configurada no app",
              data.baselineTotalClasses,
            ]
          );
        }
      }

      return loadUserBjjGraduation(tx, auth.userId, timezone);
    });

    return applyRefreshedCookies(jsonNoStore(payload, 200), auth);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "bjj_graduation_put_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to save BJJ graduation profile" }, 500),
      auth
    );
  }
}
