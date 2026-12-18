import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
  type AuthContext,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";

const IOS_APNS_TOKEN_RE = /^[A-Fa-f0-9]{64,256}$/;
const BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{1,254}$/;

const deviceTokenSchema = z.string().trim().min(16).max(512);

const registerDeviceSchema = z
  .object({
    platform: z.enum(["ios", "android"]),
    token: deviceTokenSchema,
    bundleId: z
      .string()
      .trim()
      .min(2)
      .max(255)
      .regex(BUNDLE_ID_RE, "Invalid bundle identifier"),
    environment: z
      .enum(["sandbox", "production"])
      .optional()
      .default("production"),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.platform === "ios" && !IOS_APNS_TOKEN_RE.test(data.token)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["token"],
        message: "Invalid APNs device token",
      });
    }
  });

const unregisterDeviceSchema = z
  .object({
    token: deviceTokenSchema,
  })
  .strict();

interface DevicePushTokenRow {
  id: string;
  platform: "ios" | "android";
  environment: "sandbox" | "production";
}

function normalizeDeviceToken(
  token: string,
  platform?: "ios" | "android"
): string {
  const trimmed = token.trim();
  if (platform === "ios" || IOS_APNS_TOKEN_RE.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

async function enforceDeviceRateLimit(auth: AuthContext) {
  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:push:device:${auth.userId}`, 30, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "push_device_ratelimit_error",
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
        { error: "Too many device registration requests" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  return null;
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
  const rateLimitResponse = await enforceDeviceRateLimit(auth);
  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const parsed = await parseJsonBody(req, registerDeviceSchema, 4096);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const normalizedToken = normalizeDeviceToken(
    parsed.data.token,
    parsed.data.platform
  );

  try {
    const res = await query<DevicePushTokenRow>(
      `
      INSERT INTO device_push_tokens (
        user_id,
        platform,
        token,
        bundle_id,
        environment,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, NOW())
      ON CONFLICT (token)
      DO UPDATE SET
        user_id = EXCLUDED.user_id,
        platform = EXCLUDED.platform,
        bundle_id = EXCLUDED.bundle_id,
        environment = EXCLUDED.environment,
        updated_at = NOW()
      RETURNING id, platform, environment
      `,
      [
        auth.userId,
        parsed.data.platform,
        normalizedToken,
        parsed.data.bundleId,
        parsed.data.environment,
      ]
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error("Failed to save device push token");
    }

    return applyRefreshedCookies(
      jsonNoStore(
        {
          registered: true,
          device: {
            id: row.id,
            platform: row.platform,
            environment: row.environment,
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
          type: "push_device_post_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to register device token" }, 500),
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
  const rateLimitResponse = await enforceDeviceRateLimit(auth);
  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const queryToken = new URL(req.url).searchParams.get("token");
  let token: string;

  if (queryToken !== null) {
    const check = deviceTokenSchema.safeParse(queryToken);
    if (!check.success) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Invalid device token" }, 400),
        auth
      );
    }
    token = normalizeDeviceToken(check.data);
  } else {
    const parsed = await parseJsonBody(req, unregisterDeviceSchema, 4096);
    if (!parsed.ok) {
      return applyRefreshedCookies(parsed.response, auth);
    }
    token = normalizeDeviceToken(parsed.data.token);
  }

  try {
    const res = await query<{ id: string }>(
      `
      DELETE FROM device_push_tokens
      WHERE user_id = $1 AND token = $2
      RETURNING id
      `,
      [auth.userId, token]
    );

    return applyRefreshedCookies(
      jsonNoStore(
        {
          unregistered: true,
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
          type: "push_device_delete_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to unregister device token" }, 500),
      auth
    );
  }
}
