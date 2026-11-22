import Redis from "ioredis";

const globalForRedis = globalThis as unknown as {
  __tandemRedis?: Redis | null;
};

const RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call("TTL", KEYS[1])
if ttl < 0 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetInSeconds: number;
}

function isRedisDisabledInTests(): boolean {
  if (process.env.NODE_ENV === "production") {
    return false;
  }
  const url = process.env.REDIS_URL?.trim();
  return !url || url === "disabled" || url === "none";
}

/**
 * Returns the singleton `ioredis` client, or `null` only when `REDIS_URL` is
 * intentionally disabled in non-production / unit-test environments.
 */
export function getRedis(): Redis | null {
  if (isRedisDisabledInTests()) {
    return null;
  }

  if (globalForRedis.__tandemRedis) {
    return globalForRedis.__tandemRedis;
  }

  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    throw new Error("REDIS_URL environment variable is required in production");
  }

  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: false,
    connectTimeout: 5_000,
    lazyConnect: true,
  });

  globalForRedis.__tandemRedis = client;
  return client;
}

/**
 * Reads and parses a JSON value from Redis, returning `null` on cache miss
 * or when Redis is intentionally disabled in unit tests.
 */
export async function getCachedJson<T>(key: string): Promise<T | null> {
  const client = getRedis();
  if (!client) return null;

  const raw = await client.get(key);
  if (raw === null) return null;
  return JSON.parse(raw) as T;
}

/**
 * Serializes `val` as JSON and stores it under `key` with an expiration in seconds.
 */
export async function setCachedJson(
  key: string,
  val: unknown,
  ttlSeconds: number
): Promise<void> {
  const client = getRedis();
  if (!client) return;

  const serialized = JSON.stringify(val);
  if (ttlSeconds > 0) {
    await client.set(key, serialized, "EX", Math.floor(ttlSeconds));
  } else {
    await client.set(key, serialized);
  }
}

/**
 * Deletes one or more cache keys from Redis.
 */
export async function delCacheKeys(...keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const client = getRedis();
  if (!client) return;

  await client.del(...keys);
}

/**
 * Enforces an atomic Redis rate limit using a Lua `INCR` + `EXPIRE` script.
 */
export async function checkRateLimit(
  key: string,
  maxAttempts: number,
  windowSeconds: number
): Promise<RateLimitResult> {
  const client = getRedis();
  if (!client) {
    return {
      allowed: true,
      remaining: maxAttempts,
      resetInSeconds: windowSeconds,
    };
  }

  const result = (await client.eval(
    RATE_LIMIT_LUA,
    1,
    key,
    String(Math.max(1, Math.floor(windowSeconds)))
  )) as [number | string, number | string];

  const current = Number(result[0]);
  const resetInSeconds = Math.max(0, Number(result[1]));

  return {
    allowed: current <= maxAttempts,
    remaining: Math.max(0, maxAttempts - current),
    resetInSeconds,
  };
}

/**
 * Clears the cached Redis singleton (for unit test isolation).
 */
export function resetRedisForTests(): void {
  if (globalForRedis.__tandemRedis) {
    globalForRedis.__tandemRedis.disconnect();
    globalForRedis.__tandemRedis = undefined;
  }
}

/**
 * Gracefully closes the Redis connection.
 */
export async function closeRedis(): Promise<void> {
  if (globalForRedis.__tandemRedis) {
    const client = globalForRedis.__tandemRedis;
    globalForRedis.__tandemRedis = undefined;
    await client.quit();
  }
}
