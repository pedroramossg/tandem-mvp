import type { NextRequest } from "next/server";
import { z } from "zod";
import { query, withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import { normalizeDateString } from "@/lib/streak/engine";
import {
  enforceRouteRateLimit,
  getCouplePartnerId,
  getUserLocalDateContext,
  isoCalendarDateSchema,
  resolveDeleteTargetId,
  roundTo,
  toIsoTimestamp,
  toNullableNumber,
  uuidSchema,
} from "@/lib/tracking/helpers";

const WORKOUT_MODALITIES = ["strength", "cardio", "jiujitsu"] as const;
const COUPLE_WORKOUT_STATUSES = ["active", "completed", "cancelled"] as const;

const createCoupleWorkoutSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    modality: z.enum(WORKOUT_MODALITIES).optional().default("strength"),
    status: z.enum(["active", "completed"]).optional().default("completed"),
    workoutDate: isoCalendarDateSchema.optional(),
    startedAt: z.string().datetime().optional(),
    finishedAt: z.string().datetime().nullable().optional(),
    durationSeconds: z.number().int().min(0).max(43_200).nullable().optional(),
    combinedVolumeKg: z.number().min(0).max(500_000).optional().default(0),
    initiatorSessionId: uuidSchema.nullable().optional(),
    partnerSessionId: uuidSchema.nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

const updateCoupleWorkoutSchema = z
  .object({
    id: uuidSchema,
    title: z.string().trim().min(1).max(120).optional(),
    status: z.enum(COUPLE_WORKOUT_STATUSES).optional(),
    finishedAt: z.string().datetime().nullable().optional(),
    durationSeconds: z.number().int().min(0).max(43_200).nullable().optional(),
    combinedVolumeKg: z.number().min(0).max(500_000).optional(),
    partnerSessionId: uuidSchema.nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

interface CoupleWorkoutRow {
  id: string;
  couple_id: string;
  initiator_user_id: string;
  partner_user_id: string | null;
  modality: (typeof WORKOUT_MODALITIES)[number];
  title: string;
  status: (typeof COUPLE_WORKOUT_STATUSES)[number];
  workout_date: string | Date;
  started_at: string | Date;
  finished_at: string | Date | null;
  duration_seconds: number | null;
  combined_volume_kg: string | number;
  initiator_session_id: string | null;
  partner_session_id: string | null;
  notes: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function serializeCoupleWorkout(row: CoupleWorkoutRow) {
  return {
    id: row.id,
    coupleId: row.couple_id,
    initiatorUserId: row.initiator_user_id,
    partnerUserId: row.partner_user_id,
    modality: row.modality,
    title: row.title,
    status: row.status,
    workoutDate: normalizeDateString(row.workout_date),
    startedAt: toIsoTimestamp(row.started_at),
    finishedAt: row.finished_at ? toIsoTimestamp(row.finished_at) : null,
    durationSeconds: row.duration_seconds,
    combinedVolumeKg: toNullableNumber(row.combined_volume_kg) ?? 0,
    initiatorSessionId: row.initiator_session_id,
    partnerSessionId: row.partner_session_id,
    notes: row.notes,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  if (!auth.coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const rawLimit = new URL(req.url).searchParams.get("limit");
  const limitNum = rawLimit ? Number(rawLimit) : 30;
  if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > 100) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid limit parameter (expected 1..100)" }, 400),
      auth
    );
  }

  try {
    const userContext = await getUserLocalDateContext(auth.userId);
    if (!userContext) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "User not found" }, 404),
        auth
      );
    }

    const { dateInfo } = userContext;
    const monthStart = `${dateInfo.localDate.slice(0, 7)}-01`;

    const [listRes, statsRes] = await Promise.all([
      query<CoupleWorkoutRow>(
        `
        SELECT
          id,
          couple_id,
          initiator_user_id,
          partner_user_id,
          modality,
          title,
          status,
          workout_date::text AS workout_date,
          started_at,
          finished_at,
          duration_seconds,
          combined_volume_kg,
          initiator_session_id,
          partner_session_id,
          notes,
          created_at,
          updated_at
        FROM couple_workouts
        WHERE couple_id = $1
        ORDER BY workout_date DESC, started_at DESC
        LIMIT $2
        `,
        [auth.coupleId, limitNum]
      ),
      query<{
        total_count: number;
        completed_count: number;
        weekly_count: number;
        monthly_count: number;
        total_volume_kg: string | number;
        total_seconds: string | number;
        strength_count: number;
        cardio_count: number;
        jiujitsu_count: number;
      }>(
        `
        SELECT
          COUNT(*)::int AS total_count,
          COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_count,
          COUNT(*) FILTER (WHERE status = 'completed' AND workout_date >= $2::date)::int AS weekly_count,
          COUNT(*) FILTER (WHERE status = 'completed' AND workout_date >= $3::date)::int AS monthly_count,
          COALESCE(SUM(combined_volume_kg) FILTER (WHERE status = 'completed'), 0) AS total_volume_kg,
          COALESCE(SUM(duration_seconds) FILTER (WHERE status = 'completed'), 0) AS total_seconds,
          COUNT(*) FILTER (WHERE status = 'completed' AND modality = 'strength')::int AS strength_count,
          COUNT(*) FILTER (WHERE status = 'completed' AND modality = 'cardio')::int AS cardio_count,
          COUNT(*) FILTER (WHERE status = 'completed' AND modality = 'jiujitsu')::int AS jiujitsu_count
        FROM couple_workouts
        WHERE couple_id = $1
        `,
        [auth.coupleId, dateInfo.weekStartDate, monthStart]
      ),
    ]);

    const s = statsRes.rows[0];
    const modalityCounts = [
      { modality: "strength", count: s?.strength_count ?? 0 },
      { modality: "cardio", count: s?.cardio_count ?? 0 },
      { modality: "jiujitsu", count: s?.jiujitsu_count ?? 0 },
    ].sort((a, b) => b.count - a.count);

    return applyRefreshedCookies(
      jsonNoStore(
        {
          workouts: listRes.rows.map(serializeCoupleWorkout),
          stats: {
            totalCoupleWorkouts: s?.total_count ?? 0,
            completedCount: s?.completed_count ?? 0,
            weeklyCount: s?.weekly_count ?? 0,
            monthlyCount: s?.monthly_count ?? 0,
            totalCombinedVolumeKg: roundTo(
              toNullableNumber(s?.total_volume_kg) ?? 0,
              1
            ),
            totalMinutesTogether: Math.round(
              (toNullableNumber(s?.total_seconds) ?? 0) / 60
            ),
            favoriteModality:
              modalityCounts[0] && modalityCounts[0].count > 0
                ? modalityCounts[0].modality
                : null,
          },
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "couple_workouts_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load couple workouts" }, 500),
      auth
    );
  }
}

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  if (!auth.coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const rlResp = await enforceRouteRateLimit(
    `rl:workouts:couple:${auth.userId}`,
    60,
    900,
    "couple_workouts_post_ratelimit_error",
    "Too many couple workout attempts, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const parsed = await parseJsonBody(req, createCoupleWorkoutSchema, 16_384);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const d = parsed.data;

  try {
    const [userContext, partnerId] = await Promise.all([
      getUserLocalDateContext(auth.userId),
      getCouplePartnerId(auth.coupleId, auth.userId),
    ]);

    if (!userContext) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "User not found" }, 404),
        auth
      );
    }

    const startedAtIso = d.startedAt ?? new Date().toISOString();
    const finishedAtIso =
      d.status === "completed"
        ? d.finishedAt ?? new Date().toISOString()
        : d.finishedAt ?? null;
    const workoutDate = d.workoutDate ?? userContext.dateInfo.localDate;

    const txOutcome = await withTransaction(async (tx) => {
      const sessionIds = [d.initiatorSessionId, d.partnerSessionId].filter(
        (id): id is string => Boolean(id)
      );

      let computedVolumeKg = d.combinedVolumeKg;
      if (sessionIds.length > 0) {
        const sessionCheck = await tx.query<{
          id: string;
          couple_id: string;
          total_volume_kg: string | number;
        }>(
          `
          SELECT id, couple_id, total_volume_kg
          FROM workout_sessions
          WHERE id = ANY($1::uuid[])
          `,
          [sessionIds]
        );

        const validIds = new Set(
          sessionCheck.rows
            .filter((r) => r.couple_id === auth.coupleId)
            .map((r) => r.id)
        );
        if (sessionIds.some((id) => !validIds.has(id))) {
          return { ok: false as const, status: 403 as const, error: "Forbidden session reference" };
        }

        const linkedSum = sessionCheck.rows.reduce(
          (acc, row) => acc + (toNullableNumber(row.total_volume_kg) ?? 0),
          0
        );
        if (computedVolumeKg === 0 && linkedSum > 0) {
          computedVolumeKg = roundTo(linkedSum, 2);
        }
      }

      const inserted = await tx.query<CoupleWorkoutRow>(
        `
        INSERT INTO couple_workouts (
          couple_id,
          initiator_user_id,
          partner_user_id,
          modality,
          title,
          status,
          workout_date,
          started_at,
          finished_at,
          duration_seconds,
          combined_volume_kg,
          initiator_session_id,
          partner_session_id,
          notes
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11, $12, $13, $14)
        RETURNING
          id,
          couple_id,
          initiator_user_id,
          partner_user_id,
          modality,
          title,
          status,
          workout_date::text AS workout_date,
          started_at,
          finished_at,
          duration_seconds,
          combined_volume_kg,
          initiator_session_id,
          partner_session_id,
          notes,
          created_at,
          updated_at
        `,
        [
          auth.coupleId,
          auth.userId,
          partnerId,
          d.modality,
          d.title,
          d.status,
          workoutDate,
          startedAtIso,
          finishedAtIso,
          d.durationSeconds ?? null,
          computedVolumeKg,
          d.initiatorSessionId ?? null,
          d.partnerSessionId ?? null,
          d.notes ?? null,
        ]
      );

      const created = inserted.rows[0];
      if (!created) {
        throw new Error("Failed to insert couple workout");
      }

      if (sessionIds.length > 0) {
        await tx.query(
          `
          UPDATE workout_sessions
          SET
            couple_workout_id = $2,
            trained_with_partner = TRUE,
            partner_user_id = CASE
              WHEN user_id = $3 THEN $4
              ELSE $3
            END
          WHERE id = ANY($1::uuid[])
            AND couple_id = $5
          `,
          [sessionIds, created.id, auth.userId, partnerId, auth.coupleId]
        );
      }

      return { ok: true as const, row: created };
    });

    if (!txOutcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: txOutcome.error }, txOutcome.status),
        auth
      );
    }

    return applyRefreshedCookies(
      jsonNoStore({ workout: serializeCoupleWorkout(txOutcome.row) }, 201),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "couple_workouts_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to record couple workout" }, 500),
      auth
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
  if (!auth.coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const rlResp = await enforceRouteRateLimit(
    `rl:workouts:couple:${auth.userId}`,
    60,
    900,
    "couple_workouts_patch_ratelimit_error",
    "Too many couple workout updates, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const parsed = await parseJsonBody(req, updateCoupleWorkoutSchema, 16_384);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const d = parsed.data;

  try {
    const txOutcome = await withTransaction(async (tx) => {
      const existingRes = await tx.query<CoupleWorkoutRow>(
        `
        SELECT
          id,
          couple_id,
          initiator_user_id,
          partner_user_id,
          modality,
          title,
          status,
          workout_date::text AS workout_date,
          started_at,
          finished_at,
          duration_seconds,
          combined_volume_kg,
          initiator_session_id,
          partner_session_id,
          notes,
          created_at,
          updated_at
        FROM couple_workouts
        WHERE id = $1
        LIMIT 1
        `,
        [d.id]
      );

      const existing = existingRes.rows[0];
      if (!existing) {
        return { ok: false as const, status: 404 as const, error: "Couple workout not found" };
      }

      if (existing.couple_id !== auth.coupleId) {
        return { ok: false as const, status: 403 as const, error: "Forbidden" };
      }

      let nextPartnerSessionId =
        d.partnerSessionId !== undefined
          ? d.partnerSessionId
          : existing.partner_session_id;
      let nextCombinedVolume =
        d.combinedVolumeKg ??
        (toNullableNumber(existing.combined_volume_kg) ?? 0);

      if (d.partnerSessionId) {
        const partnerSessionRes = await tx.query<{
          id: string;
          couple_id: string;
          user_id: string;
          total_volume_kg: string | number;
        }>(
          `
          SELECT id, couple_id, user_id, total_volume_kg
          FROM workout_sessions
          WHERE id = $1
          LIMIT 1
          `,
          [d.partnerSessionId]
        );
        const ps = partnerSessionRes.rows[0];
        if (!ps || ps.couple_id !== auth.coupleId) {
          return {
            ok: false as const,
            status: 403 as const,
            error: "Forbidden partner session reference",
          };
        }

        await tx.query(
          `
          UPDATE workout_sessions
          SET
            couple_workout_id = $2,
            trained_with_partner = TRUE,
            partner_user_id = $3
          WHERE id = $1
          `,
          [ps.id, existing.id, existing.initiator_user_id]
        );

        nextPartnerSessionId = ps.id;
        if (d.combinedVolumeKg === undefined) {
          nextCombinedVolume = roundTo(
            nextCombinedVolume + (toNullableNumber(ps.total_volume_kg) ?? 0),
            2
          );
        }
      }

      const nextStatus = d.status ?? existing.status;
      const nextFinishedAt =
        d.finishedAt !== undefined
          ? d.finishedAt
          : nextStatus === "completed" && !existing.finished_at
          ? new Date().toISOString()
          : existing.finished_at instanceof Date
          ? existing.finished_at.toISOString()
          : existing.finished_at;

      const updatedRes = await tx.query<CoupleWorkoutRow>(
        `
        UPDATE couple_workouts
        SET
          title = $2,
          status = $3,
          finished_at = $4,
          duration_seconds = $5,
          combined_volume_kg = $6,
          partner_session_id = $7,
          notes = $8,
          updated_at = NOW()
        WHERE id = $1
        RETURNING
          id,
          couple_id,
          initiator_user_id,
          partner_user_id,
          modality,
          title,
          status,
          workout_date::text AS workout_date,
          started_at,
          finished_at,
          duration_seconds,
          combined_volume_kg,
          initiator_session_id,
          partner_session_id,
          notes,
          created_at,
          updated_at
        `,
        [
          existing.id,
          d.title ?? existing.title,
          nextStatus,
          nextFinishedAt,
          d.durationSeconds !== undefined
            ? d.durationSeconds
            : existing.duration_seconds,
          nextCombinedVolume,
          nextPartnerSessionId,
          d.notes !== undefined ? d.notes : existing.notes,
        ]
      );

      const updated = updatedRes.rows[0];
      if (!updated) {
        throw new Error("Failed to update couple workout");
      }

      return { ok: true as const, row: updated };
    });

    if (!txOutcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: txOutcome.error }, txOutcome.status),
        auth
      );
    }

    return applyRefreshedCookies(
      jsonNoStore({ workout: serializeCoupleWorkout(txOutcome.row) }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "couple_workouts_patch_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to update couple workout" }, 500),
      auth
    );
  }
}

