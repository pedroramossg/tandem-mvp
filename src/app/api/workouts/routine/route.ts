import type { NextRequest } from "next/server";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { redactSensitive } from "@/lib/security/logger";
import { getLocalDateInfo } from "@/lib/streak/engine";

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

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;

  try {
    const [userRes, routineRes] = await Promise.all([
      query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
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
        [auth.userId]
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

    return applyRefreshedCookies(
      jsonNoStore(
        {
          localDate: dateInfo.localDate,
          dayOfWeek: dateInfo.dayOfWeek,
          paired: Boolean(auth.coupleId),
          routine: firstRow
            ? {
                id: firstRow.routine_id,
                name: firstRow.routine_name,
                rawText: firstRow.raw_text,
                days: Array.from(daysMap.values()),
              }
            : null,
        },
        200
      ),
      auth
    );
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

