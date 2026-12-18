import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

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

import { getRequestSignals, signAccessToken } from "../src/lib/security/session";
import {
  GET as goalsGet,
  POST as goalsPost,
  PATCH as goalsPatch,
  DELETE as goalsDelete,
} from "../src/app/api/goals/route";
import {
  GET as measurementsGet,
  POST as measurementsPost,
  DELETE as measurementsDelete,
} from "../src/app/api/body/measurements/route";
import {
  GET as foodsGet,
  POST as foodsPost,
  PATCH as foodsPatch,
  DELETE as foodsDelete,
} from "../src/app/api/diet/foods/route";
import {
  GET as shoppingGet,
  POST as shoppingPost,
  PATCH as shoppingPatch,
  DELETE as shoppingDelete,
} from "../src/app/api/diet/shopping-list/route";
import {
  GET as coupleWorkoutsGet,
  POST as coupleWorkoutsPost,
  PATCH as coupleWorkoutsPatch,
  DELETE as coupleWorkoutsDelete,
} from "../src/app/api/workouts/couple/route";
import { POST as workoutSessionsPost } from "../src/app/api/workouts/sessions/route";
import { POST as dietLogsPost } from "../src/app/api/diet/logs/route";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_OUTSIDER = "33333333-3333-4333-8333-333333333333";
const COUPLE_A = "44444444-4444-4444-8444-444444444444";
const SESSION_A = "55555555-5555-4555-8555-555555555555";
const GOAL_1 = "66666666-6666-4666-8666-666666666666";
const MEAS_1 = "77777777-7777-4777-8777-777777777777";
const FOOD_1 = "88888888-8888-4888-8888-888888888888";
const SHOP_1 = "99999999-9999-4999-8999-999999999999";
const CW_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function nativeAuthHeaders(userId = USER_A, coupleId: string | null = COUPLE_A) {
  const token = signAccessToken({
    userId,
    sessionId: SESSION_A,
    coupleId,
  });
  return {
    Authorization: `Bearer ${token}`,
    "X-Tandem-Client": "ios",
    "User-Agent": "Tandem-iOS/1.0",
    "Content-Type": "application/json",
  };
}

const DEFAULT_SIGNALS = getRequestSignals(
  new NextRequest("http://localhost:3000/api/goals", {
    headers: { "User-Agent": "Tandem-iOS/1.0" },
  })
);

function buildSessionLookupRow(params: unknown[]) {
  const userId = String(params[1] ?? USER_A);
  const coupleId = userId === USER_OUTSIDER ? null : COUPLE_A;
  return {
    rows: [
      {
        id: SESSION_A,
        user_id: userId,
        ip_hash: DEFAULT_SIGNALS.ipHash,
        user_agent_hash: DEFAULT_SIGNALS.userAgentHash,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        revoked_at: null,
        couple_id: coupleId,
      },
    ],
  };
}