export async function DELETE(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  if (!auth.coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const rlResp = await enforceRouteRateLimit(
    `rl:workouts:couple:${auth.userId}`,
    60,
    900,
    "couple_workouts_delete_ratelimit_error",
    "Too many couple workout delete attempts, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const resolvedTarget = await resolveDeleteTargetId(
    req,
    auth,
    "Valid couple workout id is required"
  );
  if (!resolvedTarget.ok) return resolvedTarget.response;
  const targetId = resolvedTarget.id;

  try {
    const outcome = await withTransaction(async (tx) => {
      const existingRes = await tx.query<{ id: string; couple_id: string }>(
        `SELECT id, couple_id FROM couple_workouts WHERE id = $1 LIMIT 1`,
        [targetId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        return { ok: false as const, status: 404 as const, error: "Couple workout not found" };
      }
      if (existing.couple_id !== auth.coupleId) {
        return { ok: false as const, status: 403 as const, error: "Forbidden" };
      }

      await tx.query(
        `
        UPDATE workout_sessions
        SET couple_workout_id = NULL, trained_with_partner = FALSE, partner_user_id = NULL
        WHERE couple_workout_id = $1
        `,
        [targetId]
      );

      await tx.query(`DELETE FROM couple_workouts WHERE id = $1`, [targetId]);
      return { ok: true as const };
    });

    if (!outcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: outcome.error }, outcome.status),
        auth
      );
    }

    return applyRefreshedCookies(
      jsonNoStore({ deletedId: targetId }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "couple_workouts_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete couple workout" }, 500),
      auth
    );
  }
}
