import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query, withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import { getRequestSignals } from "@/lib/security/session";
import {
  applyAtomicStreakCheckIn,
  computeWorkoutVolumeKg,
  evaluateUserDayCompletion,
  getLocalDateInfo,
  safeInvalidateTodayCache,
  validateCouplePhotoUrl,
  type AtomicStreakCheckInResult,
  type EvaluatedDayCompletion,
} from "@/lib/streak/engine";
import {
  safeEnqueueFeedPostPush,
  safeInvalidateFeedCache,
} from "@/lib/social/feed-helpers";
import { enqueuePushNotification } from "@/lib/push/queue";
import {
  buildBjjWorkoutSnapshot,
  loadUserBjjGraduation,
  type BjjWorkoutProgressSnapshot,
} from "@/lib/workouts/bjj-graduation";
import {
  normalizeWorkoutModality,
  parseSessionDetails,
} from "@/lib/workouts/modalities";
import type { WorkoutModality, WorkoutSessionDetails } from "@/lib/types/app";

const getSessionsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(20).optional().default(10),
    exercises: z.string().trim().max(1000).optional(),
  })
  .strict();

const workoutSetInputSchema = z
  .object({
    exerciseId: z.string().uuid().nullable().optional(),
    exerciseName: z.string().trim().min(1).max(120),
    setNumber: z.number().int().min(1).max(50),
    isWarmup: z.boolean().optional().default(false),
    weightKg: z.number().min(0).max(1500),
    reps: z.number().int().min(0).max(500),
    completed: z.boolean().optional().default(true),
  })
  .strict();

const workoutDetailsInputSchema = z
  .object({
    // Cardio fields
    activity: z.string().trim().min(1).max(60).optional(),
    distanceKm: z.number().min(0).max(500).nullable().optional(),
    caloriesKcal: z.number().min(0).max(10_000).nullable().optional(),
    avgHeartRateZone: z.enum(["Z1", "Z2", "Z3", "Z4", "Z5"]).nullable().optional(),
    inclineOrLevel: z.string().trim().max(40).nullable().optional(),
    // Jiu-Jitsu fields
    style: z.enum(["gi", "nogi"]).optional(),
    sessionType: z.enum(["technique_spar", "sparring", "drills", "open_mat"]).optional(),
    focus: z.string().trim().max(120).nullable().optional(),
    rounds: z.number().int().min(0).max(100).nullable().optional(),
    roundMinutes: z.number().min(0).max(60).nullable().optional(),
    restMinutes: z.number().min(0).max(30).nullable().optional(),
    submissions: z.number().int().min(0).max(200).nullable().optional(),
    // Shared
    rpe: z.number().min(1).max(10).nullable().optional(),
  })
  .strict()
  .optional()
  .nullable();

const createWorkoutSessionSchema = z
  .object({
    dayId: z.string().uuid().nullable().optional(),
    modality: z.enum(["strength", "cardio", "jiujitsu"]).optional().default("strength"),
    details: workoutDetailsInputSchema,
    title: z.string().trim().min(1).max(120),
    startedAt: z.string().datetime().optional(),
    finishedAt: z.string().datetime().optional(),
    durationSeconds: z.number().int().min(0).max(43_200).nullable().optional(),
    photoUrl: z.string().trim().min(1).max(300).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    shareToFeed: z.boolean().optional().default(false),
    caption: z.string().trim().max(500).nullable().optional(),
    withPartner: z.boolean().optional().default(false),
    coupleWorkoutId: z.string().uuid().nullable().optional(),
    sets: z.array(workoutSetInputSchema).max(200).optional().default([]),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.modality === "strength" && data.sets.length < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sets"],
        message: "Strength workouts require at least one set",
      });
    }
  });