describe("Tracking Tables & APIs (Goals, Measurements, Foods, Shopping List, Couple Workouts)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 59,
      resetInSeconds: 900,
    });
  });

  it("enforces authentication (401) and CSRF (403) across all tracking endpoints", async () => {
    expect(
      (await goalsGet(new NextRequest("http://localhost:3000/api/goals"))).status
    ).toBe(401);
    expect(
      (
        await measurementsGet(
          new NextRequest("http://localhost:3000/api/body/measurements")
        )
      ).status
    ).toBe(401);
    expect(
      (await foodsGet(new NextRequest("http://localhost:3000/api/diet/foods")))
        .status
    ).toBe(401);
    expect(
      (
        await shoppingGet(
          new NextRequest("http://localhost:3000/api/diet/shopping-list")
        )
      ).status
    ).toBe(401);
    expect(
      (
        await coupleWorkoutsGet(
          new NextRequest("http://localhost:3000/api/workouts/couple")
        )
      ).status
    ).toBe(401);

    for (const call of [
      () =>
        goalsPost(
          new NextRequest("http://localhost:3000/api/goals", {
            method: "POST",
            body: "{}",
          })
        ),
      () =>
        measurementsPost(
          new NextRequest("http://localhost:3000/api/body/measurements", {
            method: "POST",
            body: "{}",
          })
        ),
      () =>
        foodsPost(
          new NextRequest("http://localhost:3000/api/diet/foods", {
            method: "POST",
            body: "{}",
          })
        ),
      () =>
        shoppingPost(
          new NextRequest("http://localhost:3000/api/diet/shopping-list", {
            method: "POST",
            body: "{}",
          })
        ),
      () =>
        coupleWorkoutsPost(
          new NextRequest("http://localhost:3000/api/workouts/couple", {
            method: "POST",
            body: "{}",
          })
        ),
    ]) {
      const res = await call();
      expect(res.status).toBe(403);
    }
  });

  it("creates, lists with live progress, updates, and blocks IDOR on /api/goals", async () => {
    mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM sessions s")) {
        return buildSessionLookupRow(params);
      }
      if (sql.includes("INSERT INTO user_goals")) {
        return {
          rows: [
            {
              id: GOAL_1,
              user_id: USER_A,
              couple_id: COUPLE_A,
              code: "couple-3x",
              title: "3 treinos em casal",
              subtitle: "Meta semanal da dupla",
              period: "weekly",
              metric: "couple_workouts",
              target_count: 3,
              target_value: null,
              unit: "treinos",
              manual_progress: 0,
              accent: "orange",
              is_shared: true,
              is_celebrated: false,
              completed_at: null,
              created_at: "2026-12-18T10:00:00.000Z",
              updated_at: "2026-12-18T10:00:00.000Z",
            },
          ],
        };
      }
      if (sql.includes("SELECT timezone, height_cm, target_weight_kg")) {
        return {
          rows: [
            { timezone: "America/Sao_Paulo", height_cm: "178", target_weight_kg: "76" },
          ],
        };
      }
      if (sql.includes("FROM user_goals") && sql.includes("ORDER BY")) {
        return {
          rows: [
            {
              id: GOAL_1,
              user_id: USER_A,
              couple_id: COUPLE_A,
              code: "couple-3x",
              title: "3 treinos em casal",
              subtitle: "Meta semanal da dupla",
              period: "weekly",
              metric: "couple_workouts",
              target_count: 3,
              target_value: null,
              unit: "treinos",
              manual_progress: 0,
              accent: "orange",
              is_shared: true,
              is_celebrated: false,
              completed_at: null,
              created_at: "2026-12-18T10:00:00.000Z",
              updated_at: "2026-12-18T10:00:00.000Z",
            },
          ],
        };
      }
      if (sql.includes("FROM user_streaks")) {
        return { rows: [{ current_streak: 5 }] };
      }
      if (sql.includes("FROM workout_sessions")) {
        return {
          rows: [
            {
              weekly_workouts: 4,
              monthly_workouts: 12,
              yearly_workouts: 90,
              weekly_cardio: 2,
              monthly_cardio: 6,
              weekly_jiujitsu: 2,
              monthly_jiujitsu: 8,
            },
          ],
        };
      }
      if (sql.includes("FROM couple_workouts")) {
        return { rows: [{ weekly_couple: 2, monthly_couple: 5 }] };
      }
      if (sql.includes("FROM body_measurements")) {
        return { rows: [{ weight_kg: "78.4" }] };
      }
      if (sql.includes("FROM user_goals") && sql.includes("WHERE id = $1")) {
        return {
          rows: [
            {
              id: GOAL_1,
              user_id: USER_A,
              couple_id: COUPLE_A,
              code: "couple-3x",
              title: "3 treinos em casal",
              subtitle: "",
              period: "weekly",
              metric: "couple_workouts",
              target_count: 3,
              target_value: null,
              unit: "treinos",
              manual_progress: 0,
              accent: "orange",
              is_shared: false,
              is_celebrated: false,
              completed_at: null,
              created_at: "2026-12-18T10:00:00.000Z",
              updated_at: "2026-12-18T10:00:00.000Z",
            },
          ],
        };
      }
      return { rows: [] };
    });

    const createRes = await goalsPost(
      new NextRequest("http://localhost:3000/api/goals", {
        method: "POST",
        headers: nativeAuthHeaders(),
        body: JSON.stringify({
          code: "couple-3x",
          title: "3 treinos em casal",
          subtitle: "Meta semanal da dupla",
          period: "weekly",
          metric: "coupleWorkouts",
          targetCount: 3,
          unit: "treinos",
          isShared: true,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createdJson = await createRes.json();
    expect(createdJson.goal.metric).toBe("couple_workouts");

    const listRes = await goalsGet(
      new NextRequest("http://localhost:3000/api/goals", {
        headers: nativeAuthHeaders(),
      })
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.goals[0].currentValue).toBe(2);
    expect(listJson.goals[0].progressPct).toBe(67);

    // Outsider cannot PATCH or DELETE USER_A's goal
    const idorPatch = await goalsPatch(
      new NextRequest("http://localhost:3000/api/goals", {
        method: "PATCH",
        headers: nativeAuthHeaders(USER_OUTSIDER, null),
        body: JSON.stringify({ id: GOAL_1, completed: true }),
      })
    );
    expect(idorPatch.status).toBe(403);

    const idorDelete = await goalsDelete(
      new NextRequest(`http://localhost:3000/api/goals?id=${GOAL_1}`, {
        method: "DELETE",
        headers: nativeAuthHeaders(USER_OUTSIDER, null),
      })
    );
    expect(idorDelete.status).toBe(403);
  });

  it("logs and computes evolution deltas on /api/body/measurements", async () => {
    mockWithTransaction.mockImplementation(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("INSERT INTO body_measurements")) {
            return {
              rows: [
                {
                  id: MEAS_1,
                  user_id: USER_A,
                  couple_id: COUPLE_A,
                  measured_date: "2026-12-18",
                  weight_kg: "78.20",
                  body_fat_pct: "14.5",
                  muscle_mass_kg: "37.8",
                  waist_cm: "81.0",
                  chest_cm: null,
                  arm_cm: null,
                  thigh_cm: null,
                  hip_cm: null,
                  source: "manual",
                  notes: "Jejum",
                  created_at: "2026-12-18T11:00:00.000Z",
                  updated_at: "2026-12-18T11:00:00.000Z",
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );

    mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM sessions s")) {
        return buildSessionLookupRow(params);
      }
      if (sql.includes("SELECT timezone, height_cm, target_weight_kg")) {
        return {
          rows: [
            { timezone: "America/Sao_Paulo", height_cm: "180", target_weight_kg: "75.0" },
          ],
        };
      }
      if (sql.includes("FROM body_measurements") && sql.includes("ORDER BY")) {
        return {
          rows: [
            {
              id: MEAS_1,
              user_id: USER_A,
              couple_id: COUPLE_A,
              measured_date: "2026-12-18",
              weight_kg: "78.20",
              body_fat_pct: "14.5",
              muscle_mass_kg: "37.8",
              waist_cm: "81.0",
              chest_cm: null,
              arm_cm: null,
              thigh_cm: null,
              hip_cm: null,
              source: "manual",
              notes: "Jejum",
              created_at: "2026-12-18T11:00:00.000Z",
              updated_at: "2026-12-18T11:00:00.000Z",
            },
            {
              id: "77777777-7777-4777-8777-777777777770",
              user_id: USER_A,
              couple_id: COUPLE_A,
              measured_date: "2026-12-01",
              weight_kg: "80.00",
              body_fat_pct: "16.0",
              muscle_mass_kg: "37.5",
              waist_cm: "83.5",
              chest_cm: null,
              arm_cm: null,
              thigh_cm: null,
              hip_cm: null,
              source: "manual",
              notes: null,
              created_at: "2026-12-01T11:00:00.000Z",
              updated_at: "2026-12-01T11:00:00.000Z",
            },
          ],
        };
      }
      if (sql.includes("FROM body_measurements") && sql.includes("WHERE id = $1")) {
        return { rows: [{ id: MEAS_1, user_id: USER_A }] };
      }
      return { rows: [] };
    });

    const postRes = await measurementsPost(
      new NextRequest("http://localhost:3000/api/body/measurements", {
        method: "POST",
        headers: nativeAuthHeaders(),
        body: JSON.stringify({
          weightKg: 78.2,
          bodyFatPct: 14.5,
          waistCm: 81.0,
          targetWeightKg: 75,
        }),
      })
    );
    expect(postRes.status).toBe(201);

    const getRes = await measurementsGet(
      new NextRequest("http://localhost:3000/api/body/measurements", {
        headers: nativeAuthHeaders(),
      })
    );
    expect(getRes.status).toBe(200);
    const getJson = await getRes.json();
    expect(getJson.summary.weightDeltaKg).toBe(-1.8);
    expect(getJson.summary.bodyFatDeltaPct).toBe(-1.5);
    expect(getJson.summary.waistDeltaCm).toBe(-2.5);
    expect(getJson.summary.remainingToTargetKg).toBe(3.2);
    expect(getJson.summary.bmi).toBe(24.1);

    const delIdor = await measurementsDelete(
      new NextRequest(`http://localhost:3000/api/body/measurements?id=${MEAS_1}`, {
        method: "DELETE",
        headers: nativeAuthHeaders(USER_OUTSIDER, null),
      })
    );
    expect(delIdor.status).toBe(403);
  });

  it("manages foods catalog + custom scanned foods and protects global catalog on /api/diet/foods", async () => {
    mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM sessions s")) {
        return buildSessionLookupRow(params);
      }
      if (sql.includes("INSERT INTO foods")) {
        return {
          rows: [
            {
              id: FOOD_1,
              slug: null,
              owner_user_id: USER_A,
              couple_id: COUPLE_A,
              name: "Iogurte Proteico",
              aliases: ["iogurte", "yopro"],
              category: "Laticínios",
              brand: "YoPRO",
              barcode: "7891025123456",
              source: "openfoodfacts",
              default_grams: "250",
              serving_label: "1 garrafinha",
              kcal_per_100g: "60",
              protein_per_100g: "6.0",
              carbs_per_100g: "4.5",
              fat_per_100g: "1.5",
              fiber_per_100g: "0",
              sodium_mg_per_100g: "45",
              is_recurring: true,
              is_favorite: true,
              ingredients_json: [],
              created_at: "2026-12-18T12:00:00.000Z",
              updated_at: "2026-12-18T12:00:00.000Z",
            },
          ],
        };
      }
      if (sql.includes("FROM foods") && sql.includes("WHERE id = $1")) {
        if (params[0] === "88888888-8888-4888-8888-888888888800") {
          return {
            rows: [
              {
                id: "88888888-8888-4888-8888-888888888800",
                owner_user_id: null,
                couple_id: null,
              },
            ],
          };
        }
        return {
          rows: [
            {
              id: FOOD_1,
              slug: null,
              owner_user_id: USER_A,
              couple_id: COUPLE_A,
              name: "Iogurte Proteico",
              aliases: ["iogurte"],
              category: "Laticínios",
              brand: "YoPRO",
              barcode: "7891025123456",
              source: "openfoodfacts",
              default_grams: "250",
              serving_label: "1 garrafinha",
              kcal_per_100g: "60",
              protein_per_100g: "6.0",
              carbs_per_100g: "4.5",
              fat_per_100g: "1.5",
              fiber_per_100g: "0",
              sodium_mg_per_100g: "45",
              is_recurring: true,
              is_favorite: true,
              ingredients_json: [],
              created_at: "2026-12-18T12:00:00.000Z",
              updated_at: "2026-12-18T12:00:00.000Z",
            },
          ],
        };
      }
      return { rows: [] };
    });

    const createFoodRes = await foodsPost(
      new NextRequest("http://localhost:3000/api/diet/foods", {
        method: "POST",
        headers: nativeAuthHeaders(),
        body: JSON.stringify({
          name: "Iogurte Proteico",
          category: "Laticínios",
          brand: "YoPRO",
          barcode: "7891025123456",
          source: "openfoodfacts",
          defaultGrams: 250,
          servingLabel: "1 garrafinha",
          kcalPer100g: 60,
          proteinPer100g: 6.0,
          carbsPer100g: 4.5,
          fatPer100g: 1.5,
          isRecurring: true,
          isFavorite: true,
        }),
      })
    );
    expect(createFoodRes.status).toBe(201);
    const createdFoodJson = await createFoodRes.json();
    expect(createdFoodJson.food.barcode).toBe("7891025123456");

    // Global TACO seed item cannot be modified or deleted by a user
    const globalPatchRes = await foodsPatch(
      new NextRequest("http://localhost:3000/api/diet/foods", {
        method: "PATCH",
        headers: nativeAuthHeaders(),
        body: JSON.stringify({
          id: "88888888-8888-4888-8888-888888888800",
          name: "Hacked",
        }),
      })
    );
    expect(globalPatchRes.status).toBe(403);

    const globalDeleteRes = await foodsDelete(
      new NextRequest(
        "http://localhost:3000/api/diet/foods?id=88888888-8888-4888-8888-888888888800",
        {
          method: "DELETE",
          headers: nativeAuthHeaders(),
        }
      )
    );
    expect(globalDeleteRes.status).toBe(403);
  });

  it("supports couple-shared CRUD and check-off on /api/diet/shopping-list", async () => {
    mockWithTransaction.mockImplementation(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM foods")) {
            return { rows: [{ id: FOOD_1 }] };
          }
          if (sql.includes("INSERT INTO shopping_items")) {
            return {
              rows: [
                {
                  id: SHOP_1,
                  user_id: USER_A,
                  couple_id: COUPLE_A,
                  food_id: FOOD_1,
                  name: "Peito de frango",
                  quantity: "2",
                  unit: "kg",
                  category: "protein",
                  is_shared: true,
                  is_checked: false,
                  checked_by_user_id: null,
                  checked_at: null,
                  meal_slot_hint: "Almoço",
                  notes: null,
                  created_at: "2026-12-18T12:00:00.000Z",
                  updated_at: "2026-12-18T12:00:00.000Z",
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );

    mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM sessions s")) {
        return buildSessionLookupRow(params);
      }
      if (sql.includes("FROM shopping_items") && sql.includes("WHERE id = $1")) {
        return {
          rows: [
            {
              id: SHOP_1,
              user_id: USER_A,
              couple_id: COUPLE_A,
              food_id: FOOD_1,
              name: "Peito de frango",
              quantity: "2",
              unit: "kg",
              category: "protein",
              is_shared: true,
              is_checked: false,
              checked_by_user_id: null,
              checked_at: null,
              meal_slot_hint: "Almoço",
              notes: null,
              created_at: "2026-12-18T12:00:00.000Z",
              updated_at: "2026-12-18T12:00:00.000Z",
            },
          ],
        };
      }
      if (sql.includes("UPDATE shopping_items")) {
        return {
          rows: [
            {
              id: SHOP_1,
              user_id: USER_A,
              couple_id: COUPLE_A,
              food_id: FOOD_1,
              name: "Peito de frango",
              quantity: "2",
              unit: "kg",
              category: "protein",
              is_shared: true,
              is_checked: true,
              checked_by_user_id: USER_B,
              checked_at: "2026-12-18T13:00:00.000Z",
              meal_slot_hint: "Almoço",
              notes: null,
              created_at: "2026-12-18T12:00:00.000Z",
              updated_at: "2026-12-18T13:00:00.000Z",
            },
          ],
        };
      }
      return { rows: [] };
    });

    const addRes = await shoppingPost(
      new NextRequest("http://localhost:3000/api/diet/shopping-list", {
        method: "POST",
        headers: nativeAuthHeaders(),
        body: JSON.stringify({
          foodId: FOOD_1,
          name: "Peito de frango",
          quantity: 2,
          unit: "kg",
          category: "protein",
          isShared: true,
          mealSlotHint: "Almoço",
        }),
      })
    );
    expect(addRes.status).toBe(201);

    // Partner USER_B in the same couple can check off shared item
    const partnerCheckRes = await shoppingPatch(
      new NextRequest("http://localhost:3000/api/diet/shopping-list", {
        method: "PATCH",
        headers: nativeAuthHeaders(USER_B, COUPLE_A),
        body: JSON.stringify({ id: SHOP_1, isChecked: true }),
      })
    );
    expect(partnerCheckRes.status).toBe(200);
    const partnerJson = await partnerCheckRes.json();
    expect(partnerJson.item.isChecked).toBe(true);
    expect(partnerJson.item.checkedByUserId).toBe(USER_B);

    // Outsider is blocked with 403
    const outsiderDelete = await shoppingDelete(
      new NextRequest(`http://localhost:3000/api/diet/shopping-list?id=${SHOP_1}`, {
        method: "DELETE",
        headers: nativeAuthHeaders(USER_OUTSIDER, null),
      })
    );
    expect(outsiderDelete.status).toBe(403);
  });

  it("tracks couple workouts & stats on /api/workouts/couple and links withPartner sessions", async () => {
    mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM sessions s")) {
        return buildSessionLookupRow(params);
      }
      if (sql.includes("SELECT timezone, height_cm, target_weight_kg")) {
        return {
          rows: [{ timezone: "America/Sao_Paulo", height_cm: null, target_weight_kg: null }],
        };
      }
      if (sql.includes("SELECT partner_a_id, partner_b_id")) {
        return { rows: [{ partner_a_id: USER_A, partner_b_id: USER_B }] };
      }
      if (sql.includes("FROM couple_workouts") && sql.includes("ORDER BY")) {
        return {
          rows: [
            {
              id: CW_1,
              couple_id: COUPLE_A,
              initiator_user_id: USER_A,
              partner_user_id: USER_B,
              modality: "jiujitsu",
              title: "Treino No-Gi em casal",
              status: "completed",
              workout_date: "2026-12-18",
              started_at: "2026-12-18T14:00:00.000Z",
              finished_at: "2026-12-18T15:00:00.000Z",
              duration_seconds: 3600,
              combined_volume_kg: "0",
              initiator_session_id: WS_1,
              partner_session_id: null,
              notes: "5 rounds",
              created_at: "2026-12-18T15:00:00.000Z",
              updated_at: "2026-12-18T15:00:00.000Z",
            },
          ],
        };
      }
      if (sql.includes("FROM couple_workouts") && sql.includes("total_count")) {
        return {
          rows: [
            {
              total_count: 4,
              completed_count: 4,
              weekly_count: 2,
              monthly_count: 4,
              total_volume_kg: "4200",
              total_seconds: "14400",
              strength_count: 2,
              cardio_count: 1,
              jiujitsu_count: 1,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const getRes = await coupleWorkoutsGet(
      new NextRequest("http://localhost:3000/api/workouts/couple", {
        headers: nativeAuthHeaders(),
      })
    );
    expect(getRes.status).toBe(200);
    const getJson = await getRes.json();
    expect(getJson.stats.totalCoupleWorkouts).toBe(4);
    expect(getJson.stats.totalMinutesTogether).toBe(240);
    expect(getJson.stats.favoriteModality).toBe("strength");

    let cwInserted = false;
    mockWithTransaction.mockImplementation(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM users WHERE id")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("INSERT INTO workout_sessions")) {
            return {
              rows: [
                {
                  id: WS_1,
                  day_id: null,
                  modality: "cardio",
                  details_json: { activity: "Corrida" },
                  title: "Corrida no Parque em Casal",
                  started_at: "2026-12-18T14:00:00.000Z",
                  finished_at: "2026-12-18T14:40:00.000Z",
                  duration_seconds: 2400,
                  total_volume_kg: 0,
                  photo_url: null,
                  notes: null,
                },
              ],
            };
          }
          if (sql.includes("SELECT partner_a_id, partner_b_id")) {
            return { rows: [{ partner_a_id: USER_A, partner_b_id: USER_B }] };
          }
          if (sql.includes("INSERT INTO couple_workouts")) {
            cwInserted = true;
            return { rows: [{ id: CW_1 }] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 0, free_meals_today: 0 }] };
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
          return { rows: [] };
        }),
      })
    );

    const sessionRes = await workoutSessionsPost(
      new NextRequest("http://localhost:3000/api/workouts/sessions", {
        method: "POST",
        headers: nativeAuthHeaders(),
        body: JSON.stringify({
          modality: "cardio",
          title: "Corrida no Parque em Casal",
          durationSeconds: 2400,
          withPartner: true,
          details: { activity: "Corrida", distanceKm: 5 },
        }),
      })
    );
    expect(sessionRes.status).toBe(201);
    const sessionJson = await sessionRes.json();
    expect(cwInserted).toBe(true);
    expect(sessionJson.session.withPartner).toBe(true);
    expect(sessionJson.session.coupleWorkoutId).toBe(CW_1);

    // Couple workout PATCH & DELETE enforce cross-couple 403
    mockWithTransaction.mockImplementation(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM couple_workouts")) {
            return {
              rows: [
                {
                  id: CW_1,
                  couple_id: COUPLE_A,
                  initiator_user_id: USER_A,
                  partner_user_id: USER_B,
                  modality: "strength",
                  title: "Treino",
                  status: "active",
                  workout_date: "2026-12-18",
                  started_at: "2026-12-18T14:00:00.000Z",
                  finished_at: null,
                  duration_seconds: null,
                  combined_volume_kg: "0",
                  initiator_session_id: WS_1,
                  partner_session_id: null,
                  notes: null,
                  created_at: "2026-12-18T14:00:00.000Z",
                  updated_at: "2026-12-18T14:00:00.000Z",
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );

    const otherCoupleId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const patchForbidden = await coupleWorkoutsPatch(
      new NextRequest("http://localhost:3000/api/workouts/couple", {
        method: "PATCH",
        headers: nativeAuthHeaders(USER_OUTSIDER, otherCoupleId),
        body: JSON.stringify({ id: CW_1, status: "completed" }),
      })
    );
    expect(patchForbidden.status).toBe(403);

    const deleteForbidden = await coupleWorkoutsDelete(
      new NextRequest(`http://localhost:3000/api/workouts/couple?id=${CW_1}`, {
        method: "DELETE",
        headers: nativeAuthHeaders(USER_OUTSIDER, otherCoupleId),
      })
    );
    expect(deleteForbidden.status).toBe(403);
  });

  it("persists foodId and computed macros onto meal_logs when logging a food", async () => {
    let nutritionUpdateParams: unknown[] | null = null;
    mockWithTransaction.mockImplementation(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("FROM users WHERE id")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM foods")) {
            return {
              rows: [
                {
                  id: FOOD_1,
                  owner_user_id: null,
                  couple_id: null,
                  name: "Peito de frango grelhado",
                  default_grams: "150",
                  kcal_per_100g: "159",
                  protein_per_100g: "32.0",
                  carbs_per_100g: "0.0",
                  fat_per_100g: "2.5",
                },
              ],
            };
          }
          if (sql.includes("INSERT INTO meal_logs")) {
            return {
              rows: [
                {
                  id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                  user_id: USER_A,
                  couple_id: COUPLE_A,
                  slot_id: null,
                  option_id: null,
                  custom_title: "Peito de frango grelhado",
                  is_free_meal: false,
                  photo_url: null,
                  logged_date: "2026-12-18",
                  idempotency_key: null,
                  created_at: "2026-12-18T14:00:00.000Z",
                },
              ],
            };
          }
          if (sql.includes("UPDATE meal_logs")) {
            nutritionUpdateParams = params;
            return { rows: [] };
          }
          if (sql.includes("FROM diet_plans")) {
            return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 4 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
            return { rows: [{ logged_slots: 1, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM meal_logs") && sql.includes("free_meals_week")) {
            return { rows: [{ free_meals_week: 0 }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [{ scheduled_count: 1 }] };
          }
          if (sql.includes("FROM workout_sessions")) {
            return { rows: [{ finished_count: 0 }] };
          }
          return { rows: [] };
        }),
      })
    );

    mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM sessions s")) {
        return buildSessionLookupRow(params);
      }
      return { rows: [] };
    });

    const res = await dietLogsPost(
      new NextRequest("http://localhost:3000/api/diet/logs", {
        method: "POST",
        headers: nativeAuthHeaders(),
        body: JSON.stringify({
          foodId: FOOD_1,
          grams: 200,
        }),
      })
    );
    expect(res.status).toBe(201);
    expect(nutritionUpdateParams).toEqual([
      "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      FOOD_1,
      200,
      318,
      64,
      0,
      5,
    ]);
  });
});
