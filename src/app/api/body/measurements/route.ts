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
  getUserLocalDateContext,
  isoCalendarDateSchema,
  resolveDeleteTargetId,
  roundTo,
  toIsoTimestamp,
  toNullableNumber,
  uuidSchema,
} from "@/lib/tracking/helpers";

const MEASUREMENT_SOURCES = ["manual", "healthkit", "scale"] as const;

const createMeasurementSchema = z
  .object({
    measuredDate: isoCalendarDateSchema.optional(),
    weightKg: z.number().min(20).max(400).nullable().optional(),
    bodyFatPct: z.number().min(2).max(75).nullable().optional(),
    muscleMassKg: z.number().min(10).max(200).nullable().optional(),
    waistCm: z.number().min(30).max(250).nullable().optional(),
    chestCm: z.number().min(40).max(250).nullable().optional(),
    armCm: z.number().min(10).max(100).nullable().optional(),
    thighCm: z.number().min(20).max(150).nullable().optional(),
    hipCm: z.number().min(40).max(250).nullable().optional(),
    source: z.enum(MEASUREMENT_SOURCES).optional().default("manual"),
    notes: z.string().trim().max(500).nullable().optional(),
    heightCm: z.number().min(100).max(250).nullable().optional(),
    targetWeightKg: z.number().min(25).max(350).nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      [
        data.weightKg,
        data.bodyFatPct,
        data.muscleMassKg,
        data.waistCm,
        data.chestCm,
        data.armCm,
        data.thighCm,
        data.hipCm,
        data.heightCm,
        data.targetWeightKg,
      ].some((val) => val !== undefined && val !== null),
    {
      message: "At least one body metric or profile target must be provided",
    }
  );

interface BodyMeasurementRow {
  id: string;
  user_id: string;
  couple_id: string | null;
  measured_date: string | Date;
  weight_kg: string | number | null;
  body_fat_pct: string | number | null;
  muscle_mass_kg: string | number | null;
  waist_cm: string | number | null;
  chest_cm: string | number | null;
  arm_cm: string | number | null;
  thigh_cm: string | number | null;
  hip_cm: string | number | null;
  source: (typeof MEASUREMENT_SOURCES)[number];
  notes: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function serializeMeasurement(row: BodyMeasurementRow) {
  return {
    id: row.id,
    measuredDate: normalizeDateString(row.measured_date),
    weightKg: toNullableNumber(row.weight_kg),
    bodyFatPct: toNullableNumber(row.body_fat_pct),
    muscleMassKg: toNullableNumber(row.muscle_mass_kg),
    waistCm: toNullableNumber(row.waist_cm),
    chestCm: toNullableNumber(row.chest_cm),
    armCm: toNullableNumber(row.arm_cm),
    thighCm: toNullableNumber(row.thigh_cm),
    hipCm: toNullableNumber(row.hip_cm),
    source: row.source,
    notes: row.notes,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

function computeDelta(
  latest: number | null,
  baseline: number | null
): number | null {
  if (latest === null || baseline === null) return null;
  return roundTo(latest - baseline, 1);
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const rawLimit = new URL(req.url).searchParams.get("limit");
  const limitNum = rawLimit ? Number(rawLimit) : 60;
  if (!Number.isInteger(limitNum) || limitNum < 1 || limitNum > 180) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid limit parameter (expected 1..180)" }, 400),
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

    const res = await query<BodyMeasurementRow>(
      `
      SELECT
        id,
        user_id,
        couple_id,
        measured_date::text AS measured_date,
        weight_kg,
        body_fat_pct,
        muscle_mass_kg,
        waist_cm,
        chest_cm,
        arm_cm,
        thigh_cm,
        hip_cm,
        source,
        notes,
        created_at,
        updated_at
      FROM body_measurements
      WHERE user_id = $1
      ORDER BY measured_date DESC, created_at DESC
      LIMIT $2
      `,
      [auth.userId, limitNum]
    );

    const measurements = res.rows.map(serializeMeasurement);
    const latest = measurements[0] ?? null;
    const previousWeightEntry =
      measurements.slice(1).find((m) => m.weightKg !== null) ?? null;
    const earliestWeightEntry =
      [...measurements].reverse().find((m) => m.weightKg !== null) ?? null;
    const earliestFatEntry =
      [...measurements].reverse().find((m) => m.bodyFatPct !== null) ?? null;
    const earliestWaistEntry =
      [...measurements].reverse().find((m) => m.waistCm !== null) ?? null;

    const latestWeight =
      measurements.find((m) => m.weightKg !== null)?.weightKg ?? null;
    const latestFat =
      measurements.find((m) => m.bodyFatPct !== null)?.bodyFatPct ?? null;
    const latestWaist =
      measurements.find((m) => m.waistCm !== null)?.waistCm ?? null;

    const heightM = userContext.heightCm ? userContext.heightCm / 100 : null;
    const bmi =
      latestWeight !== null && heightM && heightM > 0
        ? roundTo(latestWeight / (heightM * heightM), 1)
        : null;

    const remainingToTargetKg =
      latestWeight !== null && userContext.targetWeightKg !== null
        ? roundTo(latestWeight - userContext.targetWeightKg, 1)
        : null;

    return applyRefreshedCookies(
      jsonNoStore(
        {
          measurements,
          profile: {
            heightCm: userContext.heightCm,
            targetWeightKg: userContext.targetWeightKg,
          },
          summary: {
            count: measurements.length,
            latest,
            latestWeightKg: latestWeight,
            firstWeightKg: earliestWeightEntry?.weightKg ?? null,
            weightDeltaKg: computeDelta(
              latestWeight,
              earliestWeightEntry?.weightKg ?? null
            ),
            weightDeltaFromPreviousKg: computeDelta(
              latestWeight,
              previousWeightEntry?.weightKg ?? null
            ),
            bodyFatDeltaPct: computeDelta(
              latestFat,
              earliestFatEntry?.bodyFatPct ?? null
            ),
            waistDeltaCm: computeDelta(
              latestWaist,
              earliestWaistEntry?.waistCm ?? null
            ),
            remainingToTargetKg,
            bmi,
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
          type: "body_measurements_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load body measurements" }, 500),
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
  const rlResp = await enforceRouteRateLimit(
    `rl:body:measurements:${auth.userId}`,
    60,
    900,
    "body_measurements_post_ratelimit_error",
    "Too many body measurement requests, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const parsed = await parseJsonBody(req, createMeasurementSchema, 8192);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const d = parsed.data;
  const hasMeasurementFields = [
    d.weightKg,
    d.bodyFatPct,
    d.muscleMassKg,
    d.waistCm,
    d.chestCm,
    d.armCm,
    d.thighCm,
    d.hipCm,
  ].some((val) => val !== undefined && val !== null);

  try {
    const userContext = await getUserLocalDateContext(auth.userId);
    if (!userContext) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "User not found" }, 404),
        auth
      );
    }

    const measuredDate = d.measuredDate ?? userContext.dateInfo.localDate;

    const result = await withTransaction(async (tx) => {
      let nextHeightCm = userContext.heightCm;
      let nextTargetWeightKg = userContext.targetWeightKg;

      if (d.heightCm !== undefined || d.targetWeightKg !== undefined) {
        nextHeightCm = d.heightCm !== undefined ? d.heightCm : userContext.heightCm;
        nextTargetWeightKg =
          d.targetWeightKg !== undefined
            ? d.targetWeightKg
            : userContext.targetWeightKg;

        await tx.query(
          `
          UPDATE users
          SET height_cm = $2, target_weight_kg = $3
          WHERE id = $1
          `,
          [auth.userId, nextHeightCm, nextTargetWeightKg]
        );
      }

      if (!hasMeasurementFields) {
        return {
          measurement: null,
          heightCm: nextHeightCm,
          targetWeightKg: nextTargetWeightKg,
        };
      }

      const inserted = await tx.query<BodyMeasurementRow>(
        `
        INSERT INTO body_measurements (
          user_id,
          couple_id,
          measured_date,
          weight_kg,
          body_fat_pct,
          muscle_mass_kg,
          waist_cm,
          chest_cm,
          arm_cm,
          thigh_cm,
          hip_cm,
          source,
          notes
        )
        VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING
          id,
          user_id,
          couple_id,
          measured_date::text AS measured_date,
          weight_kg,
          body_fat_pct,
          muscle_mass_kg,
          waist_cm,
          chest_cm,
          arm_cm,
          thigh_cm,
          hip_cm,
          source,
          notes,
          created_at,
          updated_at
        `,
        [
          auth.userId,
          auth.coupleId,
          measuredDate,
          d.weightKg ?? null,
          d.bodyFatPct ?? null,
          d.muscleMassKg ?? null,
          d.waistCm ?? null,
          d.chestCm ?? null,
          d.armCm ?? null,
          d.thighCm ?? null,
          d.hipCm ?? null,
          d.source,
          d.notes ?? null,
        ]
      );

      const row = inserted.rows[0];
      if (!row) {
        throw new Error("Failed to insert body measurement");
      }

      return {
        measurement: serializeMeasurement(row),
        heightCm: nextHeightCm,
        targetWeightKg: nextTargetWeightKg,
      };
    });

    return applyRefreshedCookies(
      jsonNoStore(
        {
          measurement: result.measurement,
          profile: {
            heightCm: result.heightCm,
            targetWeightKg: result.targetWeightKg,
          },
        },
        result.measurement ? 201 : 200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "body_measurements_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to save body measurement" }, 500),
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
  const rlResp = await enforceRouteRateLimit(
    `rl:body:measurements:${auth.userId}`,
    60,
    900,
    "body_measurements_delete_ratelimit_error",
    "Too many body measurement delete attempts, please wait",
    auth
  );
  if (rlResp) return rlResp;

  const resolvedTarget = await resolveDeleteTargetId(
    req,
    auth,
    "Valid measurement id is required"
  );
  if (!resolvedTarget.ok) return resolvedTarget.response;
  const targetId = resolvedTarget.id;

  try {
    const existingRes = await query<{ id: string; user_id: string }>(
      `SELECT id, user_id FROM body_measurements WHERE id = $1 LIMIT 1`,
      [targetId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Measurement not found" }, 404),
        auth
      );
    }
    if (existing.user_id !== auth.userId) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden" }, 403),
        auth
      );
    }

    await query(
      `DELETE FROM body_measurements WHERE id = $1 AND user_id = $2`,
      [targetId, auth.userId]
    );

    return applyRefreshedCookies(
      jsonNoStore({ deletedId: targetId }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "body_measurements_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete body measurement" }, 500),
      auth
    );
  }
}
