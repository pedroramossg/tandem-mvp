import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query, withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  detachUserFromCouple,
  jsonNoStore,
  sanitizeUser,
  type PublicUserRow,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { verifyPassword } from "@/lib/security/password";
import { deleteAccountSchema, parseJsonBody } from "@/lib/security/schemas";
import { isOwnedAvatarUrl, parseAvatarUploadId } from "@/lib/security/magic-bytes";
import { clearAuthCookies, getRequestSignals } from "@/lib/security/session";
import { safeInvalidateFeedCache } from "@/lib/social/feed-helpers";
import {
  APP_ACCENT_IDS,
  AVATAR_RING_COLOR_IDS,
  normalizeAvatarRingColor,
} from "@/lib/theme/appearance";
import {
  getLocalDateInfo,
  normalizeDateString,
  safeInvalidateTodayCache,
  shiftLocalDate,
} from "@/lib/streak/engine";
import type { HabitDayRecord } from "@/lib/types/app";

const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const notificationPrefsSchema = z
  .object({
    mealReminders: z
      .array(z.string().trim().regex(HH_MM_RE, "Invalid HH:MM time"))
      .max(12)
      .transform((arr) => Array.from(new Set(arr)).sort()),
    streakWarningHour: z.number().int().min(0).max(23),
    pushPartnerEvents: z.boolean(),
  })
  .strict();

