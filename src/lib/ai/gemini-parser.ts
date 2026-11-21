import { GoogleGenAI, Type, type Schema } from "@google/genai";
import { NextResponse } from "next/server";
import type { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { parseJsonBody } from "@/lib/security/schemas";
import { NO_STORE_HEADERS, getRequestSignals } from "@/lib/security/session";
import {
  parseDietDeterministic,
  parseWorkoutDeterministic,
} from "./deterministic-parser";
import {
  parseInputSchema,
  parsedDietPlanSchema,
  parsedWorkoutRoutineSchema,
  type ParsedDietPlan,
  type ParsedWorkoutRoutine,
} from "./schemas";

export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
export const DEFAULT_GEMINI_TIMEOUT_MS = 10_000;

export type ParseStreamEvent<T> =
  | { type: "chunk"; text: string }
  | { type: "parsed"; source: "gemini" | "deterministic"; data: T }
  | { type: "done"; source: "gemini" | "deterministic" }
  | { type: "error"; message: string };

export type OnChunkCallback = (text: string) => void | Promise<void>;

export interface GeminiStreamOptions {
  onChunk?: OnChunkCallback;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const DIET_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  required: ["slots", "dailyWaterGoalMl", "weeklyFreeMealsLimit"],
  properties: {
    dailyWaterGoalMl: { type: Type.INTEGER },
    dailyKcalTarget: { type: Type.INTEGER, nullable: true },
    weeklyFreeMealsLimit: { type: Type.INTEGER },
    freeMealNotes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    slots: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: ["name", "options"],
        properties: {
          name: { type: Type.STRING },
          timeHint: { type: Type.STRING, nullable: true },
          dailyLimit: { type: Type.INTEGER },
          options: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              required: ["title", "items"],
              properties: {
                title: { type: Type.STRING },
                items: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                estCalories: { type: Type.INTEGER, nullable: true },
                estProteinG: { type: Type.INTEGER, nullable: true },
                estCarbsG: { type: Type.INTEGER, nullable: true },
                estFatG: { type: Type.INTEGER, nullable: true },
              },
            },
          },
        },
      },
    },
  },
};

const WORKOUT_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  required: ["name", "days"],
  properties: {
    name: { type: Type.STRING },
    days: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: ["label", "focusMuscles", "exercises"],
        properties: {
          dayOfWeek: { type: Type.INTEGER, nullable: true },
          label: { type: Type.STRING },
          focusMuscles: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          mirrorsDayIndex: { type: Type.INTEGER, nullable: true },
          exercises: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              required: [
                "name",
                "targetSets",
                "targetReps",
                "restSeconds",
                "isOpenSlot",
              ],
              properties: {
                name: { type: Type.STRING },
                muscleGroup: { type: Type.STRING, nullable: true },
                targetSets: { type: Type.INTEGER },
                targetReps: { type: Type.STRING },
                restSeconds: { type: Type.INTEGER },
                isOpenSlot: { type: Type.BOOLEAN },
                notes: { type: Type.STRING, nullable: true },
              },
            },
          },
        },
      },
    },
  },
};

const DIET_SYSTEM_INSTRUCTION = [
  "You are a structured nutrition plan parser for PT-BR diet notes (WhatsApp/Markdown).",
  "Extract meal slots (slots), their alternative options (options), and bullet items (items).",
  "Extract dailyWaterGoalMl in milliliters (e.g. '2 litros' -> 2000) and weeklyFreeMealsLimit from free-meal sections like 'Ta liberado'.",
  "Do NOT include 'Ta liberado' or general water rules as a meal slot; put extra free-meal rules in freeMealNotes.",
  "Normalize minor typos cleanly (e.g. 'dbbRap10' -> 'Rap10') and return strictly valid JSON matching the schema.",
].join(" ");

