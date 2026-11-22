import type { NextRequest } from "next/server";
import { runHourlyNotificationCheck } from "@/lib/push/sweep";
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

async function handleCronNotifications(req: NextRequest) {
  const expectedSecret = process.env.CRON_SECRET?.trim() ?? "";
  if (!expectedSecret) {
    console.error(
      JSON.stringify({
        type: "cron_notifications_config_error",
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
    const now = new Date();
    const [notifications, rollover] = await Promise.all([
      runHourlyNotificationCheck(now),
      processMidnightRollover(now),
    ]);
    return jsonNoStore({ ok: true, notifications, rollover }, 200);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "cron_notifications_error",
          error: err,
        })
      )
    );
    return jsonNoStore({ error: "Notification sweep failed" }, 500);
  }
}

export async function GET(req: NextRequest) {
  return handleCronNotifications(req);
}

export async function POST(req: NextRequest) {
  return handleCronNotifications(req);
}

