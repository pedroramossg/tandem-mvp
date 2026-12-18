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
import { getLocalDateInfo, safeInvalidateTodayCache } from "@/lib/streak/engine";

const importExerciseSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    targetSets: z.number().int().min(1).max(20).optional().default(3),
    targetReps: z.string().trim().min(1).max(30).optional().default("8-12"),
    muscleGroup: z.string().trim().min(1).max(60).optional().default("Geral"),
    restSeconds: z.number().int().min(15).max(600).optional().default(90),
  })
  .strict();

const importWorkoutDaySchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    focusMuscles: z
      .array(z.string().trim().min(1).max(60))
      .max(10)
      .optional()
      .default([]),
    exercises: z.array(importExerciseSchema).min(1).max(30),
  })
  .strict();

const scheduleAssignmentSchema = z
  .object({
    dayId: z.string().uuid(),
    dayOfWeek: z.number().int().min(0).max(6).nullable(),
  })
  .strict();

const updateRoutineScheduleSchema = z
  .object({
    assignments: z.array(scheduleAssignmentSchema).min(1).max(14),
  })
  .strict();

interface RoutineFlatRow {
  routine_id: string;
  routine_name: string;
  raw_text: string;
  day_id: string | null;
  day_of_week: number | null;
  day_label: string | null;
  focus_muscles: string[] | null;
  mirrors_day_id: string | null;
  day_sort_order: number | null;
  exercise_id: string | null;
  exercise_name: string | null;
  muscle_group: string | null;
  target_sets: number | null;
  target_reps: string | null;
  rest_seconds: number | null;
  is_open_slot: boolean | null;
  notes: string | null;
}

