import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  jsonNoStore,
  type AuthContext,
} from "@/lib/security/auth-guard";
import { parseJsonBody } from "@/lib/security/schemas";
import { redactSensitive } from "@/lib/security/logger";
import { getLocalDateInfo } from "@/lib/streak/engine";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidIsoCalendarDate(dateStr: string): boolean {
  if (!ISO_DATE_RE.test(dateStr)) return false;
  const parsed = new Date(`${dateStr}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateStr;
}

export const isoCalendarDateSchema = z
  .string()
  .trim()
  .refine(isValidIsoCalendarDate, "Invalid calendar date (expected YYYY-MM-DD)");

export const uuidSchema = z.string().trim().regex(UUID_RE, "Invalid UUID");

export function toIsoTimestamp(value: string | Date): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value);
}

export function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

export function roundTo(value: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Checks Redis rate limiting consistently across tracking endpoints, failing
 * closed with 503 when Redis is unavailable.
 */
export async function enforceRouteRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  logType: string,
  tooManyMessage: string,
  auth: AuthContext
): Promise<NextResponse | null> {
  try {
    const rl = await checkRateLimit(key, limit, windowSeconds);
    if (!rl.allowed) {
      return applyRefreshedCookies(
        jsonNoStore(
          { error: tooManyMessage },
          429,
          { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
        ),
        auth
      );
    }
    return null;
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: logType,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Service temporarily unavailable" }, 503),
      auth
    );
  }
}

export async function getUserLocalDateContext(userId: string) {
  const userRes = await query<{
    timezone: string | null;
    height_cm?: string | number | null;
    target_weight_kg?: string | number | null;
  }>(
    `
    SELECT timezone, height_cm, target_weight_kg
    FROM users
    WHERE id = $1
    LIMIT 1
    `,
    [userId]
  );

  const row = userRes.rows[0];
  if (!row) return null;

  return {
    dateInfo: getLocalDateInfo(row.timezone),
    heightCm: toNullableNumber(row.height_cm),
    targetWeightKg: toNullableNumber(row.target_weight_kg),
  };
}

export async function getCouplePartnerId(
  coupleId: string | null,
  userId: string
): Promise<string | null> {
  if (!coupleId) return null;
  const coupleRes = await query<{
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
    [coupleId, userId]
  );
  const row = coupleRes.rows[0];
  if (!row) return null;
  return row.partner_a_id === userId ? row.partner_b_id : row.partner_a_id;
}

export const DB_GOAL_METRICS = [
  "check_ins",
  "workouts",
  "cardio",
  "jiujitsu",
  "couple_workouts",
  "weight_kg",
  "manual",
] as const;

export type DbGoalMetric = (typeof DB_GOAL_METRICS)[number];

const GOAL_METRIC_ALIASES: Record<string, DbGoalMetric> = {
  check_ins: "check_ins",
  checkIns: "check_ins",
  workouts: "workouts",
  cardio: "cardio",
  jiujitsu: "jiujitsu",
  couple_workouts: "couple_workouts",
  coupleWorkouts: "couple_workouts",
  weight_kg: "weight_kg",
  weightKg: "weight_kg",
  manual: "manual",
};

export function normalizeGoalMetric(input: string): DbGoalMetric | null {
  return GOAL_METRIC_ALIASES[input.trim()] ?? null;
}

const deleteTargetBodySchema = z
  .object({
    id: uuidSchema,
  })
  .strict();

export async function resolveDeleteTargetId(
  req: NextRequest,
  auth: AuthContext,
  missingIdMessage: string
): Promise<{ ok: true; id: string } | { ok: false; response: NextResponse }> {
  const queryId = new URL(req.url).searchParams.get("id")?.trim();
  if (queryId) {
    if (!UUID_RE.test(queryId)) {
      return {
        ok: false,
        response: applyRefreshedCookies(
          jsonNoStore({ error: missingIdMessage }, 400),
          auth
        ),
      };
    }
    return { ok: true, id: queryId };
  }

  if (req.headers.get("content-type")?.includes("application/json")) {
    const parsed = await parseJsonBody(req, deleteTargetBodySchema, 4096);
    if (!parsed.ok) {
      return {
        ok: false,
        response: applyRefreshedCookies(parsed.response, auth),
      };
    }
    return { ok: true, id: parsed.data.id };
  }

  return {
    ok: false,
    response: applyRefreshedCookies(
      jsonNoStore({ error: missingIdMessage }, 400),
      auth
    ),
  };
}
