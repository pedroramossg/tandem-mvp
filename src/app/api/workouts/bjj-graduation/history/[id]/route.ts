import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { withTransaction } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive } from "@/lib/security/logger";
import { getRequestSignals } from "@/lib/security/session";
import { loadUserBjjGraduation } from "@/lib/workouts/bjj-graduation";

const historyIdSchema = z.string().uuid();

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
  const parsedId = historyIdSchema.safeParse(id);
  if (!parsedId.success) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid history entry id" }, 400),
      auth
    );
  }

  const signals = getRequestSignals(req);
  const rl = await checkRateLimit(
    `bjj-graduation-delete:${auth.userId}:${signals.ipHash}`,
    40,
    3600
  );
  if (!rl.allowed) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Too many delete requests. Please wait a bit." }, 429),
      auth
    );
  }

  try {
    const result = await withTransaction(async (tx) => {
      const delRes = await tx.query<{ id: string }>(
        `
        DELETE FROM bjj_graduation_history
        WHERE id = $1 AND user_id = $2
        RETURNING id
        `,
        [parsedId.data, auth.userId]
      );

      if (delRes.rows.length === 0) {
        return null;
      }

      const userRes = await tx.query<{ timezone: string | null }>(
        `SELECT timezone FROM users WHERE id = $1 LIMIT 1`,
        [auth.userId]
      );
      const timezone = userRes.rows[0]?.timezone ?? null;
      return loadUserBjjGraduation(tx, auth.userId, timezone);
    });

    if (!result) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Graduation history item not found" }, 404),
        auth
      );
    }

    return applyRefreshedCookies(jsonNoStore(result, 200), auth);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "bjj_graduation_history_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete graduation history entry" }, 500),
      auth
    );
  }
}