async function loadActiveRoutinePayload(
  userId: string,
  coupleId: string | null
) {
  const [userRes, routineRes] = await Promise.all([
    query<{ timezone: string | null }>(
      `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    ),
    query<RoutineFlatRow>(
      `
      SELECT
        wr.id AS routine_id,
        wr.name AS routine_name,
        wr.raw_text,
        wd.id AS day_id,
        wd.day_of_week,
        wd.label AS day_label,
        wd.focus_muscles,
        wd.mirrors_day_id,
        wd.sort_order AS day_sort_order,
        we.id AS exercise_id,
        we.name AS exercise_name,
        we.muscle_group,
        we.target_sets,
        we.target_reps,
        we.rest_seconds,
        we.is_open_slot,
        we.notes
      FROM workout_routines wr
      LEFT JOIN workout_days wd ON wd.routine_id = wr.id
      LEFT JOIN workout_exercises we ON we.day_id = COALESCE(wd.mirrors_day_id, wd.id)
      WHERE wr.user_id = $1 AND wr.is_active = true
      ORDER BY wd.sort_order ASC, we.sort_order ASC
      `,
      [userId]
    ),
  ]);

  const dateInfo = getLocalDateInfo(userRes.rows[0]?.timezone);
  const firstRow = routineRes.rows[0];

  const daysMap = new Map<
    string,
    {
      id: string;
      dayOfWeek: number | null;
      label: string;
      focusMuscles: string[];
      mirrorsDayId: string | null;
      sortOrder: number;
      exercises: Array<{
        id: string;
        name: string;
        muscleGroup: string | null;
        targetSets: number;
        targetReps: string;
        restSeconds: number;
        isOpenSlot: boolean;
        notes: string | null;
      }>;
    }
  >();

  for (const row of routineRes.rows) {
    if (!row.day_id) continue;
    let day = daysMap.get(row.day_id);
    if (!day) {
      day = {
        id: row.day_id,
        dayOfWeek: row.day_of_week,
        label: row.day_label ?? "Treino",
        focusMuscles: Array.isArray(row.focus_muscles) ? row.focus_muscles : [],
        mirrorsDayId: row.mirrors_day_id,
        sortOrder: row.day_sort_order ?? 0,
        exercises: [],
      };
      daysMap.set(row.day_id, day);
    }
    if (row.exercise_id) {
      day.exercises.push({
        id: row.exercise_id,
        name: row.exercise_name ?? "",
        muscleGroup: row.muscle_group,
        targetSets: row.target_sets ?? 3,
        targetReps: row.target_reps ?? "8-12",
        restSeconds: row.rest_seconds ?? 90,
        isOpenSlot: Boolean(row.is_open_slot),
        notes: row.notes,
      });
    }
  }

  return {
    localDate: dateInfo.localDate,
    dayOfWeek: dateInfo.dayOfWeek,
    paired: Boolean(coupleId),
    routine: firstRow
      ? {
          id: firstRow.routine_id,
          name: firstRow.routine_name,
          rawText: firstRow.raw_text,
          days: Array.from(daysMap.values()),
        }
      : null,
  };
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;

  try {
    const payload = await loadActiveRoutinePayload(auth.userId, auth.coupleId);
    return applyRefreshedCookies(jsonNoStore(payload, 200), auth);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "workout_routine_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load workout routine" }, 500),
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

  const parsed = await parseJsonBody(req, importWorkoutDaySchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const { title, focusMuscles, exercises } = parsed.data;

  try {
    const result = await withTransaction(async (tx) => {
      const userRes = await tx.query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
      );
      const timezone = userRes.rows[0]?.timezone ?? null;

      const routineRes = await tx.query<{ id: string }>(
        `
        SELECT id
        FROM workout_routines
        WHERE user_id = $1 AND is_active = true
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE
        `,
        [auth.userId]
      );

      let routineId = routineRes.rows[0]?.id;
      if (!routineId) {
        const createdRoutineRes = await tx.query<{ id: string }>(
          `
          INSERT INTO workout_routines (user_id, name, raw_text, is_active)
          VALUES ($1, $2, $3, true)
          RETURNING id
          `,
          [auth.userId, "Minha Rotina", ""]
        );
        routineId = createdRoutineRes.rows[0]?.id;
        if (!routineId) {
          throw new Error("Failed to create workout routine");
        }
      }

      const sortRes = await tx.query<{ next_sort_order: number }>(
        `
        SELECT COALESCE(MAX(sort_order), -1)::int + 1 AS next_sort_order
        FROM workout_days
        WHERE routine_id = $1
        `,
        [routineId]
      );
      const nextSortOrder = Number(sortRes.rows[0]?.next_sort_order ?? 0);

      const dayRes = await tx.query<{ id: string }>(
        `
        INSERT INTO workout_days (
          routine_id,
          day_of_week,
          label,
          focus_muscles,
          sort_order
        )
        VALUES ($1, NULL, $2, $3::text[], $4)
        RETURNING id
        `,
        [routineId, title, focusMuscles, nextSortOrder]
      );
      const dayId = dayRes.rows[0]?.id;
      if (!dayId) {
        throw new Error("Failed to create workout day");
      }

      const names = exercises.map((ex) => ex.name);
      const muscleGroups = exercises.map((ex) => ex.muscleGroup);
      const targetSetsList = exercises.map((ex) => ex.targetSets);
      const targetRepsList = exercises.map((ex) => ex.targetReps);
      const restSecondsList = exercises.map((ex) => ex.restSeconds);
      const sortOrders = exercises.map((_, idx) => idx);

      await tx.query(
        `
        INSERT INTO workout_exercises (
          day_id,
          name,
          muscle_group,
          target_sets,
          target_reps,
          rest_seconds,
          is_open_slot,
          notes,
          sort_order
        )
        SELECT
          $1,
          t.name,
          t.muscle_group,
          t.target_sets,
          t.target_reps,
          t.rest_seconds,
          false,
          NULL,
          t.sort_order
        FROM UNNEST(
          $2::text[],
          $3::text[],
          $4::int[],
          $5::text[],
          $6::int[],
          $7::int[]
        ) AS t(
          name,
          muscle_group,
          target_sets,
          target_reps,
          rest_seconds,
          sort_order
        )
        `,
        [
          dayId,
          names,
          muscleGroups,
          targetSetsList,
          targetRepsList,
          restSecondsList,
          sortOrders,
        ]
      );

      return {
        routineId,
        dayId,
        title,
        exerciseCount: exercises.length,
        timezone,
      };
    });

    const localDate = getLocalDateInfo(result.timezone).localDate;
    await safeInvalidateTodayCache(auth.userId, localDate);

    return applyRefreshedCookies(
      jsonNoStore(
        {
          routineId: result.routineId,
          dayId: result.dayId,
          title: result.title,
          exerciseCount: result.exerciseCount,
        },
        201
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "workout_routine_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to import workout into routine" }, 500),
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
  const parsed = await parseJsonBody(req, updateRoutineScheduleSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const { assignments } = parsed.data;

  try {
    const updated = await withTransaction(async (tx) => {
      const ownedRes = await tx.query<{ id: string }>(
        `
        SELECT wd.id
        FROM workout_days wd
        JOIN workout_routines wr ON wr.id = wd.routine_id
        WHERE wr.user_id = $1 AND wr.is_active = true
        `,
        [auth.userId]
      );
      const ownedDayIds = new Set(ownedRes.rows.map((r) => r.id));

      for (const item of assignments) {
        if (!ownedDayIds.has(item.dayId)) {
          return { invalidDayId: item.dayId };
        }
      }

      for (let i = 0; i < assignments.length; i++) {
        const item = assignments[i];
        await tx.query(
          `
          UPDATE workout_days
          SET day_of_week = $1, sort_order = $2
          WHERE id = $3
          `,
          [item.dayOfWeek, i, item.dayId]
        );
      }

      return { invalidDayId: null };
    });

    if (updated.invalidDayId) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Workout day not found in active routine" }, 404),
        auth
      );
    }

    await safeInvalidateTodayCache(auth.userId);
    const payload = await loadActiveRoutinePayload(auth.userId, auth.coupleId);
    return applyRefreshedCookies(jsonNoStore(payload, 200), auth);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "workout_routine_patch_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to update workout routine schedule" }, 500),
      auth
    );
  }
}