interface SessionBatchRow {
  session_id: string;
  day_id: string | null;
  modality?: string | null;
  details_json?: unknown;
  title: string;
  started_at: string | Date;
  finished_at: string | Date | null;
  duration_seconds: number | null;
  total_volume_kg: string | number;
  photo_url: string | null;
  notes: string | null;
  sets: Array<{
    id: string;
    exerciseId: string | null;
    exerciseName: string;
    setNumber: number;
    isWarmup: boolean;
    weightKg: number | string;
    reps: number;
    completed: boolean;
  }>;
  previous_sets: Array<{
    exerciseName: string;
    setNumber: number;
    weightKg: number | string;
    reps: number;
    sessionStartedAt: string | Date;
  }>;
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const sp = new URL(req.url).searchParams;
  const rawParams: Record<string, string> = {};
  for (const key of ["limit", "exercises"]) {
    const val = sp.get(key);
    if (val !== null && val !== "") {
      rawParams[key] = val;
    }
  }

  const parsed = getSessionsQuerySchema.safeParse(rawParams);
  if (!parsed.success) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid workout session query parameters" }, 400),
      auth
    );
  }

  const exerciseFilter = parsed.data.exercises
    ? parsed.data.exercises
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 40)
    : null;

  try {
    // Single batch CTE query: recent sessions + their sets + most recent previous working sets (zero N+1).
    const res = await query<SessionBatchRow>(
      `
      WITH recent_sessions AS (
        SELECT
          ws.id,
          ws.day_id,
          ws.modality,
          ws.details_json,
          ws.title,
          ws.started_at,
          ws.finished_at,
          ws.duration_seconds,
          ws.total_volume_kg,
          ws.photo_url,
          ws.notes
        FROM workout_sessions ws
        WHERE ws.user_id = $1
        ORDER BY ws.started_at DESC
        LIMIT $2
      ),
      latest_session_per_exercise AS (
        SELECT DISTINCT ON (LOWER(wset.exercise_name))
          LOWER(wset.exercise_name) AS exercise_key,
          ws.id AS session_id,
          ws.started_at AS session_started_at
        FROM workout_sets wset
        INNER JOIN workout_sessions ws ON ws.id = wset.session_id
        WHERE ws.user_id = $1
          AND ws.finished_at IS NOT NULL
          AND wset.completed = true
          AND wset.is_warmup = false
          AND ($3::text[] IS NULL OR LOWER(wset.exercise_name) = ANY($3::text[]))
        ORDER BY LOWER(wset.exercise_name), ws.started_at DESC
      ),
      latest_exercise_sets AS (
        SELECT
          wset.exercise_name,
          wset.set_number,
          wset.weight_kg,
          wset.reps,
          lse.session_started_at
        FROM latest_session_per_exercise lse
        INNER JOIN workout_sets wset
          ON wset.session_id = lse.session_id
         AND LOWER(wset.exercise_name) = lse.exercise_key
        WHERE wset.completed = true
          AND wset.is_warmup = false
      )
      SELECT
        rs.id AS session_id,
        rs.day_id,
        rs.modality,
        rs.details_json,
        rs.title,
        rs.started_at,
        rs.finished_at,
        rs.duration_seconds,
        rs.total_volume_kg,
        rs.photo_url,
        rs.notes,
        COALESCE(
          (
            SELECT json_agg(
              json_build_object(
                'id', s.id,
                'exerciseId', s.exercise_id,
                'exerciseName', s.exercise_name,
                'setNumber', s.set_number,
                'isWarmup', s.is_warmup,
                'weightKg', s.weight_kg,
                'reps', s.reps,
                'completed', s.completed
              )
              ORDER BY s.exercise_name ASC, s.set_number ASC
            )
            FROM workout_sets s
            WHERE s.session_id = rs.id
          ),
          '[]'::json
        ) AS sets,
        CASE
          WHEN ROW_NUMBER() OVER (ORDER BY rs.started_at DESC) = 1 THEN COALESCE(
            (
              SELECT json_agg(
                json_build_object(
                  'exerciseName', les.exercise_name,
                  'setNumber', les.set_number,
                  'weightKg', les.weight_kg,
                  'reps', les.reps,
                  'sessionStartedAt', les.session_started_at
                )
                ORDER BY les.exercise_name ASC, les.set_number ASC
              )
              FROM latest_exercise_sets les
            ),
            '[]'::json
          )
          ELSE '[]'::json
        END AS previous_sets
      FROM recent_sessions rs
      ORDER BY rs.started_at DESC
      `,
      [
        auth.userId,
        parsed.data.limit,
        exerciseFilter && exerciseFilter.length > 0 ? exerciseFilter : null,
      ]
    );

    const previousByExercise: Record<
      string,
      Array<{
        exerciseName: string;
        setNumber: number;
        weightKg: number;
        reps: number;
        sessionStartedAt: string;
      }>
    > = {};

    const firstRowPrev = res.rows[0]?.previous_sets ?? [];
    for (const prev of firstRowPrev) {
      const key = prev.exerciseName.trim().toLowerCase();
      if (!previousByExercise[key]) {
        previousByExercise[key] = [];
      }
      previousByExercise[key].push({
        exerciseName: prev.exerciseName,
        setNumber: prev.setNumber,
        weightKg: Number(prev.weightKg),
        reps: prev.reps,
        sessionStartedAt:
          prev.sessionStartedAt instanceof Date
            ? prev.sessionStartedAt.toISOString()
            : String(prev.sessionStartedAt),
      });
    }

    const sessions = res.rows.map((row) => {
      const modality = normalizeWorkoutModality(row.modality);
      return {
        id: row.session_id,
        dayId: row.day_id,
        modality,
        details: parseSessionDetails(modality, row.details_json),
        title: row.title,
        startedAt:
          row.started_at instanceof Date
            ? row.started_at.toISOString()
            : String(row.started_at),
        finishedAt: row.finished_at
          ? row.finished_at instanceof Date
            ? row.finished_at.toISOString()
            : String(row.finished_at)
          : null,
        durationSeconds: row.duration_seconds,
        totalVolumeKg: Number(row.total_volume_kg),
        photoUrl: row.photo_url,
        notes: row.notes,
        sets: (row.sets ?? []).map((s) => ({
          id: s.id,
          exerciseId: s.exerciseId,
          exerciseName: s.exerciseName,
          setNumber: s.setNumber,
          isWarmup: Boolean(s.isWarmup),
          weightKg: Number(s.weightKg),
          reps: s.reps,
          completed: Boolean(s.completed),
        })),
      };
    });

    return applyRefreshedCookies(
      jsonNoStore({ sessions, previousByExercise }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "workout_sessions_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load workout sessions" }, 500),
      auth
    );
  }
}

