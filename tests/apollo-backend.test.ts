import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const mockQuery = vi.fn();
const mockWithTransaction = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockDelCacheKeys = vi.fn();

vi.mock("@/lib/db/pool", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
  getPool: () => ({ query: (...args: unknown[]) => mockQuery(...args) }),
}));

vi.mock("@/lib/cache/redis", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  getCachedJson: async () => null,
  setCachedJson: async () => undefined,
  delCacheKeys: (...args: unknown[]) => mockDelCacheKeys(...args),
  getRedis: () => null,
}));

import { FOOD_CATEGORIES, FOOD_SOURCES } from "../src/lib/diet/food-taxonomy";
import { getRequestSignals, signAccessToken } from "../src/lib/security/session";
import { GET as foodsGet, POST as foodsPost } from "../src/app/api/diet/foods/route";
import { POST as publicWaterPost } from "../src/app/api/water/logs/route";
import { POST as apolloWaterPost } from "../src/app/api/internal/apollo/water-logs/route";
import { POST as apolloMealPost } from "../src/app/api/internal/apollo/meal-logs/route";
import { POST as apolloWorkoutPost } from "../src/app/api/internal/apollo/workout-sessions/route";
import { POST as apolloCoupleWorkoutPost } from "../src/app/api/internal/apollo/couple-workouts/route";

const SERVICE_KEY = "apollo-test-service-key-0123456789abcdef";
const USER = "11111111-1111-4111-8111-111111111111";
const COUPLE = "44444444-4444-4444-8444-444444444444";
const SESSION = "55555555-5555-4555-8555-555555555555";

