import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/security/auth-guard";
import { redactSensitive } from "@/lib/security/logger";
import { timingSafeEqualSecret } from "@/lib/security/session";
import { processMidnightRollover } from "@/lib/streak/engine";

function extractCronSecret(req: NextRequest): string {
  const authHeader = req.headers.get("authorization")?.trim() ?? "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return req.headers.get("x-cron-secret")?.trim() ?? "";
}

export async function POST(req: NextRequest) {
  const expectedSecret = process.env.CRON_SECRET?.trim() ?? "";
  if (!expectedSecret) {
    console.error(
      JSON.stringify({
        type: "cron_rollover_config_error",
        message: "CRON_SECRET is not configured",
      })
    );
    return jsonNoStore({ error: "Cron endpoint unavailable" }, 503);
  }

  const providedSecret = extractCronSecret(req);
  if (!timingSafeEqualSecret(providedSecret, expectedSecret)) {
    return jsonNoStore({ error: "Unauthorized" }, 401);
  }

  try {
    const summary = await processMidnightRollover();
    return jsonNoStore({ ok: true, ...summary }, 200);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "cron_rollover_error",
          error: err,
        })
      )
    );
    return jsonNoStore({ error: "Midnight rollover failed" }, 500);
  }
}
