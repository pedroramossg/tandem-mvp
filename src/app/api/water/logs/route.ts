import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import {
  getLocalDateInfo,
  normalizeDateString,
  safeInvalidateTodayCache,
} from "@/lib/streak/engine";

const createWaterLogSchema = z
  .object({
    amountMl: z.number().int().min(50).max(2000),
  })
  .strict();

interface WaterLogRow {
  id: string;
  amount_ml: number;
  logged_date: string | Date;
  created_at: string | Date;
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

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:water:log:${auth.userId}`, 120, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "water_log_ratelimit_error",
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
        { error: "Too many water log attempts, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, createWaterLogSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  try {
    const userRes = await query<{
      timezone: string | null;
      daily_water_goal_ml: number;
    }>(
      `
      SELECT timezone, daily_water_goal_ml
      FROM users
      WHERE id = $1
      LIMIT 1
      `,
      [auth.userId]
    );

    const userRow = userRes.rows[0];
    if (!userRow) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "User not found" }, 404),
        auth
      );
    }

    const dateInfo = getLocalDateInfo(userRow.timezone);

    const insertRes = await query<WaterLogRow>(
      `
      INSERT INTO water_logs (user_id, amount_ml, logged_date)
      VALUES ($1, $2, $3::date)
      RETURNING id, amount_ml, logged_date::text AS logged_date, created_at
      `,
      [auth.userId, parsed.data.amountMl, dateInfo.localDate]
    );

    const row = insertRes.rows[0];
    if (!row) {
      throw new Error("Failed to persist water log");
    }

    const sumRes = await query<{ total_ml: number }>(
      `
      SELECT COALESCE(SUM(amount_ml), 0)::int AS total_ml
      FROM water_logs
      WHERE user_id = $1 AND logged_date = $2::date
      `,
      [auth.userId, dateInfo.localDate]
    );

    await safeInvalidateTodayCache(auth.userId, dateInfo.localDate);

    return applyRefreshedCookies(
      jsonNoStore(
        {
          log: {
            id: row.id,
            amountMl: row.amount_ml,
            loggedDate: normalizeDateString(row.logged_date) ?? dateInfo.localDate,
            createdAt:
              row.created_at instanceof Date
                ? row.created_at.toISOString()
                : String(row.created_at),
          },
          totalMl: sumRes.rows[0]?.total_ml ?? parsed.data.amountMl,
          goalMl: userRow.daily_water_goal_ml,
        },
        201
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "water_log_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to save water log" }, 500),
      auth
    );
  }
}
