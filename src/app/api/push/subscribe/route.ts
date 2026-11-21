import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query } from "@/lib/db/pool";
import { isAllowedPushEndpoint } from "@/lib/push/validation";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";

const BASE64_KEY_RE = /^[A-Za-z0-9+/_-]+={0,2}$/;

const pushEndpointSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(isAllowedPushEndpoint, "Untrusted push service endpoint");

const subscribeSchema = z
  .object({
    endpoint: pushEndpointSchema,
    keys: z
      .object({
        p256dh: z
          .string()
          .trim()
          .min(16)
          .max(256)
          .regex(BASE64_KEY_RE, "Invalid p256dh key"),
        auth: z
          .string()
          .trim()
          .min(8)
          .max(128)
          .regex(BASE64_KEY_RE, "Invalid auth key"),
      })
      .strict(),
  })
  .strict();

const unsubscribeSchema = z
  .object({
    endpoint: pushEndpointSchema,
  })
  .strict();

interface PushSubRow {
  id: string;
  endpoint: string;
  created_at: string | Date;
}

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const vapidPublicKey = process.env.VAPID_PUBLIC_KEY?.trim() || null;
  const vapidConfigured = Boolean(
    vapidPublicKey && process.env.VAPID_PRIVATE_KEY?.trim()
  );

  try {
    const countRes = await query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM push_subscriptions WHERE user_id = $1`,
      [auth.userId]
    );

    return applyRefreshedCookies(
      jsonNoStore(
        {
          configured: vapidConfigured,
          vapidPublicKey,
          subscriptionCount: countRes.rows[0]?.count ?? 0,
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "push_subscribe_get_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to check push status" }, 500),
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

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:push:sub:${auth.userId}`, 30, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "push_subscribe_ratelimit_error",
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
        { error: "Too many subscription requests" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, subscribeSchema);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  try {
    const res = await query<PushSubRow>(
      `
      INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (endpoint)
      DO UPDATE SET
        user_id = EXCLUDED.user_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth
      RETURNING id, endpoint, created_at
      `,
      [
        auth.userId,
        parsed.data.endpoint,
        parsed.data.keys.p256dh,
        parsed.data.keys.auth,
      ]
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error("Failed to save push subscription");
    }

    return applyRefreshedCookies(
      jsonNoStore(
        {
          subscribed: true,
          subscription: {
            id: row.id,
            endpoint: row.endpoint,
            createdAt:
              row.created_at instanceof Date
                ? row.created_at.toISOString()
                : String(row.created_at),
          },
        },
        201
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "push_subscribe_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to save push subscription" }, 500),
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
  const queryEndpoint = new URL(req.url).searchParams.get("endpoint");
  let endpoint: string;

  if (queryEndpoint !== null) {
    const check = pushEndpointSchema.safeParse(queryEndpoint);
    if (!check.success) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Invalid push endpoint" }, 400),
        auth
      );
    }
    endpoint = check.data;
  } else {
    const parsed = await parseJsonBody(req, unsubscribeSchema);
    if (!parsed.ok) {
      return applyRefreshedCookies(parsed.response, auth);
    }
    endpoint = parsed.data.endpoint;
  }

  try {
    const res = await query<{ id: string }>(
      `
      DELETE FROM push_subscriptions
      WHERE user_id = $1 AND endpoint = $2
      RETURNING id
      `,
      [auth.userId, endpoint]
    );

    return applyRefreshedCookies(
      jsonNoStore(
        {
          unsubscribed: true,
          deleted: res.rows.length > 0,
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "push_subscribe_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to remove push subscription" }, 500),
      auth
    );
  }
}
