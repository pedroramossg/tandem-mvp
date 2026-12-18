import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import { getRequestSignals } from "@/lib/security/session";
import { getLocalDateInfo } from "@/lib/streak/engine";
import {
  BJJ_BELT_DEFAULTS,
  loadUserBjjGraduation,
} from "@/lib/workouts/bjj-graduation";

const promoteBjjSchema = z
  .object({
    belt: z.enum(["white", "blue", "purple", "brown", "black"]),
    stripes: z.number().int().min(0).max(4),
    promotedOn: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida (use YYYY-MM-DD)"),
    instructorName: z.string().trim().max(120).nullable().optional(),
    notes: z.string().trim().max(300).nullable().optional(),
    minDaysInDegree: z.number().int().min(1).max(3_650).optional(),
    targetClassesInDegree: z.number().int().min(1).max(2_000).optional(),
  })
  .strict();

export async function POST(req: NextRequest) {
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
    `bjj-graduation-promote:${auth.userId}:${signals.ipHash}`,
    30,
    3600
  );
  if (!rl.allowed) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Too many promotion logs. Please wait a bit." }, 429),
      auth
    );
  }

  const parsed = await parseJsonBody(req, promoteBjjSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const data = parsed.data;
  const beltDefaults = BJJ_BELT_DEFAULTS[data.belt];
  const instructorName =
    data.instructorName && data.instructorName.length > 0
      ? data.instructorName
      : null;
  const notes = data.notes && data.notes.length > 0 ? data.notes : null;

  try {
    const payload = await withTransaction(async (tx) => {
      const userRes = await tx.query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
      );
      const timezone = userRes.rows[0]?.timezone ?? null;
      const before = await loadUserBjjGraduation(tx, auth.userId, timezone);
      const beltChanged = before.profile.belt !== data.belt;

      const resolvedMinDays =
        data.minDaysInDegree ??
        (beltChanged ? beltDefaults.minDaysInDegree : before.profile.minDaysInDegree);
      const resolvedTargetClasses =
        data.targetClassesInDegree ??
        (beltChanged
          ? beltDefaults.targetClassesInDegree
          : before.profile.targetClassesInDegree);
      const resolvedInstructor = instructorName ?? before.profile.instructorName;
      const promotedOn =
        data.promotedOn || getLocalDateInfo(timezone).localDate;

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
          promotedOn,
          resolvedInstructor,
          notes ?? "Grau registrado no Tandem",
          before.progress.totalClasses,
        ]
      );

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
          $1, $2, $3, $4::date, $5, 0, $6, $7, $8, $9, $10, $11, $12, $13::smallint[], $14, $15, NOW()
        )
        ON CONFLICT (user_id) DO UPDATE SET
          belt = EXCLUDED.belt,
          stripes = EXCLUDED.stripes,
          last_promotion_date = EXCLUDED.last_promotion_date,
          baseline_classes_in_degree = 0,
          min_days_in_degree = EXCLUDED.min_days_in_degree,
          target_classes_in_degree = EXCLUDED.target_classes_in_degree,
          instructor_name = COALESCE(EXCLUDED.instructor_name, bjj_graduation_profiles.instructor_name),
          updated_at = NOW()
        `,
        [
          auth.userId,
          data.belt,
          data.stripes,
          promotedOn,
          before.profile.baselineTotalClasses,
          resolvedMinDays,
          resolvedTargetClasses,
          before.profile.minClassesPerValidWeek,
          before.profile.competitionsCount,
          resolvedInstructor,
          before.profile.academyName,
          before.profile.remindersEnabled,
          before.profile.reminderDays,
          before.profile.reminderHour,
          before.profile.reminderMinute,
        ]
      );

      return loadUserBjjGraduation(tx, auth.userId, timezone);
    });

    return applyRefreshedCookies(jsonNoStore(payload, 201), auth);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "bjj_graduation_promote_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to record BJJ promotion" }, 500),
      auth
    );
  }
}
