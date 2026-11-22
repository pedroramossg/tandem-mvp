import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const mockQuery = vi.fn();
const mockWithTransaction = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockDelCacheKeys = vi.fn();
const mockGenerateContentStream = vi.fn();

vi.mock("@/lib/db/pool", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
}));

vi.mock("@/lib/cache/redis", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  delCacheKeys: (...args: unknown[]) => mockDelCacheKeys(...args),
}));

vi.mock("@google/genai", async () => {
  const actual = await vi.importActual<typeof import("@google/genai")>("@google/genai");
  return {
    ...actual,
    GoogleGenAI: vi.fn(() => ({
      models: {
        generateContentStream: (...args: unknown[]) =>
          mockGenerateContentStream(...args),
      },
    })),
  };
});

import {
  parsedDietPlanSchema,
  parsedWorkoutRoutineSchema,
  parseInputSchema,
  onboardingCommitSchema,
} from "../src/lib/ai/schemas";
import {
  parseDietDeterministic,
  parseWorkoutDeterministic,
} from "../src/lib/ai/deterministic-parser";
import {
  getGeminiModel,
  streamDietParse,
  streamWorkoutParse,
  type ParseStreamEvent,
} from "../src/lib/ai/gemini-parser";
import { POST as parseDietPost } from "../src/app/api/onboarding/parse-diet/route";
import { POST as parseWorkoutPost } from "../src/app/api/onboarding/parse-workout/route";
import { POST as commitPost } from "../src/app/api/onboarding/commit/route";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  hashSignal,
  sha256Hex,
  signAccessToken,
} from "../src/lib/security/session";

const TEST_SESSION_SECRET = "test-secret-32-chars-minimum-123456";

function makeSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sess-1",
    user_id: "user-1",
    ip_hash: hashSignal("untrusted-client"),
    user_agent_hash: hashSignal("unknown"),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    revoked_at: null,
    couple_id: null,
    ...overrides,
  };
}

async function collectEvents<T>(
  gen: AsyncIterable<ParseStreamEvent<T>>
): Promise<ParseStreamEvent<T>[]> {
  const events: ParseStreamEvent<T>[] = [];
  for await (const ev of gen) {
    events.push(ev);
  }
  return events;
}

function parseSseFrames(rawSse: string): Array<{ event: string; data: unknown }> {
  return rawSse
    .split("\n\n")
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      let event = "message";
      let dataStr = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) {
          event = line.slice("event:".length).trim();
        } else if (line.startsWith("data:")) {
          dataStr += line.slice("data:".length).trim();
        }
      }
      return {
        event,
        data: dataStr ? JSON.parse(dataStr) : null,
      };
    });
}

