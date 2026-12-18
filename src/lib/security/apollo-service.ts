import type { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db/pool";
import { uuidSchema } from "@/lib/tracking/helpers";
import { jsonNoStore } from "./auth-guard";
import { redactSensitive } from "./logger";
import { bindServiceAuth } from "./service-context";
import { extractBearerToken, timingSafeEqualSecret } from "./session";

export const APOLLO_USER_HEADER = "x-apollo-user-id";
const MIN_SERVICE_KEY_LENGTH = 32;

type RouteHandler = (req: NextRequest) => Promise<NextResponse>;

/**
 * Exposes a public write handler to the Apollo service, server to server.
 *
 * Expects `Authorization: Bearer <APOLLO_SERVICE_KEY>` and the already validated user in
 * `X-Apollo-User-Id`. The body is the public route's own body, so feed, streak, push and
 * cache effects stay in a single implementation.
 */
export function withApolloService(handler: RouteHandler): RouteHandler {
  return async (req) => {
    const expectedKey = process.env.APOLLO_SERVICE_KEY?.trim() ?? "";
    if (expectedKey.length < MIN_SERVICE_KEY_LENGTH) {
      console.error(
        JSON.stringify({
          type: "apollo_service_config_error",
          message: "APOLLO_SERVICE_KEY is missing or shorter than 32 characters",
        })
      );
      return jsonNoStore({ error: "Apollo endpoint unavailable" }, 503);
    }

    if (!timingSafeEqualSecret(extractBearerToken(req) ?? "", expectedKey)) {
      return jsonNoStore({ error: "Unauthorized" }, 401);
    }

    const userId = uuidSchema.safeParse(req.headers.get(APOLLO_USER_HEADER) ?? "");
    if (!userId.success) {
      return jsonNoStore({ error: "Invalid X-Apollo-User-Id header" }, 400);
    }

    try {
      const userRes = await query<{ id: string; couple_id: string | null }>(
        `
        SELECT u.id, c.id AS couple_id
        FROM users u
        LEFT JOIN couples c
          ON c.partner_a_id = u.id OR c.partner_b_id = u.id
        WHERE u.id = $1
        LIMIT 1
        `,
        [userId.data]
      );
      const user = userRes.rows[0];
      if (!user) {
        return jsonNoStore({ error: "User not found" }, 404);
      }

      bindServiceAuth(req, {
        userId: user.id,
        coupleId: user.couple_id,
        sessionId: "service:apollo",
        authMethod: "service",
      });
    } catch (err) {
      console.error(
        JSON.stringify(redactSensitive({ type: "apollo_service_auth_error", error: err }))
      );
      return jsonNoStore({ error: "Authentication check failed" }, 500);
    }

    return handler(req);
  };
}