const updateProfileSchema = z
  .object({
    displayName: z.string().trim().min(1).max(60).optional(),
    avatarUrl: z.string().trim().max(240).nullable().optional(),
    accentColor: z.enum(APP_ACCENT_IDS).optional(),
    avatarRingColor: z.enum(AVATAR_RING_COLOR_IDS).optional(),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(isValidTimeZone, "Invalid timezone")
      .optional(),
    dailyWaterGoalMl: z.number().int().min(250).max(10_000).optional(),
    dailyKcalTarget: z.number().int().min(500).max(10_000).nullable().optional(),
    notificationPrefs: notificationPrefsSchema.optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.displayName !== undefined ||
      data.avatarUrl !== undefined ||
      data.accentColor !== undefined ||
      data.avatarRingColor !== undefined ||
      data.timezone !== undefined ||
      data.dailyWaterGoalMl !== undefined ||
      data.dailyKcalTarget !== undefined ||
      data.notificationPrefs !== undefined,
    { message: "At least one preference field must be provided" }
  );

interface MeQueryRow extends PublicUserRow {
  couple_id: string | null;
  partner_a_id: string | null;
  partner_b_id: string | null;
  invite_code_preview: string | null;
  couple_streak: number | null;
  last_both_completed_date: string | Date | null;
  partner_id: string | null;
  partner_display_name: string | null;
  partner_avatar_url: string | null;
  partner_avatar_ring_color?: string | null;
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  try {
    const result = await query<MeQueryRow>(
      `
      SELECT
        u.id,
        u.email,
        u.display_name,
        u.avatar_url,
        u.accent_color,
        u.avatar_ring_color,
        u.timezone,
        u.daily_water_goal_ml,
        u.daily_kcal_target,
        u.notification_prefs,
        u.onboarding_completed,
        u.created_at,
        c.id AS couple_id,
        c.partner_a_id,
        c.partner_b_id,
        c.invite_code_preview,
        c.couple_streak,
        c.last_both_completed_date,
        CASE
          WHEN c.id IS NULL THEN NULL
          WHEN c.partner_a_id = u.id THEN pb.id
          ELSE pa.id
        END AS partner_id,
        CASE
          WHEN c.id IS NULL THEN NULL
          WHEN c.partner_a_id = u.id THEN pb.display_name
          ELSE pa.display_name
        END AS partner_display_name,
        CASE
          WHEN c.id IS NULL THEN NULL
          WHEN c.partner_a_id = u.id THEN pb.avatar_url
          ELSE pa.avatar_url
        END AS partner_avatar_url,
        CASE
          WHEN c.id IS NULL THEN NULL
          WHEN c.partner_a_id = u.id THEN pb.avatar_ring_color
          ELSE pa.avatar_ring_color
        END AS partner_avatar_ring_color
      FROM users u
      LEFT JOIN couples c
        ON c.partner_a_id = u.id OR c.partner_b_id = u.id
      LEFT JOIN users pa ON pa.id = c.partner_a_id
      LEFT JOIN users pb ON pb.id = c.partner_b_id
      WHERE u.id = $1
      LIMIT 1
      `,
      [authResult.auth.userId]
    );

    const row = result.rows[0];
    if (!row) {
      const res = jsonNoStore({ error: "Account not found" }, 401);
      clearAuthCookies(res);
      return res;
    }

    const couple = row.couple_id
      ? {
          id: row.couple_id,
          paired: row.partner_b_id !== null,
          coupleStreak: row.couple_streak ?? 0,
          lastBothCompletedDate:
            row.last_both_completed_date instanceof Date
              ? row.last_both_completed_date.toISOString().slice(0, 10)
              : row.last_both_completed_date,
          pendingInviteCode:
            row.partner_b_id === null && row.partner_a_id === authResult.auth.userId
              ? (row.invite_code_preview ?? null)
              : null,
          partner: row.partner_id
            ? {
                id: row.partner_id,
                displayName: row.partner_display_name,
                avatarUrl: row.partner_avatar_url,
                avatarRingColor: normalizeAvatarRingColor(
                  row.partner_avatar_ring_color,
                  "violet"
                ),
              }
            : null,
        }
      : null;

    let habitDays: HabitDayRecord[] = [];
    try {
      const dateInfo = getLocalDateInfo(row.timezone);
      const startDate = shiftLocalDate(dateInfo.localDate, -27);
      const habitRes = await query<{ active_date: string | Date }>(
        `
        SELECT DISTINCT logged_date::text AS active_date
        FROM meal_logs
        WHERE user_id = $1
          AND logged_date >= $2::date
          AND logged_date <= $3::date
        UNION
        SELECT DISTINCT (finished_at AT TIME ZONE $4)::date::text AS active_date
        FROM workout_sessions
        WHERE user_id = $1
          AND finished_at IS NOT NULL
          AND (finished_at AT TIME ZONE $4)::date >= $2::date
          AND (finished_at AT TIME ZONE $4)::date <= $3::date
        `,
        [row.id, startDate, dateInfo.localDate, dateInfo.timezone]
      );

      if (habitRes && Array.isArray(habitRes.rows)) {
        const activeDates = new Set<string>();
        for (const r of habitRes.rows) {
          const normalized = normalizeDateString(r.active_date);
          if (normalized) {
            activeDates.add(normalized);
          }
        }

        const weekdayLabels = ["D", "S", "T", "Q", "Q", "S", "S"] as const;
        habitDays = Array.from({ length: 28 }, (_, idx) => {
          const dateStr = shiftLocalDate(startDate, idx);
          const [y, m, d] = dateStr
            .split("-")
            .map((part) => Number.parseInt(part, 10));
          const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
          return {
            date: dateStr,
            label: weekdayLabels[dow] ?? "",
            dayNumber: d,
            completed: activeDates.has(dateStr),
            isToday: dateStr === dateInfo.localDate,
          };
        });
      }
    } catch {
      habitDays = [];
    }

    const res = jsonNoStore(
      {
        user: sanitizeUser(row),
        coupleId: row.couple_id ?? null,
        couple,
        habitDays,
      },
      200
    );
    return applyRefreshedCookies(res, authResult.auth);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_me_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load profile" }, 500),
      authResult.auth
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

  try {
    const rl = await checkRateLimit(`rl:auth:me:patch:${auth.userId}`, 30, 900);
    if (!rl.allowed) {
      return applyRefreshedCookies(
        jsonNoStore(
          { error: "Too many profile updates, please wait" },
          429,
          { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
        ),
        auth
      );
    }
  } catch (err) {
    console.warn(
      JSON.stringify(
        redactSensitive({
          type: "auth_me_patch_ratelimit_error",
          error: err,
        })
      )
    );
  }

  const parsed = await parseJsonBody(req, updateProfileSchema, 16_384);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const data = parsed.data;
  const hasKcalTarget = data.dailyKcalTarget !== undefined;
  const hasAvatarUrl = data.avatarUrl !== undefined;

  let normalizedAvatarUrl: string | null = null;
  if (typeof data.avatarUrl === "string") {
    if (!isOwnedAvatarUrl(data.avatarUrl, auth.userId)) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Invalid avatar URL" }, 400),
        auth
      );
    }
    const parsedAvatar = parseAvatarUploadId(
      data.avatarUrl.trim().slice("/api/uploads/".length)
    );
    normalizedAvatarUrl = parsedAvatar ? `/api/uploads/${parsedAvatar.id}` : null;
  }

  try {
    const res = await query<
      PublicUserRow & { prev_timezone?: string | null; couple_id?: string | null }
    >(
      `
      WITH prev AS (
        SELECT
          u.timezone AS prev_timezone,
          c.id AS couple_id
        FROM users u
        LEFT JOIN couples c
          ON c.partner_a_id = u.id OR c.partner_b_id = u.id
        WHERE u.id = $1
        LIMIT 1
      ),
      upd AS (
        UPDATE users
        SET
          display_name = COALESCE($2, display_name),
          timezone = COALESCE($3, timezone),
          daily_water_goal_ml = COALESCE($4, daily_water_goal_ml),
          daily_kcal_target = CASE WHEN $5::boolean THEN $6 ELSE daily_kcal_target END,
          notification_prefs = COALESCE($7::jsonb, notification_prefs),
          avatar_url = CASE WHEN $8::boolean THEN $9 ELSE avatar_url END,
          accent_color = COALESCE($10, accent_color),
          avatar_ring_color = COALESCE($11, avatar_ring_color)
        WHERE id = $1
        RETURNING
          id,
          email,
          display_name,
          avatar_url,
          accent_color,
          avatar_ring_color,
          timezone,
          daily_water_goal_ml,
          daily_kcal_target,
          notification_prefs,
          onboarding_completed,
          created_at
      )
      SELECT
        upd.*,
        prev.prev_timezone,
        prev.couple_id
      FROM upd
      CROSS JOIN prev
      `,
      [
        auth.userId,
        data.displayName ?? null,
        data.timezone ?? null,
        data.dailyWaterGoalMl ?? null,
        hasKcalTarget,
        data.dailyKcalTarget ?? null,
        data.notificationPrefs ? JSON.stringify(data.notificationPrefs) : null,
        hasAvatarUrl,
        normalizedAvatarUrl,
        data.accentColor ?? null,
        data.avatarRingColor ?? null,
      ]
    );

    const updated = res.rows[0];
    if (!updated) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Account not found" }, 404),
        auth
      );
    }

    const oldLocalDate = getLocalDateInfo(
      updated.prev_timezone ?? updated.timezone
    ).localDate;
    const newLocalDate = getLocalDateInfo(updated.timezone).localDate;
    await safeInvalidateTodayCache(auth.userId, oldLocalDate, newLocalDate);
    const coupleId = auth.coupleId ?? updated.couple_id ?? null;
    if (
      coupleId &&
      (hasAvatarUrl ||
        data.displayName !== undefined ||
        data.avatarRingColor !== undefined)
    ) {
      await safeInvalidateFeedCache(coupleId);
    }

    return applyRefreshedCookies(
      jsonNoStore({ user: sanitizeUser(updated) }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_me_patch_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to update profile" }, 500),
      auth
    );
  }
}

