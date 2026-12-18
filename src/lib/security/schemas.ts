import { NextResponse } from "next/server";
import { z } from "zod";
import { NO_STORE_HEADERS } from "./session";

export const MAX_USERS = 2;

function isValidTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const registerSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    displayName: z.string().trim().min(1).max(60),
    password: z.string().min(8).max(128),
    inviteSecret: z
      .string()
      .trim()
      .max(256)
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(isValidTimeZone, "Invalid timezone")
      .optional(),
  })
  .strict();

export const loginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    password: z.string().min(1).max(128),
  })
  .strict();

export const refreshTokenSchema = z
  .object({
    refreshToken: z.string().trim().min(16).max(256),
  })
  .strict();

export const deleteAccountSchema = z
  .object({
    password: z.string().min(1).max(128),
  })
  .strict();

export const pairCoupleSchema = z.union([
  z
    .object({
      action: z.literal("create").optional().default("create"),
    })
    .strict(),
  z
    .object({
      action: z.literal("regenerate"),
    })
    .strict(),
  z
    .object({
      action: z.literal("join").optional(),
      inviteCode: z.string().trim().min(6).max(64),
    })
    .strict(),
]);

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshTokenInput = z.infer<typeof refreshTokenSchema>;
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;
export type PairCoupleInput = z.infer<typeof pairCoupleSchema>;

/**
 * Reads, bounds, JSON-parses, and Zod-validates a request payload, failing fast with HTTP 400.
 */
export async function parseJsonBody<T>(
  req: Request,
  schema: z.ZodType<T>,
  maxBytes = 16_384
): Promise<
  { ok: true; data: T } | { ok: false; response: NextResponse }
> {
  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Payload too large" },
        { status: 400, headers: NO_STORE_HEADERS }
      ),
    };
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid request body" },
        { status: 400, headers: NO_STORE_HEADERS }
      ),
    };
  }

  if (Buffer.byteLength(rawBody, "utf8") > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Payload too large" },
        { status: 400, headers: NO_STORE_HEADERS }
      ),
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Malformed JSON" },
        { status: 400, headers: NO_STORE_HEADERS }
      ),
    };
  }

  const validation = schema.safeParse(parsedJson);
  if (!validation.success) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid request payload" },
        { status: 400, headers: NO_STORE_HEADERS }
      ),
    };
  }

  return { ok: true, data: validation.data };
}
