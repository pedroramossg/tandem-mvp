import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockQuery = vi.fn();
const mockWithTransaction = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockDelCacheKeys = vi.fn();

vi.mock("@/lib/db/pool", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
}));

vi.mock("@/lib/cache/redis", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  delCacheKeys: (...args: unknown[]) => mockDelCacheKeys(...args),
  getCachedJson: vi.fn().mockResolvedValue(null),
  setCachedJson: vi.fn().mockResolvedValue(undefined),
}));

import { PATCH as mePatch } from "../src/app/api/auth/me/route";
import { GET as dietLogsGet } from "../src/app/api/diet/logs/route";
import { GET as workoutRoutineGet } from "../src/app/api/workouts/routine/route";
import { safeRandomUuid } from "../src/lib/client-uuid";
import {
  ACCESS_COOKIE_NAME,
  hashSignal,
  signAccessToken,
} from "../src/lib/security/session";

const TEST_SESSION_SECRET = "test-secret-32-chars-minimum-123456";
const USER_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COUPLE_A_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_A_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function makeCookie() {
  const token = signAccessToken(
    { userId: USER_A_ID, coupleId: COUPLE_A_ID, sessionId: SESSION_A_ID },
    TEST_SESSION_SECRET
  );
  return `${ACCESS_COOKIE_NAME}=${token}`;
}

function mockActiveSession() {
  mockQuery.mockResolvedValueOnce({
    rows: [
      {
        id: SESSION_A_ID,
        user_id: USER_A_ID,
        ip_hash: hashSignal("untrusted-client"),
        user_agent_hash: hashSignal("unknown"),
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        revoked_at: null,
        couple_id: COUPLE_A_ID,
      },
    ],
  });
}