describe("AI & Deterministic Parsers + Onboarding Routes", () => {
  const originalSessionSecret = process.env.SESSION_SECRET;
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalGeminiModel = process.env.GEMINI_MODEL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_MODEL;

    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 10,
      resetInSeconds: 900,
    });
    mockDelCacheKeys.mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;
    if (originalGeminiModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = originalGeminiModel;
  });

  it("parses tests/fixtures/formato-dieta-exemplo.md preserving all meal slots, Casa vs RU options, typo normalization, and 2L water", () => {
    const raw = fs.readFileSync(
      path.join(process.cwd(), "tests/fixtures/formato-dieta-exemplo.md"),
      "utf8"
    );
    const plan = parseDietDeterministic(raw);

    expect(parsedDietPlanSchema.safeParse(plan).success).toBe(true);
    expect(plan.slots.map((s) => s.name)).toEqual([
      "Café da Manhã",
      "Lanche da Manhã",
      "Almoço",
      "Lanche da Tarde",
      "Jantar",
    ]);

    const cafe = plan.slots.find((s) => s.name === "Café da Manhã");
    expect(cafe?.dailyLimit).toBe(1);
    expect(cafe?.options.map((o) => o.title)).toEqual([
      "Pão com ovo",
      "Rap10 com carne",
      "Crepioca doce",
    ]);
    expect(cafe?.options[0].items).toHaveLength(5);

    const almoco = plan.slots.find((s) => s.name === "Almoço");
    expect(almoco?.options.map((o) => o.title)).toEqual(["Em casa", "RU"]);
    expect(almoco?.options[0].items[0]).toContain("frango grelhado");
    expect(almoco?.options[1].items[1]).toContain("Arroz");

    const lancheTarde = plan.slots.find((s) => s.name === "Lanche da Tarde");
    expect(lancheTarde?.timeHint).toBe("Pré ou pós treino");
    expect(lancheTarde?.options.map((o) => o.title)).toEqual([
      "Opção 1 (Sanduíche doce)",
      "Opção 2 (Wrap salgado)",
      "Cookie",
    ]);
    // Normalizes "dbbRap10" typo cleanly to "Rap10"
    expect(lancheTarde?.options[1].items[0]).toContain("Rap10");
    expect(lancheTarde?.options[1].items[0]).not.toContain("dbbRap10");

    expect(plan.dailyWaterGoalMl).toBe(2000);
    expect(plan.weeklyFreeMealsLimit).toBe(1);
    expect(plan.freeMealNotes.some((n) => n.includes("Churrasco"))).toBe(true);
  });

  it("handles markdown diet headings, liter/ml water variants, free meal counts, and direct slot bullets", () => {
    const raw = `## Desjejum (07:30)
- 2 ovos cozidos
- 1 banana

## Almoço
### Frango com arroz
- 150g frango
- 100g arroz

*Observações*
- 2 refeições livres por semana
- Meta de 2,5L de água por dia`;

    const plan = parseDietDeterministic(raw);
    expect(parsedDietPlanSchema.safeParse(plan).success).toBe(true);
    expect(plan.slots.map((s) => s.name)).toEqual(["Desjejum", "Almoço"]);
    expect(plan.slots[0].timeHint).toBe("07:30");
    expect(plan.slots[0].options[0].items).toEqual([
      "2 ovos cozidos",
      "1 banana",
    ]);
    expect(plan.dailyWaterGoalMl).toBe(2500);
    expect(plan.weeklyFreeMealsLimit).toBe(2);
  });

  it("parses strength split with explicit exercises, open muscle slots, and mirrored days", () => {
    const raw = `Segunda: Peito e Costas
• Supino Inclinado c/ Halteres 3x 6-10
• Puxada Frontal 3x 8-12
Quarta: 1 exercício de ombro, 1 de bíceps
Sábado: repetir treino de Segunda`;

    const routine = parseWorkoutDeterministic(raw);
    expect(parsedWorkoutRoutineSchema.safeParse(routine).success).toBe(true);
    expect(routine.days).toHaveLength(3);

    expect(routine.days[0].dayOfWeek).toBe(1);
    expect(routine.days[0].exercises[0].targetSets).toBe(3);
    expect(routine.days[0].exercises[0].targetReps).toBe("6-10");
    expect(routine.days[0].exercises[0].isOpenSlot).toBe(false);

    expect(routine.days[1].dayOfWeek).toBe(3);
    expect(
      routine.days[1].exercises.some(
        (e) => e.isOpenSlot && e.muscleGroup === "ombro"
      )
    ).toBe(true);
    expect(
      routine.days[1].exercises.some(
        (e) => e.isOpenSlot && e.muscleGroup === "bíceps"
      )
    ).toBe(true);

    expect(routine.days[2].dayOfWeek).toBe(6);
    expect(routine.days[2].mirrorsDayIndex).toBe(0);
  });

  it("parses hyphenated PT-BR weekday headers (Segunda-feira, Quarta-feira, Sexta-feira) without corrupting remainder", () => {
    const raw = `Segunda-feira: Supino 3x 8
Terça-feira - Peito e Costas
• Puxada Frontal 3x 10
Quarta-feira: 1 exercício de ombro
Quinta-feira
• Agachamento 4x 8
Sexta-feira: Descanso`;

    const routine = parseWorkoutDeterministic(raw);
    expect(parsedWorkoutRoutineSchema.safeParse(routine).success).toBe(true);
    expect(routine.days).toHaveLength(4);

    expect(routine.days[0].dayOfWeek).toBe(1);
    expect(routine.days[0].label).toBe("Segunda: Supino 3x 8");
    expect(routine.days[0].exercises).toHaveLength(1);
    expect(routine.days[0].exercises[0].name).toBe("Supino");
    expect(routine.days[0].exercises[0].targetSets).toBe(3);
    expect(routine.days[0].exercises[0].targetReps).toBe("8");

    expect(routine.days[1].dayOfWeek).toBe(2);
    expect(routine.days[1].label).toBe("Terça: Peito e Costas");
    expect(routine.days[1].exercises[0].name).toBe("Puxada Frontal");

    expect(routine.days[2].dayOfWeek).toBe(3);
    expect(routine.days[2].exercises).toEqual([
      expect.objectContaining({
        isOpenSlot: true,
        muscleGroup: "ombro",
      }),
    ]);

    expect(routine.days[3].dayOfWeek).toBe(4);
    expect(routine.days[3].label).toBe("Quinta");
    expect(routine.days[3].exercises[0].name).toBe("Agachamento");
  });

  it("handles multi-count open slots, rest seconds, rest-day skipping, and strict Zod schema bounds", () => {
    const raw = `Treino Hypertrofia
Terça: Pernas
- Agachamento Livre 4x 8-10 (120s)
- 2 exercícios de panturrilha
Quinta: Descanso`;

    const routine = parseWorkoutDeterministic(raw);
    expect(routine.name).toBe("Treino Hypertrofia");
    expect(routine.days).toHaveLength(1);
    expect(routine.days[0].exercises[0].restSeconds).toBe(120);
    const openCalves = routine.days[0].exercises.filter(
      (e) => e.isOpenSlot && e.muscleGroup === "panturrilha"
    );
    expect(openCalves).toHaveLength(2);

    // Schema bounds, zero-width sanitization & cycle guards
    expect(parseInputSchema.safeParse({ rawText: "" }).success).toBe(false);
    expect(parseInputSchema.safeParse({ rawText: "\u200B\uFEFF" }).success).toBe(
      false
    );
    expect(
      parseInputSchema.safeParse({ rawText: "a".repeat(16_001) }).success
    ).toBe(false);
    expect(
      parseInputSchema.safeParse({ rawText: "ok", extra: "bad" }).success
    ).toBe(false);

    expect(
      parsedWorkoutRoutineSchema.safeParse({
        name: "Bad Self Mirror",
        days: [
          {
            dayOfWeek: 1,
            label: "Segunda",
            focusMuscles: [],
            mirrorsDayIndex: 0,
            exercises: [],
          },
        ],
      }).success
    ).toBe(false);

    expect(
      onboardingCommitSchema.safeParse({ userId: "hijack" }).success
    ).toBe(false);
    expect(onboardingCommitSchema.safeParse({}).success).toBe(false);
  });

  it("streams Gemini JSON chunks when GEMINI_API_KEY is present and falls back on missing key, timeout, or invalid Zod output", async () => {
    const sampleDietRaw = fs.readFileSync(
      path.join(process.cwd(), "tests/fixtures/formato-dieta-exemplo.md"),
      "utf8"
    );

    // 1. Default model check + missing API key deterministic fallback
    expect(getGeminiModel()).toBe("gemini-3.8-flash");
    const noKeyEvents = await collectEvents(streamDietParse(sampleDietRaw));
    expect(mockGenerateContentStream).not.toHaveBeenCalled();
    const noKeyParsed = noKeyEvents.find((e) => e.type === "parsed");
    expect(noKeyParsed?.type === "parsed" && noKeyParsed.source).toBe("deterministic");
    expect(noKeyEvents[noKeyEvents.length - 1]).toEqual({
      type: "done",
      source: "deterministic",
    });

    // 2. Successful Gemini streaming with GEMINI_MODEL override and onChunk callback
    process.env.GEMINI_API_KEY = "test-gemini-key";
    process.env.GEMINI_MODEL = "gemini-custom-test";
    const expectedPlan = parseDietDeterministic(sampleDietRaw);
    const jsonPayload = JSON.stringify(expectedPlan);
    const splitAt = Math.floor(jsonPayload.length / 2);

    mockGenerateContentStream.mockImplementationOnce(async () => {
      async function* gen() {
        yield { text: jsonPayload.slice(0, splitAt) };
        yield { text: jsonPayload.slice(splitAt) };
      }
      return gen();
    });

    const receivedChunks: string[] = [];
    const geminiEvents = await collectEvents(
      streamDietParse(sampleDietRaw, {
        onChunk: (chunk) => {
          receivedChunks.push(chunk);
        },
      })
    );

    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    const callArg = mockGenerateContentStream.mock.calls[0][0] as {
      model: string;
      config?: { abortSignal?: AbortSignal };
    };
    expect(callArg.model).toBe("gemini-custom-test");
    expect(callArg.config?.abortSignal).toBeInstanceOf(AbortSignal);
    expect(receivedChunks.join("")).toBe(jsonPayload);
    expect(
      geminiEvents.some((e) => e.type === "parsed" && e.source === "gemini")
    ).toBe(true);
    expect(geminiEvents[geminiEvents.length - 1]).toEqual({
      type: "done",
      source: "gemini",
    });

    // 3. Gemini timeout triggers AbortSignal and falls back cleanly to deterministic workout parser
    const workoutRaw = `Segunda: Peito\n• Supino Reto 3x 8-12\nQuarta: 1 exercício de ombro`;
    mockGenerateContentStream.mockImplementationOnce(
      async (params: { config?: { abortSignal?: AbortSignal } }) => {
        async function* slowGen() {
          await new Promise((_, reject) => {
            params.config?.abortSignal?.addEventListener("abort", () => {
              reject(new Error("Aborted"));
            });
          });
          yield { text: "{}" };
        }
        return slowGen();
      }
    );

    const timeoutEvents = await collectEvents(
      streamWorkoutParse(workoutRaw, { timeoutMs: 40 })
    );
    const timeoutParsed = timeoutEvents.find((e) => e.type === "parsed");
    expect(timeoutParsed?.type === "parsed" && timeoutParsed.source).toBe(
      "deterministic"
    );
    if (timeoutParsed?.type === "parsed") {
      expect(timeoutParsed.data.days).toHaveLength(2);
    }

    // 4. Gemini invalid Zod JSON falls back cleanly to deterministic parser
    mockGenerateContentStream.mockImplementationOnce(async () => {
      async function* badGen() {
        yield { text: '{"slots": [], "unexpectedField": true}' };
      }
      return badGen();
    });

    const invalidEvents = await collectEvents(streamDietParse(sampleDietRaw));
    const invalidParsed = invalidEvents.find((e) => e.type === "parsed");
    expect(invalidParsed?.type === "parsed" && invalidParsed.source).toBe(
      "deterministic"
    );
  });

  it("enforces CSRF, auth (including unpaired onboarding users), rate limits, 503 on Redis outage, and SSE streaming on parse routes", async () => {
    // 1. CSRF rejected with 403 + no-store
    const csrfRes = await parseDietPost(
      new NextRequest("http://localhost:3000/api/onboarding/parse-diet", {
        method: "POST",
        headers: { origin: "https://evil.com" },
        body: JSON.stringify({ rawText: "Almoço" }),
      })
    );
    expect(csrfRes.status).toBe(403);
    expect(csrfRes.headers.get("cache-control")).toBe("private, no-store");

    // 2. Unauthenticated rejected with 401
    const unauthRes = await parseWorkoutPost(
      new NextRequest("http://localhost:3000/api/onboarding/parse-workout", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
        },
        body: JSON.stringify({ rawText: "Segunda: Peito" }),
      })
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toBe("private, no-store");

    // 3. Redis outage -> 503
    const token = signAccessToken(
      { userId: "user-1", coupleId: null, sessionId: "sess-1" },
      TEST_SESSION_SECRET
    );
    mockQuery.mockResolvedValueOnce({ rows: [makeSessionRow()] });
    mockCheckRateLimit.mockRejectedValueOnce(new Error("Redis connection refused"));

    const redisErrRes = await parseDietPost(
      new NextRequest("http://localhost:3000/api/onboarding/parse-diet", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ rawText: "*Almoço*\n• Arroz" }),
      })
    );
    expect(redisErrRes.status).toBe(503);
    expect(redisErrRes.headers.get("cache-control")).toBe("private, no-store");

    // 4. Oversized rawText (> 16,000 chars) -> 400
    mockQuery.mockResolvedValueOnce({ rows: [makeSessionRow()] });
    const tooLongRes = await parseDietPost(
      new NextRequest("http://localhost:3000/api/onboarding/parse-diet", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ rawText: "x".repeat(16_001) }),
      })
    );
    expect(tooLongRes.status).toBe(400);
    expect(tooLongRes.headers.get("cache-control")).toBe("private, no-store");

    // 5. Unpaired user streams SSE parsed diet plan cleanly
    mockQuery.mockResolvedValueOnce({ rows: [makeSessionRow()] });
    const sampleDietRaw = fs.readFileSync(
      path.join(process.cwd(), "tests/fixtures/formato-dieta-exemplo.md"),
      "utf8"
    );
    const sseDietRes = await parseDietPost(
      new NextRequest("http://localhost:3000/api/onboarding/parse-diet", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ rawText: sampleDietRaw }),
      })
    );
    expect(sseDietRes.status).toBe(200);
    expect(sseDietRes.headers.get("content-type")).toContain("text/event-stream");
    expect(sseDietRes.headers.get("cache-control")).toBe("private, no-store");
    const dietFrames = parseSseFrames(await sseDietRes.text());
    const parsedDietFrame = dietFrames.find((f) => f.event === "parsed");
    expect(parsedDietFrame).toBeDefined();
    expect(dietFrames.some((f) => f.event === "done")).toBe(true);

    // 6. Unpaired user streams SSE parsed workout routine cleanly
    mockQuery.mockResolvedValueOnce({ rows: [makeSessionRow()] });
    const sseWorkoutRes = await parseWorkoutPost(
      new NextRequest("http://localhost:3000/api/onboarding/parse-workout", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({
          rawText:
            "Segunda: Peito\n• Supino 3x 8-12\nSábado: repetir treino de Segunda",
        }),
      })
    );
    expect(sseWorkoutRes.status).toBe(200);
    expect(sseWorkoutRes.headers.get("content-type")).toContain(
      "text/event-stream"
    );
    const workoutFrames = parseSseFrames(await sseWorkoutRes.text());
    expect(workoutFrames.some((f) => f.event === "parsed")).toBe(true);
    expect(workoutFrames.some((f) => f.event === "done")).toBe(true);
  });

  it("commits onboarding plans inside a transaction, resolves mirrored day UUIDs, invalidates today cache, and rotates refreshed cookies", async () => {
    const refreshToken = "valid-refresh-token-onboarding-commit";
    const refreshHash = sha256Hex(refreshToken);

    const sampleDietRaw = fs.readFileSync(
      path.join(process.cwd(), "tests/fixtures/formato-dieta-exemplo.md"),
      "utf8"
    );
    const dietPlan = parseDietDeterministic(sampleDietRaw);
    const rawWorkoutText = `Segunda: Peito e Costas
• Supino Inclinado c/ Halteres 3x 6-10
Quarta: 1 exercício de ombro
Sábado: repetir treino de Segunda`;
    const workoutRoutine = parseWorkoutDeterministic(rawWorkoutText);

    // 1. Validation error (400) before DB mutation
    const validToken = signAccessToken(
      { userId: "user-1", coupleId: null, sessionId: "sess-1" },
      TEST_SESSION_SECRET
    );
    mockQuery.mockResolvedValueOnce({ rows: [makeSessionRow()] });
    const badCommitRes = await commitPost(
      new NextRequest("http://localhost:3000/api/onboarding/commit", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${validToken}`,
        },
        body: JSON.stringify({}),
      })
    );
    expect(badCommitRes.status).toBe(400);
    expect(badCommitRes.headers.get("cache-control")).toBe("private, no-store");

    // 2. Valid commit with expired access token + refresh cookie rotation
    const expiredAccess = signAccessToken(
      { userId: "user-1", coupleId: null, sessionId: "sess-1" },
      TEST_SESSION_SECRET,
      -60
    );

    const executedCalls: Array<{ sql: string; params?: unknown[] }> = [];
    let daySeq = 0;
    let slotSeq = 0;

    // First transaction: auth-guard refresh rotation
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM sessions") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: "sess-1",
                  user_id: "user-1",
                  refresh_token_hash: refreshHash,
                  ip_hash: hashSignal("untrusted-client"),
                  user_agent_hash: hashSignal("unknown"),
                  expires_at: new Date(Date.now() + 86_400_000).toISOString(),
                  revoked_at: null,
                },
              ],
            };
          }
          if (sql.includes("FROM couples")) return { rows: [] };
          if (sql.includes("UPDATE sessions")) return { rows: [{ id: "sess-1" }] };
          if (sql.includes("INSERT INTO sessions")) return { rows: [{ id: "sess-2" }] };
          return { rows: [] };
        }),
      })
    );

    // Second transaction: onboarding commit
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          executedCalls.push({ sql, params });
          if (sql.includes("INSERT INTO diet_plans")) {
            return { rows: [{ id: "diet-plan-1" }] };
          }
          if (sql.includes("INSERT INTO meal_slots")) {
            slotSeq += 1;
            return { rows: [{ id: `slot-${slotSeq}` }] };
          }
          if (sql.includes("INSERT INTO meal_options")) {
            return { rows: [{ id: "opt-1" }] };
          }
          if (sql.includes("INSERT INTO workout_routines")) {
            return { rows: [{ id: "routine-1" }] };
          }
          if (sql.includes("INSERT INTO workout_days")) {
            daySeq += 1;
            return { rows: [{ id: `day-uuid-${daySeq}` }] };
          }
          if (sql.includes("INSERT INTO workout_exercises")) {
            return { rows: [{ id: "ex-1" }] };
          }
          return { rows: [] };
        }),
      })
    );

    const commitRes = await commitPost(
      new NextRequest("http://localhost:3000/api/onboarding/commit", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${expiredAccess}; ${REFRESH_COOKIE_NAME}=${refreshToken}`,
        },
        body: JSON.stringify({
          dietPlan,
          rawDietText: sampleDietRaw,
          workoutRoutine,
          rawWorkoutText,
          dailyKcalTarget: 2100,
        }),
      })
    );

    expect(commitRes.status).toBe(201);
    expect(commitRes.headers.get("cache-control")).toBe("private, no-store");
    const commitBody = await commitRes.json();
    expect(commitBody.dietPlanId).toBe("diet-plan-1");
    expect(commitBody.workoutRoutineId).toBe("routine-1");
    expect(commitBody.onboardingCompleted).toBe(true);

    // Deactivates old plans/routines, inserts mirrored day referencing day-uuid-1, updates user
    expect(
      executedCalls.some(
        (c) =>
          c.sql.includes("UPDATE diet_plans") &&
          c.sql.includes("is_active = false") &&
          c.params?.[0] === "user-1"
      )
    ).toBe(true);
    expect(
      executedCalls.some(
        (c) =>
          c.sql.includes("UPDATE workout_routines") &&
          c.sql.includes("is_active = false") &&
          c.params?.[0] === "user-1"
      )
    ).toBe(true);
    const saturdayDayInsert = executedCalls.filter((c) =>
      c.sql.includes("INSERT INTO workout_days")
    )[2];
    expect(saturdayDayInsert?.params).toContain("day-uuid-1");

    const userUpdate = executedCalls.find((c) =>
      c.sql.includes("UPDATE users")
    );
    expect(userUpdate?.sql).toContain("onboarding_completed = true");
    expect(userUpdate?.params).toContain(2000);
    expect(userUpdate?.params).toContain(2100);

    // Invalidates today:<userId> cache & attaches rotated cookies
    expect(mockDelCacheKeys).toHaveBeenCalledWith("today:user-1");
    expect(commitRes.cookies.get(ACCESS_COOKIE_NAME)?.httpOnly).toBe(true);
    expect(commitRes.cookies.get(REFRESH_COOKIE_NAME)?.httpOnly).toBe(true);
  });

  it("supports partial diet-only and workout-only commits in onboardingCommitSchema and POST /api/onboarding/commit", async () => {
    const sampleDietRaw = fs.readFileSync(
      path.join(process.cwd(), "tests/fixtures/formato-dieta-exemplo.md"),
      "utf8"
    );
    const dietPlan = parseDietDeterministic(sampleDietRaw);
    const workoutRoutine = parseWorkoutDeterministic(
      "Segunda: Peito\n• Supino Reto 3x 8-12"
    );

    expect(onboardingCommitSchema.safeParse({ dietPlan }).success).toBe(true);
    expect(onboardingCommitSchema.safeParse({ workoutRoutine }).success).toBe(true);
    expect(onboardingCommitSchema.safeParse({}).success).toBe(false);

    const token = signAccessToken(
      { userId: "user-1", coupleId: "couple-1", sessionId: "sess-1" },
      TEST_SESSION_SECRET
    );

    // 1. Diet-only partial commit: deactivates/inserts diet_plans, leaves workout_routines untouched
    const dietCalls: string[] = [];
    mockQuery.mockResolvedValueOnce({
      rows: [makeSessionRow({ couple_id: "couple-1" })],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          dietCalls.push(sql);
          if (sql.includes("INSERT INTO diet_plans")) {
            return { rows: [{ id: "diet-only-1" }] };
          }
          if (sql.includes("INSERT INTO meal_slots")) {
            return { rows: [{ id: "slot-only-1" }] };
          }
          if (sql.includes("UPDATE users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          return { rows: [] };
        }),
      })
    );

    const dietOnlyRes = await commitPost(
      new NextRequest("http://localhost:3000/api/onboarding/commit", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ dietPlan }),
      })
    );
    expect(dietOnlyRes.status).toBe(201);
    const dietOnlyBody = await dietOnlyRes.json();
    expect(dietOnlyBody.dietPlanId).toBe("diet-only-1");
    expect(dietOnlyBody.workoutRoutineId).toBeNull();
    expect(dietCalls.some((s) => s.includes("workout_routines"))).toBe(false);
    expect(dietCalls.some((s) => s.includes("INSERT INTO diet_plans"))).toBe(true);

    // 2. Workout-only partial commit: deactivates/inserts workout_routines, leaves diet_plans untouched
    const workoutCalls: string[] = [];
    mockQuery.mockResolvedValueOnce({
      rows: [makeSessionRow({ couple_id: "couple-1" })],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          workoutCalls.push(sql);
          if (sql.includes("INSERT INTO workout_routines")) {
            return { rows: [{ id: "routine-only-1" }] };
          }
          if (sql.includes("INSERT INTO workout_days")) {
            return { rows: [{ id: "day-only-1" }] };
          }
          if (sql.includes("UPDATE users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          return { rows: [] };
        }),
      })
    );

    const workoutOnlyRes = await commitPost(
      new NextRequest("http://localhost:3000/api/onboarding/commit", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ workoutRoutine }),
      })
    );
    expect(workoutOnlyRes.status).toBe(201);
    const workoutOnlyBody = await workoutOnlyRes.json();
    expect(workoutOnlyBody.dietPlanId).toBeNull();
    expect(workoutOnlyBody.workoutRoutineId).toBe("routine-only-1");
    expect(workoutCalls.some((s) => s.includes("diet_plans"))).toBe(false);
    expect(workoutCalls.some((s) => s.includes("INSERT INTO workout_routines"))).toBe(
      true
    );
  });

  it("strips ```json and ``` markdown code fences from Gemini stream output before JSON.parse", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key";
    const sampleDietRaw = fs.readFileSync(
      path.join(process.cwd(), "tests/fixtures/formato-dieta-exemplo.md"),
      "utf8"
    );
    const expectedDiet = parseDietDeterministic(sampleDietRaw);
    const fencedDiet = `\`\`\`json\n${JSON.stringify(expectedDiet, null, 2)}\n\`\`\``;

    mockGenerateContentStream.mockImplementationOnce(async () => {
      async function* gen() {
        yield { text: fencedDiet.slice(0, 40) };
        yield { text: fencedDiet.slice(40) };
      }
      return gen();
    });

    const dietEvents = await collectEvents(streamDietParse(sampleDietRaw));
    const dietParsed = dietEvents.find((e) => e.type === "parsed");
    expect(dietParsed?.type === "parsed" && dietParsed.source).toBe("gemini");

    const expectedWorkout = parseWorkoutDeterministic("Segunda: Peito\n• Supino Reto 3x 8-12");
    const bareFencedWorkout = `\`\`\`\n${JSON.stringify(expectedWorkout)}\n\`\`\``;
    mockGenerateContentStream.mockImplementationOnce(async () => {
      async function* gen() {
        yield { text: bareFencedWorkout };
      }
      return gen();
    });

    const workoutEvents = await collectEvents(
      streamWorkoutParse("Segunda: Peito\n• Supino Reto 3x 8-12")
    );
    const workoutParsed = workoutEvents.find((e) => e.type === "parsed");
    expect(workoutParsed?.type === "parsed" && workoutParsed.source).toBe("gemini");
  });
});
