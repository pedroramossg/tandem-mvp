// tests/security-auth.test.ts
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
}));

import { hashPassword, verifyPassword } from "../src/lib/security/password";
import {
  signAccessToken,
  verifyAccessToken,
  timingSafeEqualHex,
  timingSafeEqualSecret,
  sha256Hex,
  hashSignal,
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  shouldUseSecureCookies,
} from "../src/lib/security/session";
import { verifyCsrfOrigin, verifyCsrf } from "../src/lib/security/csrf";
import { redactSensitive } from "../src/lib/security/logger";
import {
  MAX_USERS,
  registerSchema,
  loginSchema,
  pairCoupleSchema,
} from "../src/lib/security/schemas";
import {
  requireAuth,
  requirePairedAuth,
  AuthError,
} from "../src/lib/security/auth-guard";
import { POST as registerPost } from "../src/app/api/auth/register/route";
import { POST as loginPost } from "../src/app/api/auth/login/route";
import { POST as logoutPost } from "../src/app/api/auth/logout/route";
import { GET as meGet } from "../src/app/api/auth/me/route";
import { POST as pairPost } from "../src/app/api/couple/pair/route";

const TEST_SESSION_SECRET = "test-secret-32-chars-minimum-123456";
const TEST_INVITE_SECRET = "couple-invite-secret-2026";