function apolloRequest(
  route: string,
  body: unknown,
  { key = SERVICE_KEY, userId = USER }: { key?: string | null; userId?: string | null } = {}
) {
  return new NextRequest(`http://localhost:3000/api/internal/apollo/${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "python-httpx/0.28",
      ...(key === null ? {} : { Authorization: `Bearer ${key}` }),
      ...(userId === null ? {} : { "X-Apollo-User-Id": userId }),
    },
    body: JSON.stringify(body),
  });
}

function mockDb({ userExists = true, coupleId = COUPLE as string | null } = {}) {
  mockQuery.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM users u") && sql.includes("LEFT JOIN couples")) {
      return { rows: userExists ? [{ id: USER, couple_id: coupleId }] : [] };
    }
    if (sql.includes("FROM sessions s")) {
      const signals = getRequestSignals(
        new Request("http://localhost:3000", { headers: { "User-Agent": "vitest" } })
      );
      return {
        rows: [
          {
            id: SESSION,
            user_id: USER,
            ip_hash: signals.ipHash,
            user_agent_hash: signals.userAgentHash,
            expires_at: new Date(Date.now() + 86_400_000),
            revoked_at: null,
            couple_id: COUPLE,
          },
        ],
      };
    }
    if (sql.includes("FROM users")) {
      return { rows: [{ timezone: "America/Sao_Paulo", daily_water_goal_ml: 2500 }] };
    }
    if (sql.includes("INSERT INTO water_logs")) {
      return {
        rows: [{ id: "w1", amount_ml: 300, logged_date: "2026-12-18", created_at: new Date() }],
      };
    }
    if (sql.includes("SUM(amount_ml)")) return { rows: [{ total_ml: 300 }] };
    return { rows: [] };
  });
}

const ENDPOINTS = [
  ["water-logs", apolloWaterPost],
  ["meal-logs", apolloMealPost],
  ["workout-sessions", apolloWorkoutPost],
  ["couple-workouts", apolloCoupleWorkoutPost],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APOLLO_SERVICE_KEY = SERVICE_KEY;
  mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 10, resetInSeconds: 60 });
  mockDb();
});

afterEach(() => {
  delete process.env.APOLLO_SERVICE_KEY;
});

describe("Apollo internal endpoints", () => {
  it.each(ENDPOINTS)("%s rejects a missing or wrong service key without touching the DB", async (route, post) => {
    expect((await post(apolloRequest(route, {}, { key: null }))).status).toBe(401);
    expect((await post(apolloRequest(route, {}, { key: "wrong" }))).status).toBe(401);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(mockWithTransaction).not.toHaveBeenCalled();
  });

  it.each([undefined, "", "too-short"])("fails closed with 503 when the configured key is %j", async (configured) => {
    if (configured === undefined) delete process.env.APOLLO_SERVICE_KEY;
    else process.env.APOLLO_SERVICE_KEY = configured;
    const res = await apolloWaterPost(
      apolloRequest("water-logs", { amountMl: 300 }, { key: configured || "x" })
    );
    expect(res.status).toBe(503);
  });

  it("rejects an invalid user id with 400 and an unknown user with 404", async () => {
    const body = { amountMl: 300 };
    expect((await apolloWaterPost(apolloRequest("water-logs", body, { userId: null }))).status).toBe(400);
    expect((await apolloWaterPost(apolloRequest("water-logs", body, { userId: "nope" }))).status).toBe(400);
    mockDb({ userExists: false });
    expect((await apolloWaterPost(apolloRequest("water-logs", body))).status).toBe(404);
  });

  it("writes on behalf of the user through the app's own handler, without a session lookup", async () => {
    const res = await apolloWaterPost(apolloRequest("water-logs", { amountMl: 300 }));
    expect(res.status).toBe(201);
    expect((await res.json()).totalMl).toBe(300);

    const insert = mockQuery.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO water_logs"));
    expect(insert?.[1][0]).toBe(USER);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(expect.stringContaining(`today:${USER}:`));
    expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes("sessions"))).toBe(false);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("still requires a couple for meals, workouts and couple workouts", async () => {
    mockDb({ coupleId: null });
    for (const [route, post] of ENDPOINTS.slice(1)) {
      expect((await post(apolloRequest(route, {}))).status, route).toBe(403);
    }
  });

  it("still validates the public route's body schema", async () => {
    const res = await apolloMealPost(apolloRequest("meal-logs", { userId: USER }));
    expect(res.status).toBe(400);
  });

  it("does not let the service key authenticate on public routes", async () => {
    const res = await publicWaterPost(apolloRequest("water-logs", { amountMl: 300 }));
    expect(res.status).toBe(401);
  });
});

describe("Foods taxonomy (migration 009)", () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), "sql/009_foods_categories_search.sql"),
    "utf8"
  );

  function checkValues(constraint: string): string[] {
    const block = sql.match(new RegExp(`ADD CONSTRAINT ${constraint}[\\s\\S]*?;`))?.[0] ?? "";
    return [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  }

  it("keeps the API taxonomy identical to the database constraints", () => {
    expect(checkValues("foods_category_check").sort()).toEqual([...FOOD_CATEGORIES].sort());
    expect(checkValues("foods_source_check").sort()).toEqual([...FOOD_SOURCES].sort());
  });

  function userRequest(url: string, init: { method?: string; body?: string } = {}) {
    return new NextRequest(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${signAccessToken({ userId: USER, coupleId: COUPLE, sessionId: SESSION })}`,
        "X-Tandem-Client": "ios",
        "User-Agent": "vitest",
        "Content-Type": "application/json",
      },
    });
  }

  it("accepts the new categories as a list filter and when creating a food", async () => {
    const list = await foodsGet(
      userRequest(`http://localhost:3000/api/diet/foods?category=${encodeURIComponent("Verduras e legumes")}`)
    );
    expect(list.status).toBe(200);

    await foodsPost(
      userRequest("http://localhost:3000/api/diet/foods", {
        method: "POST",
        body: JSON.stringify({
          name: "Creatina",
          category: "Suplementos",
          kcalPer100g: 0,
          proteinPer100g: 0,
          carbsPer100g: 0,
          fatPer100g: 0,
        }),
      })
    );
    const insert = mockQuery.mock.calls.find(([q]) => String(q).includes("INSERT INTO foods"));
    expect(insert?.[1]).toContain("Suplementos");
  });

  it("searches names, brands and aliases ignoring accents", async () => {
    await foodsGet(userRequest("http://localhost:3000/api/diet/foods?q=acucar"));
    const select = String(mockQuery.mock.calls.find(([q]) => String(q).includes("FROM foods"))?.[0]);
    expect(select.match(/immutable_unaccent\(LOWER\(/g)?.length).toBeGreaterThanOrEqual(6);
  });
});
