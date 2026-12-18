import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockQuery = vi.fn();
const mockWithTransaction = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockGetCachedJson = vi.fn();
const mockSetCachedJson = vi.fn();
const mockDelCacheKeys = vi.fn();

vi.mock("@/lib/db/pool", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
  getPool: () => ({ query: (...args: unknown[]) => mockQuery(...args) }),
}));

vi.mock("@/lib/cache/redis", () => ({
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  getCachedJson: (...args: unknown[]) => mockGetCachedJson(...args),
  setCachedJson: (...args: unknown[]) => mockSetCachedJson(...args),
  delCacheKeys: (...args: unknown[]) => mockDelCacheKeys(...args),
  getRedis: () => null,
}));

import {
  computeDayCompletion,
  computeMidnightRolloverState,
  applyConcurrentSafeCheckIn,
  applyAtomicStreakCheckIn,
  evaluateUserDayCompletion,
  processMidnightRollover,
  computeApolloState,
  getLocalDateInfo,
  computeWorkoutVolumeKg,
  type QueryableClient,
} from "../src/lib/streak/engine";
import { runHourlyNotificationCheck } from "../src/lib/push/sweep";
import { EXERCISE_CATALOG, searchExercises } from "../src/lib/catalog/exercises";
import * as pushQueueModule from "../src/lib/push/queue";
import { GET as todayGet } from "../src/app/api/today/route";
import { POST as dietLogsPost, DELETE as dietLogsDelete } from "../src/app/api/diet/logs/route";
import { POST as waterLogsPost } from "../src/app/api/water/logs/route";
import { GET as workoutCatalogGet } from "../src/app/api/workouts/catalog/route";
import {
  GET as workoutSessionsGet,
  POST as workoutSessionsPost,
} from "../src/app/api/workouts/sessions/route";
import { POST as cronRolloverPost } from "../src/app/api/internal/cron/rollover/route";
import {
  ACCESS_COOKIE_NAME,
  hashSignal,
  signAccessToken,
} from "../src/lib/security/session";

const TEST_SESSION_SECRET = "test-secret-32-chars-minimum-123456";
const TEST_CRON_SECRET = "cron-internal-secret-value-2026";
const USER_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const COUPLE_A_ID = "11111111-1111-4111-8111-111111111111";
const COUPLE_B_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_A_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SLOT_A_ID = "33333333-3333-4333-8333-333333333333";
const OPTION_A_ID = "44444444-4444-4444-8444-444444444444";
const DAY_A_ID = "55555555-5555-4555-8555-555555555555";
const LOG_B_ID = "66666666-6666-4666-8666-666666666666";

function makeAuthCookie(userId = USER_A_ID, coupleId: string | null = COUPLE_A_ID, sessionId = SESSION_A_ID) {
  const token = signAccessToken(
    { userId, coupleId, sessionId },
    TEST_SESSION_SECRET
  );
  return `${ACCESS_COOKIE_NAME}=${token}`;
}

function mockActiveSession(options: {
  userId?: string;
  coupleId?: string | null;
  sessionId?: string;
} = {}) {
  mockQuery.mockResolvedValueOnce({
    rows: [
      {
        id: options.sessionId ?? SESSION_A_ID,
        user_id: options.userId ?? USER_A_ID,
        ip_hash: hashSignal("untrusted-client"),
        user_agent_hash: hashSignal("unknown"),
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        revoked_at: null,
        couple_id: options.coupleId !== undefined ? options.coupleId : COUPLE_A_ID,
      },
    ],
  });
}

