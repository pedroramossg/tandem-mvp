import type { NextRequest } from "next/server";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
  sanitizeUser,
  type PublicUserRow,
} from "@/lib/security/auth-guard";
import { redactSensitive } from "@/lib/security/logger";
import { clearAuthCookies } from "@/lib/security/session";

interface MeQueryRow extends PublicUserRow {
  couple_id: string | null;
  partner_a_id: string | null;
  partner_b_id: string | null;
  couple_streak: number | null;
  last_both_completed_date: string | Date | null;
  partner_id: string | null;
  partner_display_name: string | null;
  partner_avatar_url: string | null;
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
        u.timezone,
        u.daily_water_goal_ml,
        u.daily_kcal_target,
        u.notification_prefs,
        u.onboarding_completed,
        u.created_at,
        c.id AS couple_id,
        c.partner_a_id,
        c.partner_b_id,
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
        END AS partner_avatar_url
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
          partner: row.partner_id
            ? {
                id: row.partner_id,
                displayName: row.partner_display_name,
                avatarUrl: row.partner_avatar_url,
              }
            : null,
        }
      : null;

    const res = jsonNoStore(
      {
        user: sanitizeUser(row),
        coupleId: row.couple_id ?? null,
        couple,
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