type DeleteMeTxOutcome =
  | {
      ok: true;
      userTimezone: string;
      coupleId: string | null;
      remainingPartnerId: string | null;
      remainingPartnerTimezone: string | null;
    }
  | {
      ok: false;
      status: 403 | 404;
      error: string;
    };

export async function DELETE(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const signals = getRequestSignals(req);

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:auth:me:delete:${auth.userId}`, 5, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_me_delete_ratelimit_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Service temporarily unavailable" }, 503),
      auth
    );
  }

  if (!rl.allowed) {
    return applyRefreshedCookies(
      jsonNoStore(
        { error: "Too many account deletion attempts" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, deleteAccountSchema, 4096);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  try {
    const outcome = await withTransaction<DeleteMeTxOutcome>(async (tx) => {
      const userRes = await tx.query<{
        id: string;
        password_hash: string;
        timezone: string;
      }>(
        `
        SELECT id, password_hash, timezone
        FROM users
        WHERE id = $1
        FOR UPDATE
        `,
        [auth.userId]
      );

      const user = userRes.rows[0];
      if (!user) {
        return { ok: false, status: 404, error: "Account not found" };
      }

      const passwordValid = await verifyPassword(
        user.password_hash,
        parsed.data.password
      );
      if (!passwordValid) {
        await writeAuditLog(
          {
            actorUserId: user.id,
            action: "auth.account.delete_failed",
            target: `user:${user.id}`,
            ipHash: signals.ipHash,
          },
          tx
        );
        return { ok: false, status: 403, error: "Invalid password" };
      }

      const detached = await detachUserFromCouple(tx, user.id);

      await writeAuditLog(
        {
          actorUserId: user.id,
          action: "auth.account.deleted",
          target: `user:${user.id}`,
          ipHash: signals.ipHash,
          metadata: { coupleId: detached.coupleId },
        },
        tx
      );

      await tx.query(`DELETE FROM users WHERE id = $1`, [user.id]);

      return {
        ok: true,
        userTimezone: user.timezone,
        coupleId: detached.coupleId,
        remainingPartnerId: detached.remainingPartnerId,
        remainingPartnerTimezone: detached.remainingPartnerTimezone,
      };
    });

    if (!outcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: outcome.error }, outcome.status),
        auth
      );
    }

    await safeInvalidateTodayCache(
      auth.userId,
      getLocalDateInfo(outcome.userTimezone).localDate
    );
    const affectedCoupleId = outcome.coupleId ?? auth.coupleId;
    if (affectedCoupleId) {
      await safeInvalidateFeedCache(affectedCoupleId);
    }
    if (outcome.remainingPartnerId) {
      await safeInvalidateTodayCache(
        outcome.remainingPartnerId,
        getLocalDateInfo(outcome.remainingPartnerTimezone).localDate
      );
    }

    const res = jsonNoStore({ deleted: true }, 200);
    if (auth.authMethod !== "bearer") {
      clearAuthCookies(res);
    }
    return res;
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "auth_me_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete account" }, 500),
      auth
    );
  }
}
