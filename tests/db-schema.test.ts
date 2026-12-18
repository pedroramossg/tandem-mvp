import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { runInTransaction } from "../src/lib/db/tx";
import { getPool, closePool } from "../src/lib/db/pool";
import {
  getRedis,
  getCachedJson,
  setCachedJson,
  delCacheKeys,
  checkRateLimit,
  resetRedisForTests,
} from "../src/lib/cache/redis";

describe("Database schema & transaction wrapper", () => {
  it("defines all 19 spec tables and required indexes", () => {
    const sql = fs.readFileSync(path.join(process.cwd(), "sql/001_init.sql"), "utf8");
    for (const table of [
      "users",
      "sessions",
      "audit_logs",
      "couples",
      "user_streaks",
      "diet_plans",
      "meal_slots",
      "meal_options",
      "meal_logs",
      "water_logs",
      "workout_routines",
      "workout_days",
      "workout_exercises",
      "workout_sessions",
      "workout_sets",
      "feed_posts",
      "post_reactions",
      "nudges",
      "push_subscriptions",
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }

    for (const indexName of [
      "idx_meal_logs_user_date",
      "idx_water_logs_user_date",
      "idx_workout_sessions_user_started",
      "idx_feed_posts_couple_created",
      "idx_sessions_user_active",
    ]) {
      expect(sql).toContain(indexName);
    }

    expect(sql).toContain("gen_random_uuid()");
  });

  it("defines 008 tracking tables (goals, body measurements, foods, shopping, couple workouts) and TACO seed", () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), "sql/008_tracking_goals_foods_shopping_couple_workouts.sql"),
      "utf8"
    );
    for (const table of [
      "user_goals",
      "body_measurements",
      "foods",
      "shopping_items",
      "couple_workouts",
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }

    for (const indexName of [
      "idx_user_goals_user_created",
      "idx_body_measurements_user_date",
      "idx_foods_barcode",
      "idx_shopping_items_couple_checked",
      "idx_couple_workouts_couple_date",
      "idx_workout_sessions_couple_partner",
    ]) {
      expect(sql).toContain(indexName);
    }

    expect(sql).toContain("ON CONFLICT (slug) DO NOTHING");
  });

  it("contains zero SELECT * queries across sql/ and src/", () => {
    const roots = ["sql", "src"];
    const matches: string[] = [];

    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.(sql|ts|tsx)$/i.test(entry.name)) {
          const content = fs.readFileSync(full, "utf8");
          if (/SELECT\s+\*/i.test(content)) {
            matches.push(full);
          }
        }
      }
    };

    for (const root of roots) {
      walk(path.join(process.cwd(), root));
    }

    expect(matches).toEqual([]);
  });

  it("issues BEGIN and COMMIT when transactional callback succeeds", async () => {
    const queries: string[] = [];
    const mockClient = {
      query: vi.fn(async (q: string) => {
        queries.push(q);
        return { rows: [] };
      }),
      release: vi.fn(),
    };

    const result = await runInTransaction(mockClient as never, async () => {
      return { ok: true };
    });

    expect(result).toEqual({ ok: true });
    expect(queries).toEqual(["BEGIN", "COMMIT"]);
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it("issues ROLLBACK when transactional callback throws", async () => {
    const queries: string[] = [];
    const mockClient = {
      query: vi.fn(async (q: string) => {
        queries.push(q);
        return { rows: [] };
      }),
      release: vi.fn(),
    };

    await expect(
      runInTransaction(mockClient as never, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");

    expect(queries).toEqual(["BEGIN", "ROLLBACK"]);
    expect(mockClient.release).toHaveBeenCalledTimes(1);
    expect(mockClient.release).toHaveBeenCalledWith(undefined);
  });

  it("releases and destroys client when BEGIN rejects", async () => {
    const mockClient = {
      query: vi.fn(async () => {
        throw new Error("begin failed");
      }),
      release: vi.fn(),
    };

    await expect(
      runInTransaction(mockClient as never, async () => "unreachable")
    ).rejects.toThrow("begin failed");

    expect(mockClient.query).toHaveBeenCalledTimes(1);
    expect(mockClient.release).toHaveBeenCalledTimes(1);
    expect(mockClient.release).toHaveBeenCalledWith(true);
  });

  it("calls client.release(true) when ROLLBACK rejects and preserves original error", async () => {
    const mockClient = {
      query: vi.fn(async (q: string) => {
        if (q === "ROLLBACK") {
          throw new Error("rollback failed");
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };

    await expect(
      runInTransaction(mockClient as never, async () => {
        throw new Error("callback failed");
      })
    ).rejects.toThrow("callback failed");

    expect(mockClient.release).toHaveBeenCalledTimes(1);
    expect(mockClient.release).toHaveBeenCalledWith(true);
  });

  it("attaches an error listener on pg.Pool without leaking connection string", async () => {
    const originalDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://tandem:supersecretpass@localhost:5432/tandem";
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await closePool();
      const pool = getPool();
      expect(pool.listenerCount("error")).toBeGreaterThanOrEqual(1);

      pool.emit("error", Object.assign(new Error("idle socket closed"), { code: "ECONNRESET" }));
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(errSpy.mock.calls[0])).not.toContain("supersecretpass");
    } finally {
      errSpy.mockRestore();
      await closePool();
      if (originalDbUrl !== undefined) {
        process.env.DATABASE_URL = originalDbUrl;
      } else {
        delete process.env.DATABASE_URL;
      }
    }
  });
});

describe("Redis cache & rate limiter (disabled in unit test env)", () => {
  const originalRedisUrl = process.env.REDIS_URL;

  beforeEach(() => {
    delete process.env.REDIS_URL;
    resetRedisForTests();
  });

  afterEach(() => {
    if (originalRedisUrl !== undefined) {
      process.env.REDIS_URL = originalRedisUrl;
    } else {
      delete process.env.REDIS_URL;
    }
    resetRedisForTests();
  });

  it("gracefully no-ops cache operations and allows rate limit checks when REDIS_URL is unset", async () => {
    expect(await getCachedJson<{ a: number }>("test:key")).toBeNull();
    await expect(setCachedJson("test:key", { a: 1 }, 60)).resolves.toBeUndefined();
    await expect(delCacheKeys("test:key", "test:other")).resolves.toBeUndefined();

    const rl = await checkRateLimit("rl:test", 5, 60);
    expect(rl.allowed).toBe(true);
    expect(rl.remaining).toBe(5);
  });

  it("throws in production if REDIS_URL is missing instead of silently no-oping", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(() => getRedis()).toThrow("REDIS_URL");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