describe("Task 10 App Support Routes (PATCH /api/auth/me, GET /api/diet/logs, GET /api/workouts/routine)", () => {
  const originalSessionSecret = process.env.SESSION_SECRET;
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 29,
      resetInSeconds: 900,
    });
    mockDelCacheKeys.mockResolvedValue(undefined);
    mockQuery.mockResolvedValue({ rows: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
  });

  it("enforces CSRF, strict validation, and saves preferences on PATCH /api/auth/me (invalidating old and new timezone cache keys)", async () => {
    vi.useFakeTimers();
    // 2026-11-22T01:30:00Z -> 2026-11-21 22:30 in America/Sao_Paulo, 2026-11-22 10:30 in Asia/Tokyo
    vi.setSystemTime(new Date("2026-11-22T01:30:00.000Z"));

    // 1. CSRF mismatch -> 403
    const csrfRes = await mePatch(
      new NextRequest("http://localhost:3000/api/auth/me", {
        method: "PATCH",
        headers: { origin: "https://evil.com", cookie: makeCookie() },
        body: JSON.stringify({ dailyWaterGoalMl: 2500 }),
      })
    );
    expect(csrfRes.status).toBe(403);

    // 2. Invalid reminder format -> 400
    mockActiveSession();
    const invalidRes = await mePatch(
      new NextRequest("http://localhost:3000/api/auth/me", {
        method: "PATCH",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeCookie(),
        },
        body: JSON.stringify({
          notificationPrefs: {
            mealReminders: ["25:99"],
            streakWarningHour: 20,
            pushPartnerEvents: true,
          },
        }),
      })
    );
    expect(invalidRes.status).toBe(400);

    // 3. Valid update persists and invalidates both old and new timezone today caches
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: USER_A_ID,
          email: "pedro@tandem.app",
          display_name: "Pedro",
          avatar_url: null,
          prev_timezone: "America/Sao_Paulo",
          timezone: "Asia/Tokyo",
          daily_water_goal_ml: 2500,
          daily_kcal_target: 2200,
          notification_prefs: {
            mealReminders: ["09:00", "13:00"],
            streakWarningHour: 21,
            pushPartnerEvents: false,
          },
          onboarding_completed: true,
          created_at: new Date().toISOString(),
        },
      ],
    });

    const okRes = await mePatch(
      new NextRequest("http://localhost:3000/api/auth/me", {
        method: "PATCH",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeCookie(),
        },
        body: JSON.stringify({
          timezone: "Asia/Tokyo",
          dailyWaterGoalMl: 2500,
          dailyKcalTarget: 2200,
          notificationPrefs: {
            mealReminders: ["13:00", "09:00", "09:00"],
            streakWarningHour: 21,
            pushPartnerEvents: false,
          },
        }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    const okJson = await okRes.json();
    expect(okJson.user.dailyWaterGoalMl).toBe(2500);
    expect(okJson.user.timezone).toBe("Asia/Tokyo");
    expect(okJson.user.notificationPrefs.streakWarningHour).toBe(21);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(
      `today:${USER_A_ID}:2026-11-21`,
      `today:${USER_A_ID}:2026-11-22`
    );

    // 4. Rejects unsupported accentColor values and persists valid appearance preferences
    mockActiveSession();
    const badAccentRes = await mePatch(
      new NextRequest("http://localhost:3000/api/auth/me", {
        method: "PATCH",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeCookie(),
        },
        body: JSON.stringify({ accentColor: "pink" }),
      })
    );
    expect(badAccentRes.status).toBe(400);

    mockDelCacheKeys.mockClear();
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: USER_A_ID,
          email: "pedro@tandem.app",
          display_name: "Pedro",
          avatar_url: null,
          accent_color: "blue",
          avatar_ring_color: "pink",
          prev_timezone: "Asia/Tokyo",
          timezone: "Asia/Tokyo",
          daily_water_goal_ml: 2500,
          daily_kcal_target: 2200,
          notification_prefs: {
            mealReminders: ["09:00", "13:00"],
            streakWarningHour: 21,
            pushPartnerEvents: false,
          },
          onboarding_completed: true,
          created_at: new Date().toISOString(),
          couple_id: COUPLE_A_ID,
        },
      ],
    });

    const appearanceRes = await mePatch(
      new NextRequest("http://localhost:3000/api/auth/me", {
        method: "PATCH",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeCookie(),
        },
        body: JSON.stringify({ accentColor: "blue", avatarRingColor: "pink" }),
      })
    );
    expect(appearanceRes.status).toBe(200);
    const appearanceJson = await appearanceRes.json();
    expect(appearanceJson.user.accentColor).toBe("blue");
    expect(appearanceJson.user.avatarRingColor).toBe("pink");

    const updateCall = mockQuery.mock.calls.at(-1);
    expect(updateCall?.[1]?.slice(9, 11)).toEqual(["blue", "pink"]);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`feed:${COUPLE_A_ID}:p1`);
  });

  it("validates date parameter and returns diet plan + logs on GET /api/diet/logs", async () => {
    mockActiveSession();
    const badDateRes = await dietLogsGet(
      new NextRequest("http://localhost:3000/api/diet/logs?date=2026-02-31", {
        headers: { cookie: makeCookie() },
      })
    );
    expect(badDateRes.status).toBe(400);

    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [{ timezone: "America/Sao_Paulo", daily_water_goal_ml: 2000 }],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            plan_id: "d1",
            raw_text: "*Café da Manhã*",
            weekly_free_meals_limit: 1,
            slot_id: "s1",
            slot_name: "Café da Manhã",
            time_hint: "08:00",
            slot_sort_order: 0,
            daily_limit: 1,
            option_id: "o1",
            option_title: "Pão com ovo",
            items_json: ["2 ovos"],
            est_calories: 320,
            est_protein_g: 20,
            est_carbs_g: 30,
            est_fat_g: 12,
            option_sort_order: 0,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ count: 0 }] })
      .mockResolvedValueOnce({ rows: [{ total_ml: 750 }] });

    const okRes = await dietLogsGet(
      new NextRequest("http://localhost:3000/api/diet/logs?date=2026-11-20", {
        headers: { cookie: makeCookie() },
      })
    );
    expect(okRes.status).toBe(200);
    const json = await okRes.json();
    expect(json.date).toBe("2026-11-20");
    expect(json.plan.slots).toHaveLength(1);
    expect(json.water.totalMl).toBe(750);
  });

  it("returns active workout routine days and exercises on GET /api/workouts/routine", async () => {
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({ rows: [{ timezone: "America/Sao_Paulo" }] })
      .mockResolvedValueOnce({
        rows: [
          {
            routine_id: "r1",
            routine_name: "Treino Força Casal",
            raw_text: "Segunda: Peito",
            day_id: "day1",
            day_of_week: 1,
            day_label: "Peito e Costas",
            focus_muscles: ["peito", "costas"],
            mirrors_day_id: null,
            day_sort_order: 0,
            exercise_id: "ex1",
            exercise_name: "Supino Reto",
            muscle_group: "peito",
            target_sets: 3,
            target_reps: "8-10",
            rest_seconds: 90,
            is_open_slot: false,
            notes: null,
          },
        ],
      });

    const res = await workoutRoutineGet(
      new NextRequest("http://localhost:3000/api/workouts/routine", {
        headers: { cookie: makeCookie() },
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const json = await res.json();
    expect(json.routine.name).toBe("Treino Força Casal");
    expect(json.routine.days).toHaveLength(1);
    expect(json.routine.days[0].exercises[0].name).toBe("Supino Reto");
  });

  it("generates valid v4 UUIDs in safeRandomUuid even when crypto.randomUUID is unavailable", () => {
    const uuidV4Re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    expect(safeRandomUuid()).toMatch(uuidV4Re);

    const originalRandomUuid = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      value: undefined,
      configurable: true,
    });
    try {
      const fallbackUuid = safeRandomUuid();
      expect(fallbackUuid).toMatch(uuidV4Re);
    } finally {
      Object.defineProperty(globalThis.crypto, "randomUUID", {
        value: originalRandomUuid,
        configurable: true,
      });
    }
  });
});