interface PersistedSessionRow {
  id: string;
  day_id: string | null;
  modality?: string | null;
  details_json?: unknown;
  title: string;
  started_at: string | Date;
  finished_at: string | Date;
  duration_seconds: number | null;
  total_volume_kg: string | number;
  photo_url: string | null;
  notes: string | null;
}

interface PersistedSetRow {
  id: string;
  exercise_id: string | null;
  exercise_name: string;
  set_number: number;
  is_warmup: boolean;
  weight_kg: string | number;
  reps: number;
  completed: boolean;
  completed_at: string | Date | null;
}

type PostSessionOutcome =
  | {
      ok: true;
      session: {
        id: string;
        dayId: string | null;
        modality: WorkoutModality;
        details: WorkoutSessionDetails;
        title: string;
        startedAt: string;
        finishedAt: string;
        durationSeconds: number | null;
        totalVolumeKg: number;
        photoUrl: string | null;
        notes: string | null;
      };
      sets: Array<{
        id: string;
        exerciseId: string | null;
        exerciseName: string;
        setNumber: number;
        isWarmup: boolean;
        weightKg: number;
        reps: number;
        completed: boolean;
        completedAt: string | null;
      }>;
      localDate: string;
      timezone: string;
      completion: EvaluatedDayCompletion;
      streak: AtomicStreakCheckInResult | null;
      partnerCacheTarget: {
        partnerId: string;
        partnerLocalDate: string;
      } | null;
      feedNotification: {
        postId: string;
        partnerId: string | null;
        authorName: string;
        preview: string;
      } | null;
    }
  | {
      ok: false;
      status: 400 | 403 | 404;
      error: string;
    };