describe("Streak Engine & Race Protection", () => {
  const originalSessionSecret = process.env.SESSION_SECRET;
  const originalCronSecret = process.env.CRON_SECRET;
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";

    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 50,
      resetInSeconds: 900,
    });
    mockGetCachedJson.mockResolvedValue(null);
    mockSetCachedJson.mockResolvedValue(undefined);
    mockDelCacheKeys.mockResolvedValue(undefined);
    mockQuery.mockResolvedValue({ rows: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
    if (originalCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalCronSecret;
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
  });

  it("requires >=80% meals plus workout only on scheduled workout days", () => {
    expect(computeDayCompletion({ loggedSlots: 4, totalActiveSlots: 5, hasScheduledWorkoutToday: false, finishedWorkoutsToday: 0 })).toBe(true);
    expect(computeDayCompletion({ loggedSlots: 4, totalActiveSlots: 5, hasScheduledWorkoutToday: true, finishedWorkoutsToday: 0 })).toBe(false);
    expect(computeDayCompletion({ loggedSlots: 4, totalActiveSlots: 5, hasScheduledWorkoutToday: true, finishedWorkoutsToday: 1 })).toBe(true);
    expect(computeDayCompletion({ loggedSlots: 3, totalActiveSlots: 5, hasScheduledWorkoutToday: false, finishedWorkoutsToday: 0 })).toBe(false);

    // Zero active slots should never falsely complete a day
    expect(computeDayCompletion({ loggedSlots: 0, totalActiveSlots: 0, hasScheduledWorkoutToday: false, finishedWorkoutsToday: 0 })).toBe(false);

    // Free meal within weekly limit counts toward 80% adherence (both with explicit freeMealsToday and 6-arg brief signature)
    expect(
      computeDayCompletion({
        loggedSlots: 3,
        totalActiveSlots: 5,
        freeMealsToday: 1,
        freeMealsUsedThisWeek: 1,
        weeklyFreeMealsLimit: 1,
        hasScheduledWorkoutToday: false,
        finishedWorkoutsToday: 0,
      })
    ).toBe(true);

    expect(
      computeDayCompletion({
        loggedSlots: 3,
        totalActiveSlots: 5,
        freeMealsUsedThisWeek: 1,
        weeklyFreeMealsLimit: 1,
        hasScheduledWorkoutToday: false,
        finishedWorkoutsToday: 0,
      })
    ).toBe(true);

    expect(
      computeDayCompletion({
        loggedSlots: 3,
        totalActiveSlots: 5,
        freeMealsToday: 1,
        freeMealsUsedThisWeek: 2,
        weeklyFreeMealsLimit: 1,
        hasScheduledWorkoutToday: false,
        finishedWorkoutsToday: 0,
      })
    ).toBe(false);

    expect(
      computeDayCompletion({
        loggedSlots: 3,
        totalActiveSlots: 5,
        freeMealsUsedThisWeek: 2,
        weeklyFreeMealsLimit: 1,
        hasScheduledWorkoutToday: false,
        finishedWorkoutsToday: 0,
      })
    ).toBe(false);
  });

  it("consumes freeze token automatically on missed day and resets when zero", () => {
    expect(computeMidnightRolloverState({ currentStreak: 8, freezeTokens: 1 })).toEqual({ currentStreak: 8, freezeTokens: 0, resetCouple: false });
    expect(computeMidnightRolloverState({ currentStreak: 8, freezeTokens: 0 })).toEqual({ currentStreak: 0, freezeTokens: 0, resetCouple: true });
    expect(computeMidnightRolloverState({ currentStreak: 0, freezeTokens: 2 }, true)).toEqual({ currentStreak: 0, freezeTokens: 2, resetCouple: false });
    expect(computeMidnightRolloverState({ currentStreak: 8, freezeTokens: 1 }, false)).toEqual({ currentStreak: 8, freezeTokens: 1, resetCouple: false });
  });

  it("grants Friday grace so missing Friday workout or Friday entirely never breaks individual or couple streak", async () => {
    // 1. Friday scheduled workout missed + 80% diet completed -> day completes
    expect(
      computeDayCompletion({
        loggedSlots: 4,
        totalActiveSlots: 5,
        hasScheduledWorkoutToday: true,
        finishedWorkoutsToday: 0,
        dayOfWeek: 5,
      })
    ).toBe(true);
    // Monday with same input still requires workout
    expect(
      computeDayCompletion({
        loggedSlots: 4,
        totalActiveSlots: 5,
        hasScheduledWorkoutToday: true,
        finishedWorkoutsToday: 0,
        dayOfWeek: 1,
      })
    ).toBe(false);

    // 2. Rollover evaluating Friday (2026-11-27 is Friday) with 0 freeze tokens preserves streak & couple
    expect(
      computeMidnightRolloverState({ currentStreak: 5, freezeTokens: 0 }, true, "2026-11-27")
    ).toEqual({ currentStreak: 5, freezeTokens: 0, resetCouple: false });

    // Saturday (2026-11-28) & Sunday (2026-11-29) preserve streak without spending freeze tokens
    expect(
      computeMidnightRolloverState({ currentStreak: 5, freezeTokens: 0 }, true, "2026-11-28")
    ).toEqual({ currentStreak: 5, freezeTokens: 0, resetCouple: false });
    expect(
      computeMidnightRolloverState({ currentStreak: 5, freezeTokens: 0 }, true, "2026-11-29")
    ).toEqual({ currentStreak: 5, freezeTokens: 0, resetCouple: false });

    // Weekday Tuesday (2026-11-24) with 0 freeze tokens still resets
    expect(
      computeMidnightRolloverState({ currentStreak: 5, freezeTokens: 0 }, true, "2026-11-24")
    ).toEqual({ currentStreak: 0, freezeTokens: 0, resetCouple: true });

    // 3. Thursday check-in (2026-11-26) connects consecutively across missed Friday into Saturday (2026-11-28)
    const satState = applyConcurrentSafeCheckIn(
      { currentStreak: 5, longestStreak: 5, freezeTokens: 0, lastCompletedDate: "2026-11-26" },
      "2026-11-28"
    );
    expect(satState.currentStreak).toBe(6);
    expect(satState.lastCompletedDate).toBe("2026-11-28");

    // 4. Atomic check-in on Saturday preserves couple_streak when Friday was missed without freeze
    const queries: string[] = [];
    const tx = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
          return {
            rows: [
              {
                id: COUPLE_A_ID,
                partner_a_id: USER_A_ID,
                partner_b_id: USER_B_ID,
                couple_streak: 5,
                last_both_completed_date: "2026-11-26", // Thursday
              },
            ],
          };
        }
        if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
          return {
            rows: [
              {
                user_id: USER_A_ID,
                current_streak: 5,
                longest_streak: 5,
                freeze_tokens: 0,
                last_completed_date: "2026-11-26", // Thursday
              },
            ],
          };
        }
        if (sql.includes("LEFT JOIN user_streaks") && !sql.includes("FOR UPDATE")) {
          return {
            rows: [
              {
                last_completed_date: "2026-11-28", // Partner also completed Saturday
                current_streak: 6,
                partner_timezone: "America/Sao_Paulo",
              },
            ],
          };
        }
        if (sql.includes("UPDATE couples") && sql.includes("couple_streak = couple_streak + 1")) {
          return { rows: [{ couple_streak: 6 }] };
        }
        return { rows: [] };
      }),
    } as unknown as QueryableClient;

    const coupleRes = await applyAtomicStreakCheckIn(tx, {
      userId: USER_A_ID,
      coupleId: COUPLE_A_ID,
      localDate: "2026-11-28", // Saturday
    });
    expect(coupleRes.currentStreak).toBe(6);
    expect(coupleRes.coupleStreak).toBe(6);
    expect(coupleRes.coupleAdvanced).toBe(true);
    expect(queries.some((s) => s.includes("couple_streak = 0"))).toBe(false);
  });

  it("increments streak only once under 5 concurrent check-in calls", async () => {
    let state: {
      currentStreak: number;
      longestStreak: number;
      freezeTokens: number;
      lastCompletedDate: string | null;
    } = { currentStreak: 6, longestStreak: 6, freezeTokens: 0, lastCompletedDate: "2026-11-20" };
    let locked = Promise.resolve();
    const lockUpdate = () => {
      const next = locked.then(() => applyConcurrentSafeCheckIn(state, "2026-11-21"));
      locked = next.then((s) => { state = s; });
      return next;
    };
    await Promise.all([lockUpdate(), lockUpdate(), lockUpdate(), lockUpdate(), lockUpdate()]);
    expect(state.currentStreak).toBe(7);
    expect(state.freezeTokens).toBe(1);
    expect(state.longestStreak).toBe(7);
    expect(state.lastCompletedDate).toBe("2026-11-21");

    // Freeze tokens cap at 2 even across multiple 7-day milestones
    const capped = applyConcurrentSafeCheckIn(
      { currentStreak: 13, longestStreak: 13, freezeTokens: 2, lastCompletedDate: "2026-11-27" },
      "2026-11-28"
    );
    expect(capped.currentStreak).toBe(14);
    expect(capped.freezeTokens).toBe(2);
  });

  it("computes timezone-aware local calendar dates and Apollo states accurately", () => {
    // 2026-11-22 01:30 UTC is still 2026-11-21 22:30 in America/Sao_Paulo (UTC-3)
    const info = getLocalDateInfo("America/Sao_Paulo", new Date("2026-11-22T01:30:00.000Z"));
    expect(info.localDate).toBe("2026-11-21");
    expect(info.dayOfWeek).toBe(6); // Saturday
    expect(info.localHour).toBe(22);
    expect(info.yesterdayDate).toBe("2026-11-20");

    expect(computeApolloState({ currentStreak: 0, longestStreak: 0, completedToday: false, localHour: 10 })).toBe("idle");
    expect(computeApolloState({ currentStreak: 4, longestStreak: 4, completedToday: false, localHour: 10 })).toBe("fire");
    expect(computeApolloState({ currentStreak: 4, longestStreak: 4, completedToday: false, localHour: 20 })).toBe("sad");
    expect(computeApolloState({ currentStreak: 4, longestStreak: 4, completedToday: true, localHour: 20 })).toBe("fire");
    expect(computeApolloState({ currentStreak: 0, longestStreak: 5, completedToday: false, localHour: 10 })).toBe("frozen");
  });

  it("locks couples before user_streaks in applyAtomicStreakCheckIn and advances couple_streak when both partners complete today", async () => {
    const executedSql: string[] = [];
    const tx: QueryableClient = {
      query: vi.fn(async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
          return {
            rows: [
              {
                id: COUPLE_A_ID,
                partner_a_id: USER_A_ID,
                partner_b_id: USER_B_ID,
                couple_streak: 3,
                last_both_completed_date: "2026-11-20",
              },
            ],
          };
        }
        if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
          return {
            rows: [
              {
                user_id: USER_A_ID,
                current_streak: 6,
                longest_streak: 6,
                freeze_tokens: 0,
                last_completed_date: "2026-11-20",
              },
            ],
          };
        }
        if (sql.includes("LEFT JOIN user_streaks") && !sql.includes("FOR UPDATE")) {
          return {
            rows: [
              {
                last_completed_date: "2026-11-21",
                partner_timezone: "America/Sao_Paulo",
              },
            ],
          };
        }
        if (sql.includes("UPDATE couples")) {
          return { rows: [{ couple_streak: 4 }] };
        }
        return { rows: [] };
      }),
    } as unknown as QueryableClient;

    const res = await applyAtomicStreakCheckIn(tx, {
      userId: USER_A_ID,
      coupleId: COUPLE_A_ID,
      localDate: "2026-11-21",
    });

    const coupleLockIdx = executedSql.findIndex((s) => s.includes("FROM couples") && s.includes("FOR UPDATE"));
    const streakLockIdx = executedSql.findIndex((s) => s.includes("FROM user_streaks") && s.includes("FOR UPDATE"));
    expect(coupleLockIdx).toBeGreaterThanOrEqual(0);
    expect(streakLockIdx).toBeGreaterThan(coupleLockIdx);

    expect(res.advanced).toBe(true);
    expect(res.currentStreak).toBe(7);
    expect(res.freezeTokens).toBe(1);
    expect(res.earnedFreezeToken).toBe(true);
    expect(res.coupleAdvanced).toBe(true);
    expect(res.coupleStreak).toBe(4);
  });

  it("resets stale couple_streak before advancing when a missed-day check-in happens before midnight rollover cron", async () => {
    const coupleState = {
      couple_streak: 5,
      last_both_completed_date: "2026-11-16",
    };
    const partnerState = {
      last_completed_date: "2026-11-16", // missed Tuesday 2026-11-17 (non-grace weekday)!
      current_streak: 5,
      partner_timezone: "America/Sao_Paulo",
    };
    const callerState = {
      user_id: USER_A_ID,
      current_streak: 5,
      longest_streak: 5,
      freeze_tokens: 0,
      last_completed_date: "2026-11-16", // missed Tuesday 2026-11-17 (non-grace weekday)!
    };

    const refNow = new Date("2026-11-18T12:00:00.000Z");

    const buildTx = (actingUserId: string): QueryableClient =>
      ({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: COUPLE_A_ID,
                  partner_a_id: USER_A_ID,
                  partner_b_id: USER_B_ID,
                  couple_streak: coupleState.couple_streak,
                  last_both_completed_date: coupleState.last_both_completed_date,
                },
              ],
            };
          }
          if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                actingUserId === USER_A_ID
                  ? { ...callerState }
                  : {
                      user_id: USER_B_ID,
                      current_streak: partnerState.current_streak,
                      longest_streak: 5,
                      freeze_tokens: 0,
                      last_completed_date: partnerState.last_completed_date,
                    },
              ],
            };
          }
          if (sql.includes("UPDATE user_streaks")) {
            if (actingUserId === USER_A_ID) {
              callerState.current_streak = Number(params[1]);
              callerState.last_completed_date = String(params[4]);
            } else {
              partnerState.current_streak = Number(params[1]);
              partnerState.last_completed_date = String(params[4]);
            }
            return { rows: [] };
          }
          if (sql.includes("LEFT JOIN user_streaks")) {
            return {
              rows: [
                actingUserId === USER_A_ID
                  ? { ...partnerState }
                  : {
                      last_completed_date: callerState.last_completed_date,
                      current_streak: callerState.current_streak,
                      partner_timezone: "America/Sao_Paulo",
                    },
              ],
            };
          }
          if (sql.includes("UPDATE couples") && sql.includes("couple_streak = 0")) {
            coupleState.couple_streak = 0;
            return { rows: [] };
          }
          if (sql.includes("UPDATE couples") && sql.includes("couple_streak = 1")) {
            coupleState.couple_streak = 1;
            coupleState.last_both_completed_date = String(params[1]);
            return { rows: [{ couple_streak: 1 }] };
          }
          if (sql.includes("UPDATE couples") && sql.includes("couple_streak + 1")) {
            coupleState.couple_streak += 1;
            coupleState.last_both_completed_date = String(params[1]);
            return { rows: [{ couple_streak: coupleState.couple_streak }] };
          }
          return { rows: [] };
        }),
      }) as unknown as QueryableClient;

    // Partner A checks in on Wednesday 2026-11-18 after missing Tuesday -> couple_streak resets to 0
    const resA = await applyAtomicStreakCheckIn(buildTx(USER_A_ID), {
      userId: USER_A_ID,
      coupleId: COUPLE_A_ID,
      localDate: "2026-11-18",
      referenceDate: refNow,
    });
    expect(resA.currentStreak).toBe(1);
    expect(resA.coupleStreak).toBe(0);
    expect(coupleState.couple_streak).toBe(0);

    // Partner B also checks in on Wednesday 2026-11-18 -> couple_streak becomes 1 (NEVER inflated 5 -> 6)
    const resB = await applyAtomicStreakCheckIn(buildTx(USER_B_ID), {
      userId: USER_B_ID,
      coupleId: COUPLE_A_ID,
      localDate: "2026-11-18",
      referenceDate: refNow,
    });
    expect(resB.currentStreak).toBe(1);
    expect(resB.coupleAdvanced).toBe(true);
    expect(resB.coupleStreak).toBe(1);
  });

  it("handles idempotent midnight rollover cron and protects /api/internal/cron/rollover with CRON_SECRET", async () => {
    // Missing auth -> 401
    const unauthRes = await cronRolloverPost(
      new NextRequest("http://localhost:3000/api/internal/cron/rollover", {
        method: "POST",
      })
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("cache-control")).toBe("private, no-store");

    // Wrong secret -> 401
    const badSecretRes = await cronRolloverPost(
      new NextRequest("http://localhost:3000/api/internal/cron/rollover", {
        method: "POST",
        headers: { authorization: "Bearer wrong-secret" },
      })
    );
    expect(badSecretRes.status).toBe(401);

    // Valid CRON_SECRET runs rollover idempotently (sets last_completed_date = yesterday on freeze use)
    const now = new Date("2026-11-18T03:05:00.000Z"); // 2026-11-18 00:05 in Sao Paulo (Wed) -> yesterday = 2026-11-17 (Tue)
    const userState = {
      current_streak: 8,
      freeze_tokens: 1,
      last_completed_date: "2026-11-16",
      couple_streak: 4,
    };

    mockQuery.mockResolvedValueOnce({
      rows: [{ id: USER_A_ID, timezone: "America/Sao_Paulo", couple_id: COUPLE_A_ID }],
    });
    mockWithTransaction.mockImplementation(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return { rows: [{ id: COUPLE_A_ID, couple_streak: userState.couple_streak }] };
          }
          if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  user_id: USER_A_ID,
                  current_streak: userState.current_streak,
                  longest_streak: 8,
                  freeze_tokens: userState.freeze_tokens,
                  last_completed_date: userState.last_completed_date,
                },
              ],
            };
          }
          if (sql.includes("UPDATE user_streaks")) {
            userState.current_streak = Number(params[1]);
            userState.freeze_tokens = Number(params[2]);
            userState.last_completed_date = String(params[3]);
            return { rows: [] };
          }
          return { rows: [] };
        }),
      })
    );

    const summary1 = await processMidnightRollover(now);
    expect(summary1.freezesUsed).toBe(1);
    expect(summary1.streaksReset).toBe(0);
    expect(userState.freeze_tokens).toBe(0);
    expect(userState.last_completed_date).toBe("2026-11-17");

    // Second run on the same day must NOT consume another freeze or reset streak
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: USER_A_ID, timezone: "America/Sao_Paulo", couple_id: COUPLE_A_ID }],
    });
    const summary2 = await processMidnightRollover(now);
    expect(summary2.freezesUsed).toBe(0);
    expect(summary2.streaksReset).toBe(0);
    expect(userState.current_streak).toBe(8);

    // Zero-freeze rollover locks couples BEFORE user_streaks and guards couple_streak reset against today's last_both_completed_date
    const rolloverSqlOrder: string[] = [];
    let coupleResetGuardParam: unknown = null;
    const coupleState = {
      couple_streak: 2,
      last_both_completed_date: "2026-11-18", // today already earned!
    };
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: USER_A_ID, timezone: "America/Sao_Paulo", couple_id: COUPLE_A_ID }],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          rolloverSqlOrder.push(sql);
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return { rows: [{ id: COUPLE_A_ID }] };
          }
          if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  user_id: USER_A_ID,
                  current_streak: 5,
                  longest_streak: 5,
                  freeze_tokens: 0,
                  last_completed_date: "2026-11-16",
                },
              ],
            };
          }
          if (sql.includes("UPDATE couples")) {
            coupleResetGuardParam = params[1];
            const guardYesterday = String(params[1]);
            if (
              !coupleState.last_both_completed_date ||
              coupleState.last_both_completed_date < guardYesterday
            ) {
              coupleState.couple_streak = 0;
            }
            return { rows: [] };
          }
          return { rows: [] };
        }),
      })
    );
    const resetSummary = await processMidnightRollover(now);
    expect(resetSummary.streaksReset).toBe(1);
    const rolloverCoupleIdx = rolloverSqlOrder.findIndex(
      (s) => s.includes("FROM couples") && s.includes("FOR UPDATE")
    );
    const rolloverStreakIdx = rolloverSqlOrder.findIndex(
      (s) => s.includes("FROM user_streaks") && s.includes("FOR UPDATE")
    );
    expect(rolloverCoupleIdx).toBeGreaterThanOrEqual(0);
    expect(rolloverStreakIdx).toBeGreaterThan(rolloverCoupleIdx);
    expect(coupleResetGuardParam).toBe("2026-11-17");
    expect(coupleState.couple_streak).toBe(2); // Preserved because last_both_completed_date is today!

    // HTTP route with valid Bearer secret succeeds
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const okCronRes = await cronRolloverPost(
      new NextRequest("http://localhost:3000/api/internal/cron/rollover", {
        method: "POST",
        headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
      })
    );
    expect(okCronRes.status).toBe(200);
    expect(okCronRes.headers.get("cache-control")).toBe("private, no-store");
  });

  it("serves GET /api/today from cache when warm, and builds parallel summary + caches with TTL 60 on miss", async () => {
    const unauthToday = await todayGet(new NextRequest("http://localhost:3000/api/today"));
    expect(unauthToday.status).toBe(401);

    // Warm Redis cache hit
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: USER_A_ID,
          display_name: "Pedro",
          avatar_url: null,
          timezone: "America/Sao_Paulo",
          daily_water_goal_ml: 2500,
          daily_kcal_target: 2200,
          onboarding_completed: true,
        },
      ],
    });
    mockGetCachedJson.mockResolvedValueOnce({
      localDate: "2026-11-21",
      apolloState: "fire",
      cached: true,
    });
    const hitRes = await todayGet(
      new NextRequest("http://localhost:3000/api/today", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(hitRes.status).toBe(200);
    expect(hitRes.headers.get("cache-control")).toBe("private, no-store");
    expect((await hitRes.json()).cached).toBe(true);
    expect(mockQuery).toHaveBeenCalledTimes(2); // session + user tz only

    // Cache miss -> parallel queries + setCachedJson(..., 60)
    vi.clearAllMocks();
    mockGetCachedJson.mockResolvedValueOnce(null);
    mockActiveSession();
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM users")) {
        return {
          rows: [
            {
              id: USER_A_ID,
              display_name: "Pedro",
              avatar_url: null,
              timezone: "America/Sao_Paulo",
              daily_water_goal_ml: 2000,
              daily_kcal_target: null,
              onboarding_completed: true,
            },
          ],
        };
      }
      if (sql.includes("FROM user_streaks")) {
        return {
          rows: [
            {
              current_streak: 5,
              longest_streak: 5,
              freeze_tokens: 1,
              last_completed_date: null,
            },
          ],
        };
      }
      if (sql.includes("FROM couples")) {
        return {
          rows: [
            {
              couple_id: COUPLE_A_ID,
              couple_streak: 3,
              last_both_completed_date: null,
              partner_id: USER_B_ID,
              partner_display_name: "Ana",
              partner_avatar_url: null,
              partner_timezone: "America/Sao_Paulo",
              partner_current_streak: 4,
              partner_longest_streak: 4,
              partner_freeze_tokens: 0,
              partner_last_completed_date: null,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const missRes = await todayGet(
      new NextRequest("http://localhost:3000/api/today", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(missRes.status).toBe(200);
    const missBody = await missRes.json();
    expect(missBody.paired).toBe(true);
    expect(missBody.user.displayName).toBe("Pedro");
    expect(missBody.streak.coupleStreak).toBe(3);
    expect(missBody.streak.partner.displayName).toBe("Ana");
    expect(mockSetCachedJson).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^today:${USER_A_ID}:\\d{4}-\\d{2}-\\d{2}$`)),
      expect.objectContaining({ localDate: expect.any(String) }),
      60
    );

    // Verify GET /api/today ignores meal_logs whose slot_id belongs to an inactive/replaced diet plan
    vi.clearAllMocks();
    mockGetCachedJson.mockResolvedValueOnce(null);
    mockActiveSession();
    const activeSlotIds = [
      "a0000000-0000-4000-8000-000000000001",
      "a0000000-0000-4000-8000-000000000002",
      "a0000000-0000-4000-8000-000000000003",
      "a0000000-0000-4000-8000-000000000004",
      "a0000000-0000-4000-8000-000000000005",
    ];
    let todayMealLogsSql = "";
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM users")) {
        return {
          rows: [
            {
              id: USER_A_ID,
              display_name: "Pedro",
              avatar_url: null,
              timezone: "America/Sao_Paulo",
              daily_water_goal_ml: 2000,
              daily_kcal_target: null,
              onboarding_completed: true,
            },
          ],
        };
      }
      if (sql.includes("FROM diet_plans dp")) {
        return {
          rows: activeSlotIds.map((slotId, idx) => ({
            plan_id: "d0000000-0000-4000-8000-000000000001",
            weekly_free_meals_limit: 1,
            slot_id: slotId,
            slot_name: `Refeição ${idx + 1}`,
            time_hint: null,
            slot_sort_order: idx,
            daily_limit: 1,
            option_id: null,
            option_title: null,
            items_json: null,
            est_calories: null,
            est_protein_g: null,
            est_carbs_g: null,
            est_fat_g: null,
            option_sort_order: null,
          })),
        };
      }
      if (sql.includes("FROM meal_logs ml") && sql.includes("ml.slot_id")) {
        todayMealLogsSql = sql;
        return {
          rows: [
            // 3 active slots + 1 stale slot from an old deactivated plan -> must count 3, NOT 4
            ...activeSlotIds.slice(0, 3).map((slotId, idx) => ({
              id: `log-${idx}`,
              slot_id: slotId,
              option_id: null,
              custom_title: null,
              is_free_meal: false,
              photo_url: null,
              logged_date: "2026-11-21",
              created_at: new Date().toISOString(),
            })),
            {
              id: "log-old-plan",
              slot_id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
              option_id: null,
              custom_title: null,
              is_free_meal: false,
              photo_url: null,
              logged_date: "2026-11-21",
              created_at: new Date().toISOString(),
            },
          ],
        };
      }
      return { rows: [] };
    });

    const replacedPlanRes = await todayGet(
      new NextRequest("http://localhost:3000/api/today", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(replacedPlanRes.status).toBe(200);
    const replacedPlanBody = await replacedPlanRes.json();
    expect(todayMealLogsSql).toContain("dp.is_active = true");
    expect(replacedPlanBody.diet.loggedSlotsCount).toBe(3);
    expect(replacedPlanBody.completion.mealCompleted).toBe(false);

    // Also verify evaluateUserDayCompletion joins active diet_plans on meal_logs
    let adherenceMealSql = "";
    const adherenceClient: QueryableClient = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("FROM diet_plans dp")) {
          return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
        }
        if (sql.includes("FROM meal_logs ml") && sql.includes("logged_slots")) {
          adherenceMealSql = sql;
          return { rows: [{ logged_slots: 3, free_meals_today: 1 }] };
        }
        if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
          return { rows: [{ free_meals_week: 1 }] };
        }
        if (sql.includes("FROM workout_routines")) {
          return { rows: [{ scheduled_count: 0 }] };
        }
        if (sql.includes("FROM workout_sessions")) {
          return { rows: [{ finished_count: 0 }] };
        }
        return { rows: [] };
      }),
    } as unknown as QueryableClient;

    const evaluated = await evaluateUserDayCompletion(
      adherenceClient,
      USER_A_ID,
      getLocalDateInfo("America/Sao_Paulo")
    );
    expect(adherenceMealSql).toContain("JOIN meal_slots");
    expect(adherenceMealSql).toContain("dp.is_active = true");
    expect(evaluated.completed).toBe(true);
  });

  it("enforces validation, IDOR protection, idempotency, atomic streak check-in, and cache invalidation on diet & water logs", async () => {
    // 1. CSRF mismatch -> 403
    const csrfRes = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: { origin: "https://evil.com", cookie: makeAuthCookie() },
        body: JSON.stringify({ slotId: SLOT_A_ID }),
      })
    );
    expect(csrfRes.status).toBe(403);

    // 2. Unpaired user -> 403
    mockActiveSession({ coupleId: null });
    const unpairedRes = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(USER_A_ID, null),
        },
        body: JSON.stringify({ slotId: SLOT_A_ID }),
      })
    );
    expect(unpairedRes.status).toBe(403);

    // 3. Cross-couple photoUrl IDOR -> 403
    mockActiveSession();
    const evilPhotoRes = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          slotId: SLOT_A_ID,
          photoUrl: `/api/uploads/${COUPLE_B_ID}_12345678-1234-4123-8123-123456789012.webp`,
        }),
      })
    );
    expect(evilPhotoRes.status).toBe(403);

    // 4. Cross-user slotId IDOR -> 403
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM meal_slots")) {
            return { rows: [{ id: SLOT_A_ID, user_id: USER_B_ID }] };
          }
          return { rows: [] };
        }),
      })
    );
    const idorSlotRes = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ slotId: SLOT_A_ID, optionId: OPTION_A_ID }),
      })
    );
    expect(idorSlotRes.status).toBe(403);

    // 4b. Option mismatched with slotId -> 400
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM meal_slots")) {
            return { rows: [{ id: SLOT_A_ID, user_id: USER_A_ID, is_active: true }] };
          }
          if (sql.includes("FROM meal_options")) {
            return {
              rows: [
                {
                  id: OPTION_A_ID,
                  slot_id: "99999999-9999-4999-8999-999999999998",
                  title: "Outra refeição",
                  user_id: USER_A_ID,
                  is_active: true,
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );
    const mismatchOptionRes = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ slotId: SLOT_A_ID, optionId: OPTION_A_ID }),
      })
    );
    expect(mismatchOptionRes.status).toBe(400);

    // 4c. Inactive diet plan slot -> 404
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM meal_slots")) {
            return { rows: [{ id: SLOT_A_ID, user_id: USER_A_ID, is_active: false }] };
          }
          return { rows: [] };
        }),
      })
    );
    const inactiveSlotRes = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ slotId: SLOT_A_ID }),
      })
    );
    expect(inactiveSlotRes.status).toBe(404);

    // 5. Cross-user DELETE meal_log IDOR -> 403
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM meal_logs")) {
            return {
              rows: [{ id: LOG_B_ID, user_id: USER_B_ID, logged_date: "2026-11-21" }],
            };
          }
          return { rows: [] };
        }),
      })
    );
    const idorDelRes = await dietLogsDelete(
      new NextRequest(`http://localhost:3000/api/diet/logs?id=${LOG_B_ID}`, {
        method: "DELETE",
        headers: {
          origin: "http://localhost:3000",
          cookie: makeAuthCookie(),
        },
      })
    );
    expect(idorDelRes.status).toBe(403);

    // 6. Water validation bounds 50..2000 -> 400 out of bounds, 201 valid
    mockActiveSession();
    const badWaterRes = await waterLogsPost(
      new NextRequest("http://localhost:3000/api/water/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ amountMl: 5000 }),
      })
    );
    expect(badWaterRes.status).toBe(400);

    mockActiveSession();
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM users")) {
        return { rows: [{ timezone: "America/Sao_Paulo", daily_water_goal_ml: 2000 }] };
      }
      if (sql.includes("INSERT INTO water_logs")) {
        return {
          rows: [
            {
              id: "77777777-7777-4777-8777-777777777777",
              amount_ml: 300,
              logged_date: "2026-11-21",
              created_at: new Date().toISOString(),
            },
          ],
        };
      }
      if (sql.includes("FROM water_logs")) {
        return { rows: [{ total_ml: 1300 }] };
      }
      return { rows: [] };
    });
    const okWaterRes = await waterLogsPost(
      new NextRequest("http://localhost:3000/api/water/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ amountMl: 300 }),
      })
    );
    expect(okWaterRes.status).toBe(201);
    const okWaterJson = await okWaterRes.json();
    expect(okWaterJson.totalMl).toBe(1300);
    expect(mockDelCacheKeys).toHaveBeenCalled();
  });

  it("provides rich PT-BR exercise catalog search, single-query workout history, and server-side workout volume + streak check-in", async () => {
    // Verify catalog covers all 11 muscle groups
    const requiredGroups = [
      "peito",
      "costas",
      "ombro",
      "bíceps",
      "tríceps",
      "antebraço",
      "quadríceps",
      "posterior",
      "glúteos",
      "panturrilha",
      "abdômen",
    ];
    for (const g of requiredGroups) {
      expect(EXERCISE_CATALOG.some((ex) => ex.muscleGroup === g)).toBe(true);
    }

    const shoulderSearch = searchExercises({ muscleGroup: "ombros", page: 1, limit: 10 });
    expect(shoulderSearch.items.length).toBeGreaterThan(0);
    expect(shoulderSearch.items.every((item) => item.muscleGroup === "ombro")).toBe(true);

    // GET /api/workouts/catalog rejects limit > 50
    mockActiveSession();
    const badCatalogRes = await workoutCatalogGet(
      new NextRequest("http://localhost:3000/api/workouts/catalog?limit=100", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(badCatalogRes.status).toBe(400);

    mockActiveSession();
    const okCatalogRes = await workoutCatalogGet(
      new NextRequest("http://localhost:3000/api/workouts/catalog?q=supino&muscleGroup=peito&page=1&limit=10", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(okCatalogRes.status).toBe(200);
    const catalogJson = await okCatalogRes.json();
    expect(catalogJson.items.length).toBeGreaterThan(0);

    // GET /api/workouts/sessions runs in ONE SQL query (zero N+1)
    vi.clearAllMocks();
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          session_id: "88888888-8888-4888-8888-888888888888",
          day_id: DAY_A_ID,
          title: "Treino A - Peito",
          started_at: "2026-11-20T18:00:00.000Z",
          finished_at: "2026-11-20T18:50:00.000Z",
          duration_seconds: 3000,
          total_volume_kg: "2400.00",
          photo_url: null,
          notes: null,
          sets: [
            {
              id: "set-1",
              exerciseId: null,
              exerciseName: "Supino Reto com Barra",
              setNumber: 1,
              isWarmup: false,
              weightKg: 80,
              reps: 10,
              completed: true,
            },
          ],
          previous_sets: [
            {
              exerciseName: "Supino Reto com Barra",
              setNumber: 1,
              weightKg: 80,
              reps: 10,
              sessionStartedAt: "2026-11-20T18:00:00.000Z",
            },
          ],
        },
      ],
    });
    const sessionsGetRes = await workoutSessionsGet(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(sessionsGetRes.status).toBe(200);
    // 1 auth lookup + 1 batch SQL query = 2 total queries regardless of session/set count
    expect(mockQuery).toHaveBeenCalledTimes(2);
    const sessionsJson = await sessionsGetRes.json();
    expect(sessionsJson.sessions).toHaveLength(1);
    expect(sessionsJson.previousByExercise["supino reto com barra"][0].weightKg).toBe(80);

    // Server-side volume calculation ignores warmups & incomplete sets
    expect(
      computeWorkoutVolumeKg([
        { isWarmup: true, weightKg: 40, reps: 15, completed: true },
        { isWarmup: false, weightKg: 80, reps: 10, completed: true },
        { isWarmup: false, weightKg: 80, reps: 8, completed: false },
        { isWarmup: false, weightKg: 90, reps: 5, completed: true },
      ])
    ).toBe(1250);

    // POST /api/workouts/sessions rejects client-supplied totalVolumeKg
    mockActiveSession();
    const tamperedTotalRes = await workoutSessionsPost(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          title: "Treino A",
          totalVolumeKg: 999999,
          sets: [{ exerciseName: "Supino Reto", setNumber: 1, weightKg: 80, reps: 10 }],
        }),
      })
    );
    expect(tamperedTotalRes.status).toBe(400);

    // POST /api/workouts/sessions rejects cross-user dayId IDOR with 403
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM workout_days")) {
            return { rows: [{ id: DAY_A_ID, user_id: USER_B_ID }] };
          }
          return { rows: [] };
        }),
      })
    );
    const idorDayRes = await workoutSessionsPost(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          dayId: DAY_A_ID,
          title: "Treino A",
          sets: [{ exerciseName: "Supino Reto", setNumber: 1, weightKg: 80, reps: 10 }],
        }),
      })
    );
    expect(idorDayRes.status).toBe(403);

    // POST /api/workouts/sessions rejects cross-user exerciseId IDOR with 403
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM workout_exercises")) {
            return { rows: [{ id: OPTION_A_ID, user_id: USER_B_ID }] };
          }
          return { rows: [] };
        }),
      })
    );
    const idorExerciseRes = await workoutSessionsPost(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          title: "Treino A",
          sets: [
            {
              exerciseId: OPTION_A_ID,
              exerciseName: "Supino Reto",
              setNumber: 1,
              weightKg: 80,
              reps: 10,
            },
          ],
        }),
      })
    );
    expect(idorExerciseRes.status).toBe(403);
  });

  it("deduplicates POST /api/diet/logs by idempotency_key, advances streak atomically, and persists POST /api/workouts/sessions with feed post", async () => {
    const todaySaoPaulo = getLocalDateInfo("America/Sao_Paulo").localDate;
    const yesterdaySaoPaulo = getLocalDateInfo("America/Sao_Paulo").yesterdayDate;

    // 1. POST /api/diet/logs (first submission -> 201 + streak check-in) + retry with same idempotencyKey -> 200 deduplicated
    const storedLogs = new Map<string, Record<string, unknown>>();
    let feedInsertCount = 0;

    mockWithTransaction.mockImplementation(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("FROM users WHERE id")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM meal_slots")) {
            return { rows: [{ id: SLOT_A_ID, user_id: USER_A_ID, is_active: true }] };
          }
          if (sql.includes("FROM meal_options")) {
            return {
              rows: [
                {
                  id: OPTION_A_ID,
                  slot_id: SLOT_A_ID,
                  title: "Ovos mexidos + pão integral",
                  user_id: USER_A_ID,
                  is_active: true,
                },
              ],
            };
          }
          if (sql.includes("INSERT INTO meal_logs")) {
            const key = String(params[8] ?? "");
            if (storedLogs.has(key)) {
              return { rows: [] };
            }
            const created = {
              id: "99999999-9999-4999-8999-999999999999",
              user_id: USER_A_ID,
              couple_id: COUPLE_A_ID,
              slot_id: SLOT_A_ID,
              option_id: OPTION_A_ID,
              custom_title: null,
              is_free_meal: false,
              photo_url: null,
              logged_date: todaySaoPaulo,
              idempotency_key: key,
              created_at: new Date().toISOString(),
            };
            storedLogs.set(key, created);
            return { rows: [created] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("idempotency_key")) {
            const row = storedLogs.get(String(params[1]));
            return { rows: row ? [row] : [] };
          }
          if (sql.includes("INSERT INTO feed_posts")) {
            feedInsertCount += 1;
            return { rows: [] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 4, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
            return { rows: [{ free_meals_week: 0 }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [{ scheduled_count: 0 }] };
          }
          if (sql.includes("FROM workout_sessions")) {
            return { rows: [{ finished_count: 0 }] };
          }
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: COUPLE_A_ID,
                  partner_a_id: USER_A_ID,
                  partner_b_id: USER_B_ID,
                  couple_streak: 2,
                  last_both_completed_date: yesterdaySaoPaulo,
                },
              ],
            };
          }
          if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  user_id: USER_A_ID,
                  current_streak: 4,
                  longest_streak: 4,
                  freeze_tokens: 0,
                  last_completed_date: yesterdaySaoPaulo,
                },
              ],
            };
          }
          if (sql.includes("LEFT JOIN user_streaks")) {
            return {
              rows: [
                {
                  last_completed_date: todaySaoPaulo,
                  partner_timezone: "America/Sao_Paulo",
                },
              ],
            };
          }
          if (sql.includes("UPDATE couples")) {
            return { rows: [{ couple_streak: 3 }] };
          }
          return { rows: [] };
        }),
      })
    );

    mockActiveSession();
    const dietRes1 = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          slotId: SLOT_A_ID,
          optionId: OPTION_A_ID,
          idempotencyKey: "meal-idem-1",
          shareToFeed: true,
        }),
      })
    );
    expect(dietRes1.status).toBe(201);
    const dietJson1 = await dietRes1.json();
    expect(dietJson1.deduplicated).toBe(false);
    expect(dietJson1.completion.completed).toBe(true);
    expect(dietJson1.streak.currentStreak).toBe(5);
    expect(dietJson1.streak.coupleStreak).toBe(3);
    expect(feedInsertCount).toBe(1);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`today:${USER_A_ID}:${todaySaoPaulo}`);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`today:${USER_B_ID}:${todaySaoPaulo}`);

    // Retry with same idempotencyKey -> 200 deduplicated, zero duplicate feed posts
    mockActiveSession();
    const dietRes2 = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          slotId: SLOT_A_ID,
          optionId: OPTION_A_ID,
          idempotencyKey: "meal-idem-1",
          shareToFeed: true,
        }),
      })
    );
    expect(dietRes2.status).toBe(200);
    const dietJson2 = await dietRes2.json();
    expect(dietJson2.deduplicated).toBe(true);
    expect(feedInsertCount).toBe(1);

    // 2. DELETE /api/diet/logs by owner -> 200 + invalidates cache
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM meal_logs")) {
            return {
              rows: [
                {
                  id: "99999999-9999-4999-8999-999999999999",
                  user_id: USER_A_ID,
                  logged_date: todaySaoPaulo,
                },
              ],
            };
          }
          if (sql.includes("FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          return { rows: [] };
        }),
      })
    );
    const delRes = await dietLogsDelete(
      new NextRequest(
        "http://localhost:3000/api/diet/logs?id=99999999-9999-4999-8999-999999999999",
        {
          method: "DELETE",
          headers: {
            origin: "http://localhost:3000",
            cookie: makeAuthCookie(),
          },
        }
      )
    );
    expect(delRes.status).toBe(200);
    expect((await delRes.json()).deleted).toBe(true);

    // 3. POST /api/workouts/sessions computes total_volume_kg server-side, creates feed post, and checks in streak
    let insertedVolume: number | null = null;
    let workoutFeedCreated = false;
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("FROM users WHERE id")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM workout_days")) {
            return { rows: [{ id: DAY_A_ID, user_id: USER_A_ID }] };
          }
          if (sql.includes("INSERT INTO workout_sessions")) {
            insertedVolume = Number(params[7]);
            return {
              rows: [
                {
                  id: "aaaaaaaa-1111-4111-8111-111111111111",
                  day_id: DAY_A_ID,
                  title: "Treino A - Peito",
                  started_at: String(params[4]),
                  finished_at: String(params[5]),
                  duration_seconds: Number(params[6]),
                  total_volume_kg: insertedVolume,
                  photo_url: null,
                  notes: null,
                },
              ],
            };
          }
          if (sql.includes("INSERT INTO workout_sets")) {
            return {
              rows: [
                {
                  id: "bbbbbbbb-1111-4111-8111-111111111111",
                  exercise_id: null,
                  exercise_name: "Supino Reto com Barra",
                  set_number: 1,
                  is_warmup: false,
                  weight_kg: 80,
                  reps: 10,
                  completed: true,
                  completed_at: new Date().toISOString(),
                },
              ],
            };
          }
          if (sql.includes("INSERT INTO feed_posts")) {
            workoutFeedCreated = true;
            return { rows: [] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 4, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
            return { rows: [{ free_meals_week: 0 }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [{ scheduled_count: 1 }] };
          }
          if (sql.includes("FROM workout_sessions")) {
            return { rows: [{ finished_count: 1 }] };
          }
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: COUPLE_A_ID,
                  partner_a_id: USER_A_ID,
                  partner_b_id: USER_B_ID,
                  couple_streak: 0,
                  last_both_completed_date: null,
                },
              ],
            };
          }
          if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  user_id: USER_A_ID,
                  current_streak: 0,
                  longest_streak: 0,
                  freeze_tokens: 0,
                  last_completed_date: null,
                },
              ],
            };
          }
          if (sql.includes("LEFT JOIN user_streaks")) {
            return {
              rows: [
                {
                  last_completed_date: todaySaoPaulo,
                  partner_timezone: "America/Sao_Paulo",
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );

    mockDelCacheKeys.mockClear();
    const sessionPostRes = await workoutSessionsPost(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          dayId: DAY_A_ID,
          title: "Treino A - Peito",
          durationSeconds: 2700,
          shareToFeed: true,
          sets: [
            {
              exerciseName: "Supino Reto com Barra",
              setNumber: 1,
              isWarmup: true,
              weightKg: 40,
              reps: 15,
              completed: true,
            },
            {
              exerciseName: "Supino Reto com Barra",
              setNumber: 2,
              isWarmup: false,
              weightKg: 80,
              reps: 10,
              completed: true,
            },
          ],
        }),
      })
    );
    expect(sessionPostRes.status).toBe(201);
    const sessionPostJson = await sessionPostRes.json();
    expect(insertedVolume).toBe(800);
    expect(sessionPostJson.session.totalVolumeKg).toBe(800);
    expect(workoutFeedCreated).toBe(true);
    expect(sessionPostJson.completion.completed).toBe(true);
    expect(sessionPostJson.streak.currentStreak).toBe(1);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`today:${USER_A_ID}:${todaySaoPaulo}`);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`today:${USER_B_ID}:${todaySaoPaulo}`);
  });

  it("enqueues best-effort feed_post push notifications on shareToFeed in meal and workout loggers without failing on push error", async () => {
    const todaySaoPaulo = getLocalDateInfo("America/Sao_Paulo").localDate;
    const enqueueSpy = vi
      .spyOn(pushQueueModule, "enqueuePushNotification")
      .mockRejectedValueOnce(new Error("Redis push queue down"))
      .mockResolvedValueOnce(null);

    // 1. Meal log with shareToFeed: true when streak is NOT yet completed still resolves partnerId and tolerates push failure
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM users WHERE id")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM meal_slots")) {
            return { rows: [{ id: SLOT_A_ID, user_id: USER_A_ID, is_active: true }] };
          }
          if (sql.includes("INSERT INTO meal_logs")) {
            return {
              rows: [
                {
                  id: "99999999-9999-4999-8999-999999999991",
                  user_id: USER_A_ID,
                  couple_id: COUPLE_A_ID,
                  slot_id: SLOT_A_ID,
                  option_id: null,
                  custom_title: "Café reforçado",
                  is_free_meal: false,
                  photo_url: null,
                  logged_date: todaySaoPaulo,
                  idempotency_key: null,
                  created_at: new Date().toISOString(),
                },
              ],
            };
          }
          if (sql.includes("INSERT INTO feed_posts")) {
            return { rows: [{ id: "feed-meal-1" }] };
          }
          if (sql.includes("INNER JOIN couples c")) {
            return { rows: [{ display_name: "Pedro", partner_id: USER_B_ID }] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 1, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
            return { rows: [{ free_meals_week: 0 }] };
          }
          return { rows: [] };
        }),
      })
    );

    const mealRes = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          slotId: SLOT_A_ID,
          customTitle: "Café reforçado",
          shareToFeed: true,
        }),
      })
    );
    expect(mealRes.status).toBe(201);
    expect(enqueueSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "feed_post",
        userId: USER_B_ID,
        coupleId: COUPLE_A_ID,
        postId: "feed-meal-1",
        authorId: USER_A_ID,
        authorName: "Pedro",
        postType: "meal",
      })
    );

    // 2. Workout session with shareToFeed: true enqueues feed_post push notification
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("FROM users WHERE id")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("INSERT INTO workout_sessions")) {
            return {
              rows: [
                {
                  id: "ws-feed-1",
                  day_id: null,
                  title: "Treino B - Costas",
                  started_at: String(params[4]),
                  finished_at: String(params[5]),
                  duration_seconds: 1800,
                  total_volume_kg: 500,
                  photo_url: null,
                  notes: null,
                },
              ],
            };
          }
          if (sql.includes("INSERT INTO workout_sets")) {
            return {
              rows: [
                {
                  id: "set-feed-1",
                  exercise_id: null,
                  exercise_name: "Puxada Frontal",
                  set_number: 1,
                  is_warmup: false,
                  weight_kg: 50,
                  reps: 10,
                  completed: true,
                  completed_at: new Date().toISOString(),
                },
              ],
            };
          }
          if (sql.includes("INSERT INTO feed_posts")) {
            return { rows: [{ id: "feed-workout-1" }] };
          }
          if (sql.includes("INNER JOIN couples c")) {
            return { rows: [{ display_name: "Pedro", partner_id: USER_B_ID }] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 1, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
            return { rows: [{ free_meals_week: 0 }] };
          }
          return { rows: [] };
        }),
      })
    );

    const workoutRes = await workoutSessionsPost(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          title: "Treino B - Costas",
          durationSeconds: 1800,
          shareToFeed: true,
          sets: [
            {
              exerciseName: "Puxada Frontal",
              setNumber: 1,
              weightKg: 50,
              reps: 10,
              completed: true,
            },
          ],
        }),
      })
    );
    expect(workoutRes.status).toBe(201);
    expect(enqueueSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "feed_post",
        userId: USER_B_ID,
        coupleId: COUPLE_A_ID,
        postId: "feed-workout-1",
        authorId: USER_A_ID,
        authorName: "Pedro",
        postType: "workout",
      })
    );
    enqueueSpy.mockRestore();
  });

  it("DELETE /api/diet/logs rolls back same-day streak, day-7 freeze token, and couple_streak when undo drops completion below 80%", async () => {
    const todaySaoPaulo = getLocalDateInfo("America/Sao_Paulo").localDate;
    const yesterdaySaoPaulo = getLocalDateInfo("America/Sao_Paulo").yesterdayDate;

    // 1. Day-7 undo drops 4/5 -> 3/5: rolls back current_streak 7 -> 6, freeze_tokens 1 -> 0, couple_streak 3 -> 2
    const executedSql: Array<{ sql: string; params?: unknown[] }> = [];
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          executedSql.push({ sql, params });
          if (sql.includes("FROM meal_logs") && sql.includes("WHERE id = $1")) {
            return {
              rows: [
                {
                  id: "99999999-9999-4999-8999-999999999991",
                  user_id: USER_A_ID,
                  logged_date: todaySaoPaulo,
                },
              ],
            };
          }
          if (sql.includes("SELECT timezone FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 3, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
            return { rows: [{ free_meals_week: 0 }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [{ scheduled_count: 0 }] };
          }
          if (sql.includes("FROM workout_sessions")) {
            return { rows: [{ finished_count: 0 }] };
          }
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: COUPLE_A_ID,
                  partner_a_id: USER_A_ID,
                  partner_b_id: USER_B_ID,
                  couple_streak: 3,
                  last_both_completed_date: todaySaoPaulo,
                },
              ],
            };
          }
          if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  user_id: USER_A_ID,
                  current_streak: 7,
                  freeze_tokens: 1,
                  last_completed_date: todaySaoPaulo,
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );

    const undoRes = await dietLogsDelete(
      new NextRequest(
        "http://localhost:3000/api/diet/logs?id=99999999-9999-4999-8999-999999999991",
        {
          method: "DELETE",
          headers: {
            origin: "http://localhost:3000",
            cookie: makeAuthCookie(),
          },
        }
      )
    );
    expect(undoRes.status).toBe(200);
    const undoJson = await undoRes.json();
    expect(undoJson.deleted).toBe(true);
    expect(undoJson.streakRolledBack).toBe(true);

    // Verify couples lock preceded user_streaks lock
    const coupleLockIdx = executedSql.findIndex(
      (q) => q.sql.includes("FROM couples") && q.sql.includes("FOR UPDATE")
    );
    const userStreakLockIdx = executedSql.findIndex(
      (q) => q.sql.includes("FROM user_streaks") && q.sql.includes("FOR UPDATE")
    );
    expect(coupleLockIdx).toBeGreaterThan(-1);
    expect(userStreakLockIdx).toBeGreaterThan(coupleLockIdx);

    const userUpdate = executedSql.find((q) =>
      q.sql.includes("UPDATE user_streaks")
    );
    expect(userUpdate?.params).toEqual([USER_A_ID, 6, 0, yesterdaySaoPaulo]);

    const coupleUpdate = executedSql.find((q) =>
      q.sql.includes("UPDATE couples")
    );
    expect(coupleUpdate?.params).toEqual([COUPLE_A_ID, 2, yesterdaySaoPaulo]);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`today:${USER_B_ID}:${todaySaoPaulo}`);

    // 2. Day-1 undo rolls back current_streak 1 -> 0 and sets last_completed_date = null
    const day1Sql: Array<{ sql: string; params?: unknown[] }> = [];
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          day1Sql.push({ sql, params });
          if (sql.includes("FROM meal_logs") && sql.includes("WHERE id = $1")) {
            return {
              rows: [
                {
                  id: "99999999-9999-4999-8999-999999999992",
                  user_id: USER_A_ID,
                  logged_date: todaySaoPaulo,
                },
              ],
            };
          }
          if (sql.includes("SELECT timezone FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 3, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
            return { rows: [{ free_meals_week: 0 }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [{ scheduled_count: 0 }] };
          }
          if (sql.includes("FROM workout_sessions")) {
            return { rows: [{ finished_count: 0 }] };
          }
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: COUPLE_A_ID,
                  partner_a_id: USER_A_ID,
                  partner_b_id: USER_B_ID,
                  couple_streak: 1,
                  last_both_completed_date: todaySaoPaulo,
                },
              ],
            };
          }
          if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  user_id: USER_A_ID,
                  current_streak: 1,
                  freeze_tokens: 0,
                  last_completed_date: todaySaoPaulo,
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );

    const day1UndoRes = await dietLogsDelete(
      new NextRequest(
        "http://localhost:3000/api/diet/logs?id=99999999-9999-4999-8999-999999999992",
        {
          method: "DELETE",
          headers: {
            origin: "http://localhost:3000",
            cookie: makeAuthCookie(),
          },
        }
      )
    );
    expect(day1UndoRes.status).toBe(200);
    expect((await day1UndoRes.json()).streakRolledBack).toBe(true);

    const day1UserUpdate = day1Sql.find((q) =>
      q.sql.includes("UPDATE user_streaks")
    );
    expect(day1UserUpdate?.params).toEqual([USER_A_ID, 0, 0, null]);

    const day1CoupleUpdate = day1Sql.find((q) =>
      q.sql.includes("UPDATE couples")
    );
    expect(day1CoupleUpdate?.params).toEqual([COUPLE_A_ID, 0, null]);
  });

  it("supports multi-modality workouts (cardio & jiujitsu with empty sets), exposes partnerWorkoutsToday, and invalidates partner today cache", async () => {
    const todaySaoPaulo = getLocalDateInfo("America/Sao_Paulo").localDate;

    // 1. Strength workout with empty sets -> 400
    mockActiveSession();
    const emptyStrengthRes = await workoutSessionsPost(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          modality: "strength",
          title: "Treino A",
          sets: [],
        }),
      })
    );
    expect(emptyStrengthRes.status).toBe(400);

    // 2. Cardio workout with sets: [] -> 201, skips workout_sets insert, persists details_json + feed metadata, advances streak
    let cardioSetsInserted = false;
    let cardioFeedMetadata: Record<string, unknown> | null = null;
    let cardioInsertParams: unknown[] = [];

    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("FROM users WHERE id")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("INSERT INTO workout_sessions")) {
            cardioInsertParams = params;
            return {
              rows: [
                {
                  id: "cccccccc-1111-4111-8111-111111111111",
                  day_id: null,
                  modality: String(params[10]),
                  details_json: JSON.parse(String(params[11])),
                  title: String(params[3]),
                  started_at: String(params[4]),
                  finished_at: String(params[5]),
                  duration_seconds: Number(params[6]),
                  total_volume_kg: Number(params[7]),
                  photo_url: null,
                  notes: null,
                },
              ],
            };
          }
          if (sql.includes("INSERT INTO workout_sets")) {
            cardioSetsInserted = true;
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO feed_posts")) {
            cardioFeedMetadata = JSON.parse(String(params[5]));
            return { rows: [{ id: "feed-cardio-1" }] };
          }
          if (sql.includes("INNER JOIN couples c")) {
            return { rows: [{ display_name: "Pedro", partner_id: USER_B_ID }] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 4, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
            return { rows: [{ free_meals_week: 0 }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [{ scheduled_count: 1 }] };
          }
          if (sql.includes("FROM workout_sessions")) {
            return { rows: [{ finished_count: 1 }] };
          }
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: COUPLE_A_ID,
                  partner_a_id: USER_A_ID,
                  partner_b_id: USER_B_ID,
                  couple_streak: 0,
                  last_both_completed_date: null,
                },
              ],
            };
          }
          if (sql.includes("FROM user_streaks") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  user_id: USER_A_ID,
                  current_streak: 0,
                  longest_streak: 0,
                  freeze_tokens: 0,
                  last_completed_date: null,
                },
              ],
            };
          }
          if (sql.includes("LEFT JOIN user_streaks")) {
            return {
              rows: [
                {
                  last_completed_date: null,
                  partner_timezone: "America/Sao_Paulo",
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );

    const cardioRes = await workoutSessionsPost(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          modality: "cardio",
          title: "Corrida no Parque",
          durationSeconds: 1800,
          shareToFeed: true,
          sets: [],
          details: {
            activity: "corrida",
            distanceKm: 5.2,
            caloriesKcal: 420,
            avgHeartRateZone: "Z3",
            rpe: 7,
          },
        }),
      })
    );
    expect(cardioRes.status).toBe(201);
    const cardioJson = await cardioRes.json();
    expect(cardioSetsInserted).toBe(false);
    expect(cardioInsertParams[10]).toBe("cardio");
    expect(cardioJson.session.modality).toBe("cardio");
    expect(cardioJson.session.details).toEqual({
      activity: "corrida",
      distanceKm: 5.2,
      caloriesKcal: 420,
      avgHeartRateZone: "Z3",
      rpe: 7,
    });
    expect(cardioJson.sets).toEqual([]);
    expect(cardioJson.completion.workoutCompleted).toBe(true);
    expect(cardioJson.completion.completed).toBe(true);
    expect(cardioJson.streak.currentStreak).toBe(1);
    expect(cardioFeedMetadata).toMatchObject({
      title: "Corrida no Parque",
      durationSeconds: 1800,
      totalVolumeKg: 0,
      setsCount: 0,
      modality: "cardio",
      details: {
        activity: "corrida",
        distanceKm: 5.2,
        caloriesKcal: 420,
        avgHeartRateZone: "Z3",
        rpe: 7,
      },
    });

    // 3. Jiu-Jitsu workout when streak does NOT advance (diet incomplete) still invalidates partner's today cache
    let bjjSetsInserted = false;
    mockDelCacheKeys.mockClear();
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("FROM users WHERE id")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("INSERT INTO workout_sessions")) {
            return {
              rows: [
                {
                  id: "dddddddd-1111-4111-8111-111111111111",
                  day_id: null,
                  modality: String(params[10]),
                  details_json: JSON.parse(String(params[11])),
                  title: String(params[3]),
                  started_at: String(params[4]),
                  finished_at: String(params[5]),
                  duration_seconds: Number(params[6]),
                  total_volume_kg: Number(params[7]),
                  photo_url: null,
                  notes: null,
                },
              ],
            };
          }
          if (sql.includes("INSERT INTO workout_sets")) {
            bjjSetsInserted = true;
            return { rows: [] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 1, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
            return { rows: [{ free_meals_week: 0 }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [{ scheduled_count: 0 }] };
          }
          if (sql.includes("FROM workout_sessions")) {
            return { rows: [{ finished_count: 2 }] };
          }
          if (sql.includes("FROM couples c")) {
            return {
              rows: [
                {
                  partner_id: USER_B_ID,
                  partner_timezone: "America/Sao_Paulo",
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );

    const bjjRes = await workoutSessionsPost(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          modality: "jiujitsu",
          title: "Treino de Jiu-Jitsu",
          durationSeconds: 3600,
          sets: [],
          details: {
            style: "gi",
            sessionType: "technique_spar",
            focus: "Guarda",
            rounds: 6,
            roundMinutes: 5,
            restMinutes: 1,
            submissions: 2,
            rpe: 8,
          },
        }),
      })
    );
    expect(bjjRes.status).toBe(201);
    const bjjJson = await bjjRes.json();
    expect(bjjSetsInserted).toBe(false);
    expect(bjjJson.streak).toBeNull();
    expect(bjjJson.session.modality).toBe("jiujitsu");
    expect(bjjJson.session.details).toEqual({
      style: "gi",
      sessionType: "technique_spar",
      focus: "Guarda",
      rounds: 6,
      roundMinutes: 5,
      restMinutes: 1,
      submissions: 2,
      rpe: 8,
    });
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`today:${USER_A_ID}:${todaySaoPaulo}`);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`today:${USER_B_ID}:${todaySaoPaulo}`);

    // 4. GET /api/workouts/sessions returns modality and parsed details
    vi.clearAllMocks();
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          session_id: "dddddddd-1111-4111-8111-111111111111",
          day_id: null,
          modality: "jiujitsu",
          details_json: { style: "nogi", rounds: 5 },
          title: "No-Gi",
          started_at: "2026-11-22T18:00:00.000Z",
          finished_at: "2026-11-22T19:00:00.000Z",
          duration_seconds: 3600,
          total_volume_kg: "0.00",
          photo_url: null,
          notes: null,
          sets: [],
          previous_sets: [],
        },
      ],
    });
    const sessionsListRes = await workoutSessionsGet(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(sessionsListRes.status).toBe(200);
    const sessionsListJson = await sessionsListRes.json();
    expect(sessionsListJson.sessions[0].modality).toBe("jiujitsu");
    expect(sessionsListJson.sessions[0].details).toEqual({ style: "nogi", rounds: 5 });

    // 5. GET /api/today returns modality/details in finishedSessionsToday and partnerWorkoutsToday
    vi.clearAllMocks();
    mockGetCachedJson.mockResolvedValueOnce(null);
    mockActiveSession();
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM users")) {
        return {
          rows: [
            {
              id: USER_A_ID,
              display_name: "Pedro",
              avatar_url: null,
              timezone: "America/Sao_Paulo",
              daily_water_goal_ml: 2000,
              daily_kcal_target: null,
              onboarding_completed: true,
            },
          ],
        };
      }
      if (sql.includes("FROM couples")) {
        return {
          rows: [
            {
              couple_id: COUPLE_A_ID,
              couple_streak: 1,
              last_both_completed_date: null,
              partner_id: USER_B_ID,
              partner_display_name: "Ana",
              partner_avatar_url: null,
              partner_timezone: "America/Sao_Paulo",
              partner_current_streak: 1,
              partner_longest_streak: 1,
              partner_freeze_tokens: 0,
              partner_last_completed_date: null,
            },
          ],
        };
      }
      if (sql.includes("SELECT COUNT(*)::int AS finished_count")) {
        return { rows: [{ finished_count: 2 }] };
      }
      if (sql.includes("FROM workout_sessions") && sql.includes("modality")) {
        return {
          rows: [
            {
              id: "cccccccc-1111-4111-8111-111111111111",
              day_id: null,
              modality: "cardio",
              details_json: { activity: "bike", distanceKm: 12.5 },
              title: "Bike",
              started_at: "2026-11-22T12:00:00.000Z",
              finished_at: "2026-11-22T12:40:00.000Z",
              duration_seconds: 2400,
              total_volume_kg: "0",
              photo_url: null,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const todayWithModalities = await todayGet(
      new NextRequest("http://localhost:3000/api/today", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(todayWithModalities.status).toBe(200);
    const todayBody = await todayWithModalities.json();
    expect(todayBody.workout.partnerWorkoutsToday).toBe(2);
    expect(todayBody.workout.finishedSessionsToday[0].modality).toBe("cardio");
    expect(todayBody.workout.finishedSessionsToday[0].details).toEqual({
      activity: "bike",
      distanceKm: 12.5,
    });
  });

  it("grants Saturday and Sunday weekend grace across check-ins, Apollo state, and push streak warnings", async () => {
    // 1. Saturday (6) and Sunday (0) waive scheduled workouts just like Friday (5)
    for (const graceDow of [0, 5, 6]) {
      expect(
        computeDayCompletion({
          loggedSlots: 4,
          totalActiveSlots: 5,
          hasScheduledWorkoutToday: true,
          finishedWorkoutsToday: 0,
          dayOfWeek: graceDow,
        })
      ).toBe(true);
    }

    // 2. Friday check-in -> skipped Saturday & Sunday -> Monday check-in connects consecutively
    const monAfterWeekend = applyConcurrentSafeCheckIn(
      { currentStreak: 5, longestStreak: 5, freezeTokens: 0, lastCompletedDate: "2026-11-27" },
      "2026-11-30"
    );
    expect(monAfterWeekend.currentStreak).toBe(6);

    // 3. Thursday check-in -> skipped Fri + Sat + Sun -> Monday connects consecutively
    const monAfterThu = applyConcurrentSafeCheckIn(
      { currentStreak: 4, longestStreak: 4, freezeTokens: 0, lastCompletedDate: "2026-11-26" },
      "2026-11-30"
    );
    expect(monAfterThu.currentStreak).toBe(5);

    // 4. Weekend check-in still grants +1 bonus streak
    const satBonus = applyConcurrentSafeCheckIn(
      { currentStreak: 5, longestStreak: 5, freezeTokens: 0, lastCompletedDate: "2026-11-27" },
      "2026-11-28"
    );
    expect(satBonus.currentStreak).toBe(6);

    // 5. Apollo avoids guilty "sad" mood on Saturday (6) & Sunday (0) evenings, keeps "sad" on weekdays (1)
    expect(
      computeApolloState({ currentStreak: 5, longestStreak: 5, completedToday: false, localHour: 21, dayOfWeek: 6 })
    ).toBe("fire");
    expect(
      computeApolloState({ currentStreak: 0, longestStreak: 0, completedToday: false, localHour: 21, dayOfWeek: 0 })
    ).toBe("idle");
    expect(
      computeApolloState({ currentStreak: 5, longestStreak: 5, completedToday: false, localHour: 21, dayOfWeek: 1 })
    ).toBe("sad");

    // 6. Push sweep suppresses streak_warning on Saturday (2026-11-28 21:00 SP -> 2026-11-29T00:00Z)
    const enqueueSpy = vi.spyOn(pushQueueModule, "enqueuePushNotification").mockResolvedValue(null);
    mockQuery.mockReset();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: USER_A_ID,
            display_name: "Pedro",
            timezone: "America/Sao_Paulo",
            notification_prefs: { mealReminders: [], streakWarningHour: 21, pushPartnerEvents: true },
            current_streak: 5,
            last_completed_date: "2026-11-27",
          },
        ],
      })
      .mockResolvedValue({ rows: [] });
    const satSweep = await runHourlyNotificationCheck(new Date("2026-11-29T00:05:00.000Z")); // 2026-11-28 21:05 SP (Sat)
    expect(satSweep.streakWarningsQueued).toBe(0);

    // Weekday Monday (2026-11-30 21:05 SP -> 2026-12-01T00:05Z) still queues streak_warning
    mockQuery.mockReset();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: USER_A_ID,
            display_name: "Pedro",
            timezone: "America/Sao_Paulo",
            notification_prefs: { mealReminders: [], streakWarningHour: 21, pushPartnerEvents: true },
            current_streak: 5,
            last_completed_date: "2026-11-27",
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ weekly_free_meals_limit: 1, total_active_slots: 4 }] })
      .mockResolvedValueOnce({ rows: [{ logged_slots: 0, free_meals_today: 0 }] })
      .mockResolvedValueOnce({ rows: [{ free_meals_week: 0 }] })
      .mockResolvedValueOnce({ rows: [{ scheduled_count: 1 }] })
      .mockResolvedValueOnce({ rows: [{ finished_count: 0 }] })
      .mockResolvedValue({ rows: [] });
    const monSweep = await runHourlyNotificationCheck(new Date("2026-12-01T00:05:00.000Z"));
    expect(monSweep.streakWarningsQueued).toBe(1);
    expect(enqueueSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "streak_warning", userId: USER_A_ID })
    );
    enqueueSpy.mockRestore();
  });
});