const WORKOUT_SYSTEM_INSTRUCTION = [
  "You are a structured strength-training split parser for PT-BR workout notes.",
  "Map Portuguese weekdays to dayOfWeek (0=Domingo, 1=Segunda, 2=Terça, 3=Quarta, 4=Quinta, 5=Sexta, 6=Sábado).",
  "Skip pure rest days ('Descanso', 'Off').",
  "Map open prompts like '1 exercício de ombro, 1 de bíceps' to exercises with isOpenSlot=true and lowercase muscleGroup ('ombro', 'bíceps').",
  "Map repeated day references like 'Sábado: repetir treino de Segunda' to mirrorsDayIndex referencing the 0-based index of the target day in days.",
  "Return strictly valid JSON matching the schema.",
].join(" ");

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

function resolveOptions(
  onChunkOrOptions?: OnChunkCallback | GeminiStreamOptions
): GeminiStreamOptions {
  if (typeof onChunkOrOptions === "function") {
    return { onChunk: onChunkOrOptions };
  }
  return onChunkOrOptions ?? {};
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(createAbortError("Gemini request aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError("Gemini request aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

async function* streamStructuredWithFallback<T>(params: {
  kind: "diet" | "workout";
  rawText: string;
  systemInstruction: string;
  responseSchema: Schema;
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  deterministicFallback: (rawText: string) => T;
  options: GeminiStreamOptions;
}): AsyncGenerator<ParseStreamEvent<T>> {
  const {
    kind,
    rawText,
    systemInstruction,
    responseSchema,
    schema,
    deterministicFallback,
    options,
  } = params;

  if (options.signal?.aborted) {
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const fallback = deterministicFallback(rawText);
    yield { type: "parsed", source: "deterministic", data: fallback };
    yield { type: "done", source: "deterministic" };
    return;
  }

  const timeoutMs =
    typeof options.timeoutMs === "number" && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_GEMINI_TIMEOUT_MS;

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(createAbortError("Client aborted stream"));
  };
  if (options.signal) {
    options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(createAbortError("GEMINI_TIMEOUT"));
  }, timeoutMs);

  let streamIterator: AsyncIterator<unknown> | null = null;
  let accumulated = "";

  try {
    const ai = new GoogleGenAI({ apiKey });
    const stream = await raceWithAbort(
      ai.models.generateContentStream({
        model: getGeminiModel(),
        contents: rawText,
        config: {
          abortSignal: controller.signal,
          systemInstruction,
          responseMimeType: "application/json",
          responseSchema,
          temperature: 0.1,
        },
      }),
      controller.signal
    );

    streamIterator = stream[Symbol.asyncIterator]();

    while (true) {
      const next = await raceWithAbort(
        streamIterator.next(),
        controller.signal
      );
      if (next.done) {
        break;
      }
      const responseChunk = next.value as { text?: string };
      const text = typeof responseChunk?.text === "string" ? responseChunk.text : "";
      if (!text) {
        continue;
      }
      accumulated += text;
      if (options.onChunk) {
        await options.onChunk(text);
      }
      yield { type: "chunk", text };
    }

    const cleanedJson = stripJsonCodeFences(accumulated);
    const parsedJson: unknown = JSON.parse(cleanedJson);
    const validated = schema.safeParse(parsedJson);

    if (validated.success) {
      yield { type: "parsed", source: "gemini", data: validated.data };
      yield { type: "done", source: "gemini" };
      return;
    }

    console.warn(
      JSON.stringify(
        redactSensitive({
          type: "gemini_schema_fallback",
          kind,
          issueCount: validated.error.issues.length,
        })
      )
    );
  } catch (err) {
    if (options.signal?.aborted && !timedOut) {
      return;
    }
    console.warn(
      JSON.stringify(
        redactSensitive({
          type: timedOut ? "gemini_timeout_fallback" : "gemini_stream_fallback",
          kind,
          error: err,
        })
      )
    );
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener("abort", onExternalAbort);
    }
    if (streamIterator?.return) {
      await streamIterator.return().catch(() => undefined);
    }
  }

  if (options.signal?.aborted) {
    return;
  }

  const fallback = deterministicFallback(rawText);
  yield { type: "parsed", source: "deterministic", data: fallback };
  yield { type: "done", source: "deterministic" };
}

