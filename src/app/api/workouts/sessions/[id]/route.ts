import type { NextRequest } from "next/server";
import { z } from "zod";
import { withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { getRequestSignals } from "@/lib/security/session";
import { safeInvalidateFeedCache } from "@/lib/social/feed-helpers";
import {
  evaluateUserDayCompletion,
  getLocalDateInfo,
  normalizeDateString,
  safeInvalidateTodayCache,
  shiftLocalDate,
} from "@/lib/streak/engine";

const sessionIdSchema = z.string().uuid();

type DeleteSessionOutcome =
  | {
      ok: true;
      sessionId: string;
      coupleId: string | null;
      localDate: string;
      finishedLocalDate: string;
      todayLocalDate: string;
      partnerId: string | null;
      partnerLocalDate: string | null;
      streakRolledBack: boolean;
    }
  | {
      ok: false;
      status: 403 | 404;
      error: string;
    };

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const { id } = await context.params;
  const parsedId = sessionIdSchema.safeParse(id);
  if (!parsedId.success) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid workout session id" }, 400),
      auth
    );
  }

  const sessionId = parsedId.data;
  const signals = getRequestSignals(req);

  try {
    const outcome = await withTransaction<DeleteSessionOutcome>(async (tx) => {
      const existingRes = await tx.query<{
        id: string;
        user_id: string;
        couple_id: string | null;
        started_at: string | Date;
        finished_at: string | Date | null;
      }>(
        `
        SELECT id, user_id, couple_id, started_at, finished_at
        FROM workout_sessions
        WHERE id = $1
        FOR UPDATE
        `,
        [sessionId]
      );

      const row = existingRes.rows[0];
      if (!row) {
        return { ok: false, status: 404, error: "Workout session not found" };
      }

      if (row.user_id !== auth.userId) {
        await writeAuditLog(
          {
            actorUserId: auth.userId,
            action: "workout.session.delete_idor_attempt",
            target: `workout_session:${sessionId}`,
            ipHash: signals.ipHash,
          },
          tx
        );
        return { ok: false, status: 403, error: "Forbidden" };
      }

      await tx.query(
        `
        DELETE FROM feed_posts
        WHERE author_id = $1 AND ref_id = $2 AND post_type = 'workout'
        `,
        [auth.userId, sessionId]
      );

      await tx.query(
        `
        DELETE FROM workout_sessions
        WHERE id = $1 AND user_id = $2
        `,
        [sessionId, auth.userId]
      );

      const userRes = await tx.query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
      );
      const userTz = userRes.rows[0]?.timezone ?? null;
      const todayInfo = getLocalDateInfo(userTz);
      const localDate = getLocalDateInfo(
        userTz,
        new Date(row.started_at)
      ).localDate;
      const finishedLocalDate = row.finished_at
        ? getLocalDateInfo(userTz, new Date(row.finished_at)).localDate
        : localDate;

      let streakRolledBack = false;
      let partnerId: string | null = null;
      let partnerLocalDate: string | null = null;

      if (
        localDate === todayInfo.localDate ||
        finishedLocalDate === todayInfo.localDate
      ) {
        const completionNow = await evaluateUserDayCompletion(
          tx,
          auth.userId,
          todayInfo
        );

        if (!completionNow.completed) {
          const effectiveCoupleId = row.couple_id ?? auth.coupleId;
          let coupleRow: {
            id: string;
            partner_a_id: string;
            partner_b_id: string | null;
            couple_streak: number;
            last_both_completed_date: string | Date | null;
          } | null = null;

          // Lock couples BEFORE user_streaks to preserve global deadlock-free lock order.
          if (effectiveCoupleId) {
            const coupleRes = await tx.query<{
              id: string;
              partner_a_id: string;
              partner_b_id: string | null;
              couple_streak: number;
              last_both_completed_date: string | Date | null;
            }>(
              `
              SELECT
                id,
                partner_a_id,
                partner_b_id,
                couple_streak,
                last_both_completed_date::text AS last_both_completed_date
              FROM couples
              WHERE id = $1
              FOR UPDATE
              `,
              [effectiveCoupleId]
            );
            coupleRow = coupleRes.rows[0] ?? null;
          }

          const streakRes = await tx.query<{
            user_id: string;
            current_streak: number;
            freeze_tokens: number;
            last_completed_date: string | Date | null;
          }>(
            `
            SELECT
              user_id,
              current_streak,
              freeze_tokens,
              last_completed_date::text AS last_completed_date
            FROM user_streaks
            WHERE user_id = $1
            FOR UPDATE
            `,
            [auth.userId]
          );

          const streakRow = streakRes.rows[0];
          const lastCompleted = normalizeDateString(
            streakRow?.last_completed_date
          );

          if (streakRow && lastCompleted === todayInfo.localDate) {
            const prevStreak = streakRow.current_streak;
            const nextStreak = Math.max(0, prevStreak - 1);
            const nextLastCompleted =
              prevStreak > 1 ? shiftLocalDate(todayInfo.localDate, -1) : null;
            const nextFreezeTokens =
              prevStreak > 0 &&
              prevStreak % 7 === 0 &&
              streakRow.freeze_tokens > 0
                ? streakRow.freeze_tokens - 1
                : streakRow.freeze_tokens;

            await tx.query(
              `
              UPDATE user_streaks
              SET
                current_streak = $2,
                freeze_tokens = $3,
                last_completed_date = $4::date,
                updated_at = NOW()
              WHERE user_id = $1
              `,
              [auth.userId, nextStreak, nextFreezeTokens, nextLastCompleted]
            );
            streakRolledBack = true;
          }

          const lastBoth = normalizeDateString(
            coupleRow?.last_both_completed_date
          );
          if (coupleRow && lastBoth === todayInfo.localDate) {
            const prevCoupleStreak = coupleRow.couple_streak;
            const nextCoupleStreak = Math.max(0, prevCoupleStreak - 1);
            const nextLastBoth =
              prevCoupleStreak > 1
                ? shiftLocalDate(todayInfo.localDate, -1)
                : null;

            await tx.query(
              `
              UPDATE couples
              SET
                couple_streak = $2,
                last_both_completed_date = $3::date
              WHERE id = $1
              `,
              [coupleRow.id, nextCoupleStreak, nextLastBoth]
            );

            partnerId =
              coupleRow.partner_a_id === auth.userId
                ? coupleRow.partner_b_id
                : coupleRow.partner_a_id;
            if (partnerId) {
              const partnerRes = await tx.query<{ timezone: string | null }>(
                `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
                [partnerId]
              );
              partnerLocalDate = getLocalDateInfo(
                partnerRes.rows[0]?.timezone
              ).localDate;
            }
          }
        }
      }

      return {
        ok: true,
        sessionId: row.id,
        coupleId: row.couple_id ?? auth.coupleId ?? null,
        localDate,
        finishedLocalDate,
        todayLocalDate: todayInfo.localDate,
        partnerId,
        partnerLocalDate,
        streakRolledBack,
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
      outcome.localDate,
      outcome.finishedLocalDate,
      outcome.todayLocalDate
    );
    if (outcome.partnerId && outcome.partnerLocalDate) {
      await safeInvalidateTodayCache(
        outcome.partnerId,
        outcome.partnerLocalDate
      );
    }
    if (outcome.coupleId) {
      await safeInvalidateFeedCache(outcome.coupleId);
    }

    await writeAuditLog({
      actorUserId: auth.userId,
      action: "workout.session.deleted",
      target: `workout_session:${outcome.sessionId}`,
      ipHash: signals.ipHash,
      metadata: {
        coupleId: outcome.coupleId,
        localDate: outcome.localDate,
        streakRolledBack: outcome.streakRolledBack,
      },
    });

    return applyRefreshedCookies(
      jsonNoStore({ deletedId: outcome.sessionId }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "workout_session_delete_error",
          sessionId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete workout session" }, 500),
      auth
    );
  }
}