export async function POST(req: NextRequest) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req, { requirePaired: true });
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const coupleId = auth.coupleId;
  if (!coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const signals = getRequestSignals(req);

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:workout:session:${auth.userId}`, 60, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "workout_session_ratelimit_error",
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
        { error: "Too many workout session submissions, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, createWorkoutSessionSchema, 65_536);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const photoCheck = validateCouplePhotoUrl(parsed.data.photoUrl, coupleId);
  if (!photoCheck.ok) {
    if (photoCheck.status === 403) {
      await writeAuditLog({
        actorUserId: auth.userId,
        action: "workout.session.forbidden_photo",
        target: "api/workouts/sessions",
        ipHash: signals.ipHash,
      });
    }
    return applyRefreshedCookies(
      jsonNoStore({ error: photoCheck.error }, photoCheck.status),
      auth
    );
  }

  const finishedAtDate = parsed.data.finishedAt
    ? new Date(parsed.data.finishedAt)
    : new Date();
  const startedAtDate = parsed.data.startedAt
    ? new Date(parsed.data.startedAt)
    : new Date(
        finishedAtDate.getTime() - (parsed.data.durationSeconds ?? 0) * 1000
      );

  if (finishedAtDate.getTime() < startedAtDate.getTime()) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "finishedAt cannot precede startedAt" }, 400),
      auth
    );
  }

  const durationSeconds =
    parsed.data.durationSeconds ??
    Math.max(
      0,
      Math.round((finishedAtDate.getTime() - startedAtDate.getTime()) / 1000)
    );
  const modality: WorkoutModality = parsed.data.modality ?? "strength";
  const sets = parsed.data.sets ?? [];
  const totalVolumeKg = computeWorkoutVolumeKg(sets);
  const normalizedDetails = parseSessionDetails(modality, parsed.data.details);

  try {
    const outcome = await withTransaction<PostSessionOutcome>(async (tx) => {
      const userRes = await tx.query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
      );
      const userTz = userRes.rows[0]?.timezone ?? null;
      const todayInfo = getLocalDateInfo(userTz);
      const sessionDateInfo = getLocalDateInfo(userTz, finishedAtDate);

      if (parsed.data.dayId) {
        const dayRes = await tx.query<{ id: string; user_id: string }>(
          `
          SELECT wd.id, wr.user_id
          FROM workout_days wd
          INNER JOIN workout_routines wr ON wr.id = wd.routine_id
          WHERE wd.id = $1
          LIMIT 1
          `,
          [parsed.data.dayId]
        );
        const dayRow = dayRes.rows[0];
        if (!dayRow) {
          return { ok: false, status: 404, error: "Workout day not found" };
        }
        if (dayRow.user_id !== auth.userId) {
          await writeAuditLog(
            {
              actorUserId: auth.userId,
              action: "workout.session.day_idor_attempt",
              target: `workout_day:${parsed.data.dayId}`,
              ipHash: signals.ipHash,
            },
            tx
          );
          return { ok: false, status: 403, error: "Forbidden" };
        }
      }

      const referencedExerciseIds = Array.from(
        new Set(
          sets
            .map((s) => s.exerciseId)
            .filter((id): id is string => Boolean(id))
        )
      );

      if (referencedExerciseIds.length > 0) {
        const exRes = await tx.query<{ id: string; user_id: string }>(
          `
          SELECT we.id, wr.user_id
          FROM workout_exercises we
          INNER JOIN workout_days wd ON wd.id = we.day_id
          INNER JOIN workout_routines wr ON wr.id = wd.routine_id
          WHERE we.id = ANY($1::uuid[])
          `,
          [referencedExerciseIds]
        );

        const ownershipById = new Map<string, string>();
        for (const row of exRes.rows) {
          ownershipById.set(row.id, row.user_id);
        }

        for (const exId of referencedExerciseIds) {
          const ownerId = ownershipById.get(exId);
          if (!ownerId) {
            return {
              ok: false,
              status: 404,
              error: "Workout exercise not found",
            };
          }
          if (ownerId !== auth.userId) {
            await writeAuditLog(
              {
                actorUserId: auth.userId,
                action: "workout.session.exercise_idor_attempt",
                target: `workout_exercise:${exId}`,
                ipHash: signals.ipHash,
              },
              tx
            );
            return { ok: false, status: 403, error: "Forbidden" };
          }
        }
      }

      const insertedSession = await tx.query<PersistedSessionRow>(
        `
        INSERT INTO workout_sessions (
          user_id,
          couple_id,
          day_id,
          title,
          started_at,
          finished_at,
          duration_seconds,
          total_volume_kg,
          photo_url,
          notes,
          modality,
          details_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
        RETURNING
          id,
          day_id,
          modality,
          details_json,
          title,
          started_at,
          finished_at,
          duration_seconds,
          total_volume_kg,
          photo_url,
          notes
        `,
        [
          auth.userId,
          coupleId,
          parsed.data.dayId ?? null,
          parsed.data.title,
          startedAtDate.toISOString(),
          finishedAtDate.toISOString(),
          durationSeconds,
          totalVolumeKg,
          photoCheck.value,
          parsed.data.notes ?? null,
          modality,
          JSON.stringify(normalizedDetails),
        ]
      );

      const sessionRow = insertedSession.rows[0];
      if (!sessionRow) {
        throw new Error("Failed to persist workout session");
      }

      let insertedSetsRows: PersistedSetRow[] = [];
      if (sets.length > 0) {
        const exerciseIds = sets.map((s) => s.exerciseId ?? null);
        const exerciseNames = sets.map((s) => s.exerciseName);
        const setNumbers = sets.map((s) => s.setNumber);
        const warmups = sets.map((s) => s.isWarmup ?? false);
        const weights = sets.map((s) => s.weightKg);
        const repsList = sets.map((s) => s.reps);
        const completedFlags = sets.map((s) => s.completed ?? true);

        const insertedSets = await tx.query<PersistedSetRow>(
          `
          INSERT INTO workout_sets (
            session_id,
            exercise_id,
            exercise_name,
            set_number,
            is_warmup,
            weight_kg,
            reps,
            completed,
            completed_at
          )
          SELECT
            $1,
            t.exercise_id,
            t.exercise_name,
            t.set_number,
            t.is_warmup,
            t.weight_kg,
            t.reps,
            t.completed,
            CASE WHEN t.completed THEN $2::timestamptz ELSE NULL END
          FROM UNNEST(
            $3::uuid[],
            $4::text[],
            $5::int[],
            $6::boolean[],
            $7::numeric[],
            $8::int[],
            $9::boolean[]
          ) AS t(
            exercise_id,
            exercise_name,
            set_number,
            is_warmup,
            weight_kg,
            reps,
            completed
          )
          RETURNING
            id,
            exercise_id,
            exercise_name,
            set_number,
            is_warmup,
            weight_kg,
            reps,
            completed,
            completed_at
          `,
          [
            sessionRow.id,
            finishedAtDate.toISOString(),
            exerciseIds,
            exerciseNames,
            setNumbers,
            warmups,
            weights,
            repsList,
            completedFlags,
          ]
        );
        insertedSetsRows = insertedSets.rows;
      }

      let linkedCoupleWorkoutId: string | null = null;
      let trainedWithPartner = false;
      if (parsed.data.withPartner || parsed.data.coupleWorkoutId) {
        const coupleRes = await tx.query<{
          partner_a_id: string;
          partner_b_id: string | null;
        }>(
          `
          SELECT partner_a_id, partner_b_id
          FROM couples
          WHERE id = $1
            AND (partner_a_id = $2 OR partner_b_id = $2)
          LIMIT 1
          `,
          [coupleId, auth.userId]
        );
        const cRow = coupleRes.rows[0];
        const partnerUserId = cRow
          ? cRow.partner_a_id === auth.userId
            ? cRow.partner_b_id
            : cRow.partner_a_id
          : null;

        if (parsed.data.coupleWorkoutId) {
          const cwRes = await tx.query<{ id: string; couple_id: string }>(
            `SELECT id, couple_id FROM couple_workouts WHERE id = $1 LIMIT 1`,
            [parsed.data.coupleWorkoutId]
          );
          const cw = cwRes.rows[0];
          if (!cw || cw.couple_id !== coupleId) {
            return { ok: false, status: 403, error: "Forbidden" };
          }
          await tx.query(
            `
            UPDATE couple_workouts
            SET
              partner_session_id = COALESCE(partner_session_id, $2),
              combined_volume_kg = combined_volume_kg + $3,
              status = 'completed',
              finished_at = COALESCE(finished_at, $4),
              updated_at = NOW()
            WHERE id = $1
            `,
            [cw.id, sessionRow.id, totalVolumeKg, finishedAtDate.toISOString()]
          );
          linkedCoupleWorkoutId = cw.id;
          trainedWithPartner = true;
        } else {
          const cwInsert = await tx.query<{ id: string }>(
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
              notes
            )
            VALUES ($1, $2, $3, $4, $5, 'completed', $6::date, $7, $8, $9, $10, $11, $12)
            RETURNING id
            `,
            [
              coupleId,
              auth.userId,
              partnerUserId,
              modality,
              parsed.data.title,
              todayInfo.localDate,
              startedAtDate.toISOString(),
              finishedAtDate.toISOString(),
              durationSeconds,
              totalVolumeKg,
              sessionRow.id,
              parsed.data.notes ?? null,
            ]
          );
          linkedCoupleWorkoutId = cwInsert.rows[0]?.id ?? null;
          trainedWithPartner = true;
        }

        if (linkedCoupleWorkoutId) {
          await tx.query(
            `
            UPDATE workout_sessions
            SET
              couple_workout_id = $2,
              trained_with_partner = TRUE,
              partner_user_id = $3
            WHERE id = $1
            `,
            [sessionRow.id, linkedCoupleWorkoutId, partnerUserId]
          );
        }
      }

      let pendingFeedPost: {
        postId: string;
        partnerId: string | null;
        authorName: string;
        preview: string;
      } | null = null;

      if (parsed.data.shareToFeed) {
        const feedCaption =
          parsed.data.caption ?? `${parsed.data.title} finalizado`;

        const exercisesMap = new Map<
          string,
          { name: string; setsCount: number; bestWeightKg: number; totalReps: number }
        >();
        for (const s of sets) {
          if (s.completed === false) continue;
          const trimmedName = s.exerciseName.trim();
          if (!trimmedName) continue;
          const key = trimmedName.toLowerCase();
          const existingEx = exercisesMap.get(key);
          const weight = Number.isFinite(s.weightKg) && s.weightKg > 0 ? s.weightKg : 0;
          const reps = Number.isFinite(s.reps) && s.reps > 0 ? s.reps : 0;
          if (existingEx) {
            existingEx.setsCount += 1;
            if (weight > existingEx.bestWeightKg) {
              existingEx.bestWeightKg = weight;
            }
            existingEx.totalReps += reps;
          } else if (exercisesMap.size < 25) {
            exercisesMap.set(key, {
              name: trimmedName,
              setsCount: 1,
              bestWeightKg: weight,
              totalReps: reps,
            });
          }
        }
        const exercises = Array.from(exercisesMap.values());

        const feedRes = await tx.query<{ id: string }>(
          `
          INSERT INTO feed_posts (
            couple_id,
            author_id,
            post_type,
            ref_id,
            caption,
            media_url,
            metadata_json
          )
          VALUES ($1, $2, 'workout', $3, $4, $5, $6::jsonb)
          RETURNING id
          `,
          [
            coupleId,
            auth.userId,
            sessionRow.id,
            feedCaption,
            photoCheck.value,
            JSON.stringify({
              title: parsed.data.title,
              durationSeconds,
              totalVolumeKg,
              setsCount: sets.filter((s) => s.completed ?? true).length,
              modality,
              details: normalizedDetails,
              exercises,
              withPartner: trainedWithPartner,
              coupleWorkoutId: linkedCoupleWorkoutId,
              notes: parsed.data.notes ?? null,
            }),
          ]
        );

        const authorRes = await tx.query<{
          display_name: string;
          partner_id: string | null;
        }>(
          `
          SELECT
            u.display_name,
            CASE
              WHEN c.partner_a_id = $1 THEN c.partner_b_id
              ELSE c.partner_a_id
            END AS partner_id
          FROM users u
          INNER JOIN couples c
            ON c.id = $2
           AND (c.partner_a_id = u.id OR c.partner_b_id = u.id)
          WHERE u.id = $1
          LIMIT 1
          `,
          [auth.userId, coupleId]
        );

        pendingFeedPost = {
          postId: feedRes.rows[0]?.id ?? sessionRow.id,
          partnerId: authorRes.rows[0]?.partner_id ?? null,
          authorName: authorRes.rows[0]?.display_name ?? "Seu par",
          preview: feedCaption,
        };
      }

      const completion = await evaluateUserDayCompletion(
        tx,
        auth.userId,
        todayInfo
      );

      let streak: AtomicStreakCheckInResult | null = null;
      if (
        completion.completed &&
        sessionDateInfo.localDate === todayInfo.localDate
      ) {
        streak = await applyAtomicStreakCheckIn(tx, {
          userId: auth.userId,
          coupleId,
          localDate: todayInfo.localDate,
        });
      }

      let partnerId = streak?.partnerId ?? null;
      let partnerLocalDate = streak?.partnerLocalDate ?? null;

      if (!partnerId || !partnerLocalDate) {
        const partnerRes = await tx.query<{
          partner_id: string | null;
          partner_timezone: string | null;
        }>(
          `
          SELECT
            pu.id AS partner_id,
            pu.timezone AS partner_timezone
          FROM couples c
          LEFT JOIN users pu
            ON pu.id = CASE WHEN c.partner_a_id = $1 THEN c.partner_b_id ELSE c.partner_a_id END
          WHERE c.id = $2
          LIMIT 1
          `,
          [auth.userId, coupleId]
        );
        const pRow = partnerRes.rows[0];
        if (pRow?.partner_id) {
          partnerId = pRow.partner_id;
          partnerLocalDate = getLocalDateInfo(pRow.partner_timezone).localDate;
        }
      }

      if (pendingFeedPost && !pendingFeedPost.partnerId && partnerId) {
        pendingFeedPost.partnerId = partnerId;
      }

      const persistedModality = normalizeWorkoutModality(
        sessionRow.modality ?? modality
      );
      const persistedDetails = parseSessionDetails(
        persistedModality,
        sessionRow.details_json ?? normalizedDetails
      );

      return {
        ok: true,
        session: {
          id: sessionRow.id,
          dayId: sessionRow.day_id,
          modality: persistedModality,
          details: persistedDetails,
          title: sessionRow.title,
          startedAt:
            sessionRow.started_at instanceof Date
              ? sessionRow.started_at.toISOString()
              : String(sessionRow.started_at),
          finishedAt:
            sessionRow.finished_at instanceof Date
              ? sessionRow.finished_at.toISOString()
              : String(sessionRow.finished_at),
          durationSeconds: sessionRow.duration_seconds,
          totalVolumeKg: Number(sessionRow.total_volume_kg),
          photoUrl: sessionRow.photo_url,
          notes: sessionRow.notes,
          ...(trainedWithPartner
            ? {
                withPartner: true,
                coupleWorkoutId: linkedCoupleWorkoutId,
              }
            : {}),
        },
        sets: insertedSetsRows.map((s) => ({
          id: s.id,
          exerciseId: s.exercise_id,
          exerciseName: s.exercise_name,
          setNumber: s.set_number,
          isWarmup: Boolean(s.is_warmup),
          weightKg: Number(s.weight_kg),
          reps: s.reps,
          completed: Boolean(s.completed),
          completedAt: s.completed_at
            ? s.completed_at instanceof Date
              ? s.completed_at.toISOString()
              : String(s.completed_at)
            : null,
        })),
        localDate: todayInfo.localDate,
        timezone: todayInfo.timezone,
        completion,
        streak,
        partnerCacheTarget:
          partnerId && partnerLocalDate
            ? { partnerId, partnerLocalDate }
            : null,
        feedNotification: pendingFeedPost,
      };
    });

    if (!outcome.ok) {
      return applyRefreshedCookies(
        jsonNoStore({ error: outcome.error }, outcome.status),
        auth
      );
    }

    await safeInvalidateTodayCache(auth.userId, outcome.localDate);
    if (parsed.data.shareToFeed) {
      await safeInvalidateFeedCache(coupleId);
    }
    if (outcome.feedNotification?.partnerId) {
      await safeEnqueueFeedPostPush({
        partnerId: outcome.feedNotification.partnerId,
        coupleId,
        postId: outcome.feedNotification.postId,
        authorId: auth.userId,
        authorName: outcome.feedNotification.authorName,
        postType: "workout",
        preview: outcome.feedNotification.preview,
      });
    }
    if (outcome.partnerCacheTarget) {
      await safeInvalidateTodayCache(
        outcome.partnerCacheTarget.partnerId,
        outcome.partnerCacheTarget.partnerLocalDate
      );
    }

    let bjjGraduation: BjjWorkoutProgressSnapshot | null = null;
    if (outcome.session.modality === "jiujitsu") {
      try {
        const bjjPayload = await loadUserBjjGraduation(
          { query },
          auth.userId,
          outcome.timezone
        );
        bjjGraduation = buildBjjWorkoutSnapshot(bjjPayload);

        if (bjjPayload.configured && bjjPayload.profile.remindersEnabled) {
          const p = bjjPayload.progress;
          let milestoneCopy: { headline: string; body: string } | null = null;

          if (p.isReadyForPromotion) {
            milestoneCopy = {
              headline: `Pronto para o ${p.nextMilestoneLabel}!`,
              body: `Você atingiu ${p.classesInCurrentDegree}/${p.targetClassesInDegree} aulas e ${p.daysInCurrentDegree}/${p.minDaysInDegree} dias no grau.`,
            };
          } else if (
            p.classesRemainingThisWeek === 0 &&
            p.classesThisWeek === p.minClassesPerValidWeek
          ) {
            milestoneCopy = {
              headline: "Semana válida no tatame fechada!",
              body: `${p.validWeeksCount}/${p.targetValidWeeks} semanas válidas · ${p.classesInCurrentDegree}/${p.targetClassesInDegree} aulas rumo ao ${p.nextMilestoneLabel}.`,
            };
          } else if (
            p.classesInCurrentDegree > 0 &&
            (p.classesInCurrentDegree === Math.ceil(p.targetClassesInDegree * 0.5) ||
              p.classesInCurrentDegree === Math.ceil(p.targetClassesInDegree * 0.8))
          ) {
            milestoneCopy = {
              headline: `Evolução no tatame (${p.classesProgressPct}%)`,
              body: `${p.classesInCurrentDegree}/${p.targetClassesInDegree} aulas concluídas · faltam ${p.classesRemaining} para o ${p.nextMilestoneLabel}.`,
            };
          }

          if (milestoneCopy) {
            await enqueuePushNotification({
              type: "bjj_graduation_milestone",
              userId: auth.userId,
              localDate: outcome.localDate,
              headline: milestoneCopy.headline,
              body: milestoneCopy.body,
            });
          }
        }
      } catch {
        bjjGraduation = null;
      }
    }

    return applyRefreshedCookies(
      jsonNoStore(
        {
          session: outcome.session,
          sets: outcome.sets,
          completion: outcome.completion,
          streak: outcome.streak,
          ...(bjjGraduation ? { bjjGraduation } : {}),
        },
        201
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "workout_session_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to save workout session" }, 500),
      auth
    );
  }
}