describe("Zero-Trust Auth & Security", () => {
  const originalSessionSecret = process.env.SESSION_SECRET;
  const originalInviteSecret = process.env.TANDEM_INVITE_SECRET;
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.TANDEM_INVITE_SECRET = TEST_INVITE_SECRET;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";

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
    if (originalInviteSecret === undefined) delete process.env.TANDEM_INVITE_SECRET;
    else process.env.TANDEM_INVITE_SECRET = originalInviteSecret;
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
  });

  it("hashes passwords with argon2 and verifies", async () => {
    const hash = await hashPassword("StrongPass!2026");
    expect(hash.startsWith("$argon2")).toBe(true);
    expect(await verifyPassword(hash, "StrongPass!2026")).toBe(true);
    expect(await verifyPassword(hash, "wrong")).toBe(false);
    expect(await verifyPassword("not-a-valid-hash", "StrongPass!2026")).toBe(false);
  });

  it("rejects tampered tokens and timing-safe checks hex equality", () => {
    const token = signAccessToken(
      { userId: "u1", coupleId: "c1", sessionId: "s1" },
      TEST_SESSION_SECRET
    );
    expect(verifyAccessToken(token, TEST_SESSION_SECRET)?.userId).toBe("u1");
    expect(verifyAccessToken(token + "a", TEST_SESSION_SECRET)).toBeNull();
    expect(verifyAccessToken(token, "wrong-secret-32-chars-minimum-000000")).toBeNull();
    expect(timingSafeEqualHex("abcd", "abcd")).toBe(true);
    expect(timingSafeEqualHex("abcd", "abce")).toBe(false);
    expect(timingSafeEqualHex("abcd", "abc")).toBe(false);

    expect(timingSafeEqualSecret("short", "much-longer-secret")).toBe(false);
    expect(timingSafeEqualSecret(TEST_INVITE_SECRET, TEST_INVITE_SECRET)).toBe(true);

    const expiredToken = signAccessToken(
      { userId: "u1", coupleId: null, sessionId: "s1" },
      TEST_SESSION_SECRET,
      -10
    );
    expect(verifyAccessToken(expiredToken, TEST_SESSION_SECRET)).toBeNull();
  });

  it("blocks cross-origin mutations, oversized inputs, and redacts secrets in logs", () => {
    expect(verifyCsrfOrigin("https://evil.com", "https://tandem.app")).toBe(false);
    expect(verifyCsrfOrigin("https://tandem.app.evil.com", "https://tandem.app")).toBe(false);
    expect(verifyCsrfOrigin("https://tandem.app", "https://tandem.app")).toBe(true);

    expect(
      registerSchema.safeParse({
        email: "a@b.com",
        displayName: "x".repeat(200),
        password: "123",
        inviteSecret: "s",
      }).success
    ).toBe(false);
    expect(
      loginSchema.safeParse({
        email: "a@b.com",
        password: "StrongPass!2026",
        extraField: "attack",
      }).success
    ).toBe(false);
    expect(
      pairCoupleSchema.safeParse({
        inviteCode: "x".repeat(200),
      }).success
    ).toBe(false);

    const scrubbed = redactSensitive({
      password: "secret",
      token: "jwt123",
      email: "pedro@test.com",
      nested: { refresh_token_hash: "deadbeef", inviteSecret: "topsecret" },
    });
    const serialized = JSON.stringify(scrubbed);
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("jwt123");
    expect(serialized).not.toContain("deadbeef");
    expect(serialized).not.toContain("topsecret");
    expect(serialized).not.toContain("pedro@test.com");
  });

  it("gates Secure cookie attribute on HTTPS NEXT_PUBLIC_APP_URL", () => {
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    expect(shouldUseSecureCookies()).toBe(false);

    process.env.NEXT_PUBLIC_APP_URL = "https://tandem.example.com";
    expect(shouldUseSecureCookies()).toBe(true);
  });

  it("validates CSRF on state-changing requests and allows safe methods", () => {
    const getReq = new NextRequest("http://localhost:3000/api/auth/me", {
      method: "GET",
    });
    expect(verifyCsrf(getReq)).toBe(true);

    const evilPost = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { origin: "https://evil.com" },
    });
    expect(verifyCsrf(evilPost)).toBe(false);

    const missingOriginPost = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
    });
    expect(verifyCsrf(missingOriginPost)).toBe(false);

    const validPost = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { origin: "http://localhost:3000" },
    });
    expect(verifyCsrf(validPost)).toBe(true);
  });

  it("requireAuth rejects missing, forged, and revoked cookies with 401 and enforces pairing", async () => {
    const noCookieReq = new NextRequest("http://localhost:3000/api/auth/me");
    await expect(requireAuth(noCookieReq)).rejects.toMatchObject({
      status: 401,
    });
    expect(mockQuery).not.toHaveBeenCalled();

    const forgedReq = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: {
        cookie: `${ACCESS_COOKIE_NAME}=v1.tampered.sig`,
      },
    });
    await expect(requireAuth(forgedReq)).rejects.toBeInstanceOf(AuthError);
    await expect(requireAuth(forgedReq)).rejects.toMatchObject({ status: 401 });

    const validToken = signAccessToken(
      { userId: "u1", coupleId: null, sessionId: "s1" },
      TEST_SESSION_SECRET
    );
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s1",
          user_id: "u1",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("unknown"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: new Date().toISOString(),
          couple_id: null,
        },
      ],
    });
    const revokedReq = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: {
        cookie: `${ACCESS_COOKIE_NAME}=${validToken}`,
      },
    });
    await expect(requireAuth(revokedReq)).rejects.toMatchObject({ status: 401 });

    // Unpaired user passes requireAuth with coupleId=null, fails requirePairedAuth with 403
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s1",
          user_id: "u1",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("unknown"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: null,
        },
      ],
    });
    const unpairedReq = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: {
        cookie: `${ACCESS_COOKIE_NAME}=${validToken}`,
      },
    });
    const authCtx = await requireAuth(unpairedReq);
    expect(authCtx.userId).toBe("u1");
    expect(authCtx.coupleId).toBeNull();

    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s1",
          user_id: "u1",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("unknown"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: null,
        },
      ],
    });
    await expect(requirePairedAuth(unpairedReq)).rejects.toMatchObject({
      status: 403,
    });
  });

  it("transparently rotates valid revocable refresh token when access cookie is absent", async () => {
    const refreshRaw = "opaque-refresh-token-value-123456";
    const txQueries: string[] = [];
    const fakeTx = {
      query: vi.fn(async (sql: string) => {
        txQueries.push(sql);
        if (sql.includes("FROM sessions")) {
          return {
            rows: [
              {
                id: "s1",
                user_id: "u1",
                ip_hash: hashSignal("unknown"),
                user_agent_hash: hashSignal("TandemTest/1.0"),
                expires_at: new Date(Date.now() + 86_400_000).toISOString(),
                revoked_at: null,
              },
            ],
          };
        }
        if (sql.includes("FROM couples")) {
          return { rows: [{ id: "c1" }] };
        }
        return { rows: [] };
      }),
    };
    mockWithTransaction.mockImplementationOnce(async (fn) => fn(fakeTx));

    const req = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: {
        "user-agent": "TandemTest/1.0",
        cookie: `${REFRESH_COOKIE_NAME}=${refreshRaw}`,
      },
    });

    const auth = await requireAuth(req);
    expect(auth.userId).toBe("u1");
    expect(auth.coupleId).toBe("c1");
    expect(auth.sessionId).toBe("s1");
    expect(auth.refreshedCookies?.accessToken).toBeTruthy();
    expect(auth.refreshedCookies?.refreshToken).toBeTruthy();
    expect(auth.refreshedCookies?.refreshToken).not.toBe(refreshRaw);
    expect(txQueries.some((q) => q.includes("FOR UPDATE"))).toBe(true);
    expect(txQueries.some((q) => q.includes("UPDATE sessions"))).toBe(true);
  });

  it("enforces TANDEM_INVITE_SECRET and MAX_USERS = 2 lock without aggregate FOR UPDATE", async () => {
    expect(MAX_USERS).toBe(2);

    // Invalid invite secret -> 403
    mockQuery.mockResolvedValue({ rows: [] });
    const badInviteReq = new NextRequest("http://localhost:3000/api/auth/register", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: "a@tandem.app",
        displayName: "Pedro",
        password: "StrongPassword!2026",
        inviteSecret: "wrong-invite",
      }),
    });
    const badInviteRes = await registerPost(badInviteReq);
    expect(badInviteRes.status).toBe(403);
    expect(badInviteRes.headers.get("cache-control")).toBe("private, no-store");

    // 2 existing users -> MAX_USERS=2 blocks 3rd user with 403
    const executedSql: string[] = [];
    const capTx = {
      query: vi.fn(async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes("SELECT id FROM users FOR UPDATE")) {
          return { rows: [{ id: "u1" }, { id: "u2" }] };
        }
        return { rows: [] };
      }),
    };
    mockWithTransaction.mockImplementationOnce(async (fn) => fn(capTx));

    const capReq = new NextRequest("http://localhost:3000/api/auth/register", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: "intruder@tandem.app",
        displayName: "Intruder",
        password: "StrongPassword!2026",
        inviteSecret: TEST_INVITE_SECRET,
      }),
    });
    const capRes = await registerPost(capReq);
    expect(capRes.status).toBe(403);
    expect(capRes.headers.get("cache-control")).toBe("private, no-store");
    expect(executedSql.some((s) => /pg_advisory_xact_lock/i.test(s))).toBe(true);
    expect(executedSql.some((s) => /SELECT\s+COUNT\s*\(\*\).*FOR\s+UPDATE/i.test(s))).toBe(false);

    // Valid 1st user registration -> 201 + cookies + no password_hash
    const okTx = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("SELECT id FROM users FOR UPDATE")) {
          return { rows: [] };
        }
        if (sql.includes("SELECT id FROM users WHERE email")) {
          return { rows: [] };
        }
        if (sql.includes("INSERT INTO users")) {
          return {
            rows: [
              {
                id: "u-new-1",
                email: "pedro@tandem.app",
                display_name: "Pedro",
                avatar_url: null,
                timezone: "America/Sao_Paulo",
                daily_water_goal_ml: 2000,
                daily_kcal_target: null,
                notification_prefs: {},
                onboarding_completed: false,
                created_at: new Date().toISOString(),
              },
            ],
          };
        }
        if (sql.includes("INSERT INTO sessions")) {
          return { rows: [{ id: "sess-1" }] };
        }
        return { rows: [] };
      }),
    };
    mockWithTransaction.mockImplementationOnce(async (fn) => fn(okTx));

    const okReq = new NextRequest("http://localhost:3000/api/auth/register", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: "Pedro@tandem.app",
        displayName: "Pedro",
        password: "StrongPassword!2026",
        inviteSecret: TEST_INVITE_SECRET,
      }),
    });
    const okRes = await registerPost(okReq);
    expect(okRes.status).toBe(201);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    const okBody = await okRes.json();
    expect(okBody.user.id).toBe("u-new-1");
    expect(okBody.user.password_hash).toBeUndefined();
    expect(okBody.user.passwordHash).toBeUndefined();
    expect(okRes.cookies.get(ACCESS_COOKIE_NAME)?.httpOnly).toBe(true);
    expect(okRes.cookies.get(REFRESH_COOKIE_NAME)?.httpOnly).toBe(true);
  });

  it("enforces login rate limiting, logout revocation, /api/auth/me, and couple/pair", async () => {
    // Login rate limited -> 429
    mockCheckRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetInSeconds: 420,
    });
    mockQuery.mockResolvedValue({ rows: [] });
    const rlReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: "pedro@tandem.app",
        password: "StrongPassword!2026",
      }),
    });
    const rlRes = await loginPost(rlReq);
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get("cache-control")).toBe("private, no-store");
    expect(rlRes.headers.get("retry-after")).toBe("420");

    // Valid login -> 200
    const storedHash = await hashPassword("StrongPassword!2026");
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "u1",
          email: "pedro@tandem.app",
          display_name: "Pedro",
          password_hash: storedHash,
          avatar_url: null,
          timezone: "America/Sao_Paulo",
          daily_water_goal_ml: 2000,
          daily_kcal_target: null,
          notification_prefs: {},
          onboarding_completed: true,
          created_at: new Date().toISOString(),
          couple_id: "c1",
        },
      ],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("INSERT INTO sessions")) return { rows: [{ id: "s1" }] };
          return { rows: [] };
        }),
      })
    );
    const loginReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: "pedro@tandem.app",
        password: "StrongPassword!2026",
      }),
    });
    const loginRes = await loginPost(loginReq);
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers.get("cache-control")).toBe("private, no-store");
    const loginJson = await loginRes.json();
    expect(loginJson.user.password_hash).toBeUndefined();
    expect(loginJson.coupleId).toBe("c1");

    // GET /api/auth/me without cookie -> 401
    const unauthMe = await meGet(new NextRequest("http://localhost:3000/api/auth/me"));
    expect(unauthMe.status).toBe(401);
    expect(unauthMe.headers.get("cache-control")).toBe("private, no-store");

    // POST /api/couple/pair without cookie -> 401
    const unauthPair = await pairPost(
      new NextRequest("http://localhost:3000/api/couple/pair", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "create" }),
      })
    );
    expect(unauthPair.status).toBe(401);

    // POST /api/couple/pair join with valid invite code
    const partnerBToken = signAccessToken(
      { userId: "u2", coupleId: null, sessionId: "s2" },
      TEST_SESSION_SECRET
    );
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s2",
          user_id: "u2",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("unknown"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: null,
        },
      ],
    });
    const validInviteCode = "ABCD1234EFGH5678";
    const validInviteHash = sha256Hex(validInviteCode);
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM couples") && sql.includes("WHERE partner_a_id")) {
            return { rows: [] };
          }
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: "c-pair-1",
                  invite_code_hash: validInviteHash,
                  partner_a_id: "u1",
                  partner_b_id: null,
                },
              ],
            };
          }
          if (sql.includes("UPDATE couples")) {
            return {
              rows: [
                {
                  id: "c-pair-1",
                  partner_a_id: "u1",
                  partner_b_id: "u2",
                  couple_streak: 0,
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );
    const pairJoinReq = new NextRequest("http://localhost:3000/api/couple/pair", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        "content-type": "application/json",
        cookie: `${ACCESS_COOKIE_NAME}=${partnerBToken}`,
      },
      body: JSON.stringify({ action: "join", inviteCode: validInviteCode }),
    });
    const pairJoinRes = await pairPost(pairJoinReq);
    expect(pairJoinRes.status).toBe(200);
    expect(pairJoinRes.headers.get("cache-control")).toBe("private, no-store");
    const pairJoinJson = await pairJoinRes.json();
    expect(pairJoinJson.coupleId).toBe("c-pair-1");
    expect(pairJoinJson.paired).toBe(true);

    // Logout revokes session and clears cookies
    mockQuery.mockResolvedValueOnce({ rows: [{ id: "s2", user_id: "u2" }] });
    mockQuery.mockResolvedValueOnce({ rows: [] }); // audit_logs
    const logoutReq = new NextRequest("http://localhost:3000/api/auth/logout", {
      method: "POST",
      headers: {
        origin: "http://localhost:3000",
        cookie: `${ACCESS_COOKIE_NAME}=${partnerBToken}`,
      },
    });
    const logoutRes = await logoutPost(logoutReq);
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("cache-control")).toBe("private, no-store");
    expect(logoutRes.cookies.get(ACCESS_COOKIE_NAME)?.value).toBe("");
    expect(logoutRes.cookies.get(REFRESH_COOKIE_NAME)?.value).toBe("");
  });

  it("handles couple invite creation, invalid/self-pair rejection, /api/auth/me profile, and device/reuse defense", async () => {
    // 1. Create couple invite hashes code before DB insert
    const partnerAToken = signAccessToken(
      { userId: "u1", coupleId: null, sessionId: "s1" },
      TEST_SESSION_SECRET
    );
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s1",
          user_id: "u1",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("TandemPWA/1.0"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: null,
        },
      ],
    });
    let insertedHash = "";
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          if (sql.includes("WHERE partner_a_id")) return { rows: [] };
          if (sql.includes("SELECT id FROM couples FOR UPDATE")) return { rows: [] };
          if (sql.includes("INSERT INTO couples")) {
            insertedHash = String(params?.[0] ?? "");
            return { rows: [{ id: "c-created-1" }] };
          }
          return { rows: [] };
        }),
      })
    );
    const createPairRes = await pairPost(
      new NextRequest("http://localhost:3000/api/couple/pair", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "user-agent": "TandemPWA/1.0",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${partnerAToken}`,
        },
        body: JSON.stringify({ action: "create" }),
      })
    );
    expect(createPairRes.status).toBe(201);
    const createPairJson = await createPairRes.json();
    expect(createPairJson.coupleId).toBe("c-created-1");
    expect(createPairJson.paired).toBe(false);
    expect(createPairJson.inviteCode).toBeTruthy();
    expect(insertedHash).toBe(sha256Hex(createPairJson.inviteCode));
    expect(insertedHash).not.toBe(createPairJson.inviteCode);

    // 2. Self-pairing rejected with 400
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s1",
          user_id: "u1",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("TandemPWA/1.0"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: null,
        },
      ],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("WHERE partner_a_id")) return { rows: [] };
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: "c-created-1",
                  invite_code_hash: insertedHash,
                  partner_a_id: "u1",
                  partner_b_id: null,
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );
    const selfPairRes = await pairPost(
      new NextRequest("http://localhost:3000/api/couple/pair", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "user-agent": "TandemPWA/1.0",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${partnerAToken}`,
        },
        body: JSON.stringify({ action: "join", inviteCode: createPairJson.inviteCode }),
      })
    );
    expect(selfPairRes.status).toBe(400);

    // 3. Invalid invite code rejected with 403
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s2",
          user_id: "u2",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("TandemPWA/1.0"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: null,
        },
      ],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("WHERE partner_a_id")) return { rows: [] };
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: "c-created-1",
                  invite_code_hash: insertedHash,
                  partner_a_id: "u1",
                  partner_b_id: null,
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );
    const badCodeRes = await pairPost(
      new NextRequest("http://localhost:3000/api/couple/pair", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "user-agent": "TandemPWA/1.0",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${signAccessToken(
            { userId: "u2", coupleId: null, sessionId: "s2" },
            TEST_SESSION_SECRET
          )}`,
        },
        body: JSON.stringify({ action: "join", inviteCode: "BADCODE123" }),
      })
    );
    expect(badCodeRes.status).toBe(403);

    // 4. GET /api/auth/me returns sanitized profile and partner
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s1",
          user_id: "u1",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("TandemPWA/1.0"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: "c-created-1",
        },
      ],
    });
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "u1",
          email: "pedro@tandem.app",
          display_name: "Pedro",
          avatar_url: null,
          timezone: "America/Sao_Paulo",
          daily_water_goal_ml: 2000,
          daily_kcal_target: null,
          notification_prefs: { streakWarningHour: 20 },
          onboarding_completed: true,
          created_at: new Date().toISOString(),
          couple_id: "c-created-1",
          partner_a_id: "u1",
          partner_b_id: "u2",
          couple_streak: 5,
          last_both_completed_date: "2026-11-20",
          partner_id: "u2",
          partner_display_name: "Ana",
          partner_avatar_url: null,
        },
      ],
    });
    const meRes = await meGet(
      new NextRequest("http://localhost:3000/api/auth/me", {
        headers: {
          "user-agent": "TandemPWA/1.0",
          cookie: `${ACCESS_COOKIE_NAME}=${partnerAToken}`,
        },
      })
    );
    expect(meRes.status).toBe(200);
    expect(meRes.headers.get("cache-control")).toBe("private, no-store");
    const meJson = await meRes.json();
    expect(meJson.user.displayName).toBe("Pedro");
    expect(meJson.user.password_hash).toBeUndefined();
    expect(meJson.couple.partner.displayName).toBe("Ana");

    // 5. Device User-Agent mismatch revokes session and rejects 401
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s1",
          user_id: "u1",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("TandemPWA/1.0"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: "c-created-1",
        },
      ],
    });
    mockQuery.mockResolvedValueOnce({ rows: [] }); // UPDATE sessions
    mockQuery.mockResolvedValueOnce({ rows: [] }); // audit_logs
    await expect(
      requireAuth(
        new NextRequest("http://localhost:3000/api/auth/me", {
          headers: {
            "user-agent": "EvilScraper/9.9",
            cookie: `${ACCESS_COOKIE_NAME}=${partnerAToken}`,
          },
        })
      )
    ).rejects.toMatchObject({ status: 401 });

    // 6. Refresh token reuse revokes all active sessions for user and rejects 401
    const txSql: string[] = [];
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          txSql.push(sql);
          if (sql.includes("FROM sessions")) {
            return {
              rows: [
                {
                  id: "s1",
                  user_id: "u1",
                  ip_hash: hashSignal("unknown"),
                  user_agent_hash: hashSignal("TandemPWA/1.0"),
                  expires_at: new Date(Date.now() + 86_400_000).toISOString(),
                  revoked_at: new Date().toISOString(),
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );
    await expect(
      requireAuth(
        new NextRequest("http://localhost:3000/api/auth/me", {
          headers: {
            "user-agent": "TandemPWA/1.0",
            cookie: `${REFRESH_COOKIE_NAME}=reused-token-123`,
          },
        })
      )
    ).rejects.toMatchObject({ status: 401 });
    expect(txSql.some((s) => s.includes("UPDATE sessions SET revoked_at = NOW() WHERE user_id"))).toBe(true);
  });

  it("blocks x-forwarded-host CSRF spoofing unless TRUST_PROXY=true and fails closed in production", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalTrustProxy = process.env.TRUST_PROXY;

    try {
      delete process.env.NEXT_PUBLIC_APP_URL;
      delete process.env.TRUST_PROXY;
      (process.env as Record<string, string | undefined>).NODE_ENV = "development";

      const spoofedReq = new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "x-forwarded-host": "evil.com",
          "x-forwarded-proto": "https",
          origin: "https://evil.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "pedro@tandem.app",
          password: "StrongPassword!2026",
        }),
      });
      expect(verifyCsrf(spoofedReq)).toBe(false);
      const spoofedRes = await loginPost(spoofedReq);
      expect(spoofedRes.status).toBe(403);
      expect(spoofedRes.headers.get("cache-control")).toBe("private, no-store");

      // In production without NEXT_PUBLIC_APP_URL and without TRUST_PROXY=true, fail closed
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      const prodUnconfiguredReq = new NextRequest("https://tandem.app/api/auth/login", {
        method: "POST",
        headers: {
          host: "tandem.app",
          origin: "https://tandem.app",
        },
      });
      expect(verifyCsrf(prodUnconfiguredReq)).toBe(false);

      // With TRUST_PROXY=true, trusted reverse-proxy x-forwarded-host is respected
      process.env.TRUST_PROXY = "true";
      const trustedProxyReq = new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          "x-forwarded-host": "app.tandem.dev",
          "x-forwarded-proto": "https",
          origin: "https://app.tandem.dev",
        },
      });
      expect(verifyCsrf(trustedProxyReq)).toBe(true);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
      if (originalTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = originalTrustProxy;
    }
  });

  it("enforces atomic couple lock (409 on duplicate create / already paired) and per-account Wi-Fi login rate limits", async () => {
    const partnerAToken = signAccessToken(
      { userId: "u1", coupleId: "c1", sessionId: "s1" },
      TEST_SESSION_SECRET
    );
    const partnerBToken = signAccessToken(
      { userId: "u2", coupleId: null, sessionId: "s2" },
      TEST_SESSION_SECRET
    );

    // 1. Duplicate create when user already belongs to a couple -> 409 Conflict
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s1",
          user_id: "u1",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("TandemPWA/1.0"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: "c1",
        },
      ],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("WHERE partner_a_id")) {
            return {
              rows: [{ id: "c1", partner_a_id: "u1", partner_b_id: null }],
            };
          }
          return { rows: [] };
        }),
      })
    );
    const dupCreateRes = await pairPost(
      new NextRequest("http://localhost:3000/api/couple/pair", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "user-agent": "TandemPWA/1.0",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${partnerAToken}`,
        },
        body: JSON.stringify({ action: "create" }),
      })
    );
    expect(dupCreateRes.status).toBe(409);

    // 2. Join when target couple is already paired (partner_b_id IS NOT NULL) -> 409 Conflict
    const code = "DEAD1234BEEF5678";
    const codeHash = sha256Hex(code);
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s2",
          user_id: "u2",
          ip_hash: hashSignal("unknown"),
          user_agent_hash: hashSignal("TandemPWA/1.0"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: null,
        },
      ],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("WHERE partner_a_id")) return { rows: [] };
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [
                {
                  id: "c1",
                  invite_code_hash: codeHash,
                  partner_a_id: "u1",
                  partner_b_id: "u3",
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );
    const alreadyPairedRes = await pairPost(
      new NextRequest("http://localhost:3000/api/couple/pair", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "user-agent": "TandemPWA/1.0",
          "content-type": "application/json",
          cookie: `${ACCESS_COOKIE_NAME}=${partnerBToken}`,
        },
        body: JSON.stringify({ action: "join", inviteCode: `  ${code.toLowerCase()}  ` }),
      })
    );
    expect(alreadyPairedRes.status).toBe(409);

    // 3. Shared home Wi-Fi: Partner A locked out on login:${ipHash}:${emailHashA}, Partner B still allowed
    const sharedIp = "203.0.113.42";
    const sharedIpHash = hashSignal(sharedIp);
    const partnerAKey = `login:${sharedIpHash}:${sha256Hex("a@tandem.app")}`;
    const partnerBKey = `login:${sharedIpHash}:${sha256Hex("b@tandem.app")}`;

    mockCheckRateLimit.mockImplementation(async (key: string) => {
      if (key === partnerAKey) {
        return { allowed: false, remaining: 0, resetInSeconds: 300 };
      }
      return { allowed: true, remaining: 5, resetInSeconds: 900 };
    });

    const lockedPartnerARes = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "x-forwarded-for": sharedIp,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "a@tandem.app",
          password: "WrongPassword!2026",
        }),
      })
    );
    expect(lockedPartnerARes.status).toBe(429);

    const partnerBHash = await hashPassword("PartnerBPass!2026");
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "u2",
          email: "b@tandem.app",
          display_name: "Ana",
          password_hash: partnerBHash,
          avatar_url: null,
          timezone: "America/Sao_Paulo",
          daily_water_goal_ml: 2000,
          daily_kcal_target: null,
          notification_prefs: {},
          onboarding_completed: true,
          created_at: new Date().toISOString(),
          couple_id: "c1",
        },
      ],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("INSERT INTO sessions")) return { rows: [{ id: "s-b" }] };
          return { rows: [] };
        }),
      })
    );

    const partnerBRes = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "x-forwarded-for": sharedIp,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "b@tandem.app",
          password: "PartnerBPass!2026",
        }),
      })
    );
    expect(partnerBRes.status).toBe(200);
    expect(mockCheckRateLimit).toHaveBeenCalledWith(`login:ip:${sharedIpHash}`, 60, 900);
    expect(mockCheckRateLimit).toHaveBeenCalledWith(partnerBKey, 5, 900);
  });
});