/**
 * Streams diet parsing events from Gemini (`@google/genai`) with a 10s timeout
 * and seamless deterministic PT-BR fallback on missing API key, timeout, or schema failure.
 */
export function streamDietParse(
  rawText: string,
  onChunkOrOptions?: OnChunkCallback | GeminiStreamOptions
): AsyncGenerator<ParseStreamEvent<ParsedDietPlan>> {
  return streamStructuredWithFallback({
    kind: "diet",
    rawText,
    systemInstruction: DIET_SYSTEM_INSTRUCTION,
    responseSchema: DIET_RESPONSE_SCHEMA,
    schema: parsedDietPlanSchema,
    deterministicFallback: parseDietDeterministic,
    options: resolveOptions(onChunkOrOptions),
  });
}

/**
 * Streams workout split parsing events from Gemini (`@google/genai`) with a 10s timeout
 * and seamless deterministic PT-BR fallback on missing API key, timeout, or schema failure.
 */
export function streamWorkoutParse(
  rawText: string,
  onChunkOrOptions?: OnChunkCallback | GeminiStreamOptions
): AsyncGenerator<ParseStreamEvent<ParsedWorkoutRoutine>> {
  return streamStructuredWithFallback({
    kind: "workout",
    rawText,
    systemInstruction: WORKOUT_SYSTEM_INSTRUCTION,
    responseSchema: WORKOUT_RESPONSE_SCHEMA,
    schema: parsedWorkoutRoutineSchema,
    deterministicFallback: parseWorkoutDeterministic,
    options: resolveOptions(onChunkOrOptions),
  });
}

/**
 * Encodes an async iterable of `ParseStreamEvent` objects into a `text/event-stream` `ReadableStream`.
 */
export function createParseSseStream<T>(
  events: AsyncIterable<ParseStreamEvent<T>>
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of events) {
          const frame = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(frame));
        }
      } catch (err) {
        console.error(
          JSON.stringify(
            redactSensitive({
              type: "ai_sse_stream_error",
              error: err,
            })
          )
        );
        const errFrame = `event: error\ndata: ${JSON.stringify({
          type: "error",
          message: "Failed to parse plan text",
        })}\n\n`;
        controller.enqueue(encoder.encode(errFrame));
      } finally {
        controller.close();
      }
    },
  });
}

/**
 * Shared security-hardened SSE route handler for onboarding diet/workout parsing endpoints.
 */
export async function handleOnboardingParseRoute<T>(
  req: Request,
  config: {
    kind: "diet" | "workout";
    rateLimitPrefix: string;
    streamFn: (
      rawText: string,
      options: GeminiStreamOptions
    ) => AsyncIterable<ParseStreamEvent<T>>;
  }
): Promise<NextResponse> {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const signals = getRequestSignals(req);

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(
      `${config.rateLimitPrefix}:${auth.userId}`,
      20,
      900
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "onboarding_parse_ratelimit_error",
          kind: config.kind,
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
    await writeAuditLog({
      actorUserId: auth.userId,
      action: `onboarding.parse_${config.kind}.rate_limited`,
      target: `api/onboarding/parse-${config.kind}`,
      ipHash: signals.ipHash,
    });
    return applyRefreshedCookies(
      jsonNoStore(
        { error: "Too many parse requests, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  const parsed = await parseJsonBody(req, parseInputSchema, 32_768);
  if (!parsed.ok) {
    return applyRefreshedCookies(parsed.response, auth);
  }

  const sseStream = createParseSseStream(
    config.streamFn(parsed.data.rawText, { signal: req.signal })
  );

  const res = new NextResponse(sseStream, {
    status: 200,
    headers: {
      ...NO_STORE_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    },
  });

  return applyRefreshedCookies(res, auth);
}
