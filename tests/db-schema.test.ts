import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { runInTransaction } from "../src/lib/db/tx";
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
