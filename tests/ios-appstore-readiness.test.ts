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

import { hashPassword } from "../src/lib/security/password";
import {
  ACCESS_COOKIE_NAME,
  ACCESS_TOKEN_TTL_SECONDS,
  NATIVE_CLIENT_HEADER,
  REFRESH_COOKIE_NAME,
  extractBearerToken,
  getRequestSignals,
  hashSignal,
  isNativeClientRequest,
  isPublicRegistrationEnabled,
  sha256Hex,
  signAccessToken,
} from "../src/lib/security/session";
import { verifyCsrf } from "../src/lib/security/csrf";
import { AuthError, requireAuth } from "../src/lib/security/auth-guard";
import { POST as loginPost } from "../src/app/api/auth/login/route";
import { POST as registerPost } from "../src/app/api/auth/register/route";
import { POST as refreshPost } from "../src/app/api/auth/refresh/route";
import { POST as logoutPost } from "../src/app/api/auth/logout/route";
import { DELETE as meDelete } from "../src/app/api/auth/me/route";
import {
  DELETE as pairDelete,
  POST as pairPost,
} from "../src/app/api/couple/pair/route";
import {
  DELETE as pushDeviceDelete,
  POST as pushDevicePost,
} from "../src/app/api/push/device/route";

const TEST_SESSION_SECRET = "test-secret-32-chars-minimum-123456";
const TEST_INVITE_SECRET = "couple-invite-secret-2026";

describe("iOS App Store & Multi-Couple Public Readiness", () => {
  const originalSessionSecret = process.env.SESSION_SECRET;
  const originalInviteSecret = process.env.TANDEM_INVITE_SECRET;
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  const originalPublicReg = process.env.PUBLIC_REGISTRATION_ENABLED;
  const originalTrustProxy = process.env.TRUST_PROXY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.TANDEM_INVITE_SECRET = TEST_INVITE_SECRET;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    delete process.env.PUBLIC_REGISTRATION_ENABLED;
    delete process.env.TRUST_PROXY;

    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 20,
      resetInSeconds: 900,
    });
    mockDelCacheKeys.mockResolvedValue(undefined);
    mockQuery.mockResolvedValue({ rows: [] });
  });

  afterEach(() => {
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
    if (originalInviteSecret === undefined) delete process.env.TANDEM_INVITE_SECRET;
    else process.env.TANDEM_INVITE_SECRET = originalInviteSecret;
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    if (originalPublicReg === undefined) delete process.env.PUBLIC_REGISTRATION_ENABLED;
    else process.env.PUBLIC_REGISTRATION_ENABLED = originalPublicReg;
    if (originalTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = originalTrustProxy;
  });

  it("validates Bearer tokens cleanly (valid, expired TOKEN_EXPIRED, tampered INVALID_TOKEN) without cookie fallback", async () => {
    const validToken = signAccessToken(
      { userId: "u1", coupleId: "c1", sessionId: "s1" },
      TEST_SESSION_SECRET
    );
    const expiredToken = signAccessToken(
      { userId: "u1", coupleId: "c1", sessionId: "s1" },
      TEST_SESSION_SECRET,
      -60
    );

    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "s1",
          user_id: "u1",
          ip_hash: hashSignal("untrusted-client"),
          user_agent_hash: hashSignal("tandem-ios"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: "c1",
        },
      ],
    });

    const bearerReq = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: {
        authorization: `bearer  ${validToken} `,
        "user-agent": "Tandem-iOS/1.0 (iPhone; iOS 18.2)",
      },
    });
    expect(extractBearerToken(bearerReq)).toBe(validToken);
    const auth = await requireAuth(bearerReq);
    expect(auth).toEqual({
      userId: "u1",
      coupleId: "c1",
      sessionId: "s1",
      authMethod: "bearer",
    });
    expect(auth.refreshedCookies).toBeUndefined();

    // Expired Bearer must throw TOKEN_EXPIRED even if valid cookie is also present
    const expiredBearerWithCookie = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: {
        authorization: `Bearer ${expiredToken}`,
        cookie: `${ACCESS_COOKIE_NAME}=${validToken}`,
      },
    });
    await expect(requireAuth(expiredBearerWithCookie)).rejects.toMatchObject({
      name: "AuthError",
      status: 401,
      code: "TOKEN_EXPIRED",
    });

    // Tampered Bearer must throw INVALID_TOKEN even if valid cookie is also present
    const tamperedBearerWithCookie = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: {
        authorization: `Bearer ${validToken}tampered`,
        cookie: `${ACCESS_COOKIE_NAME}=${validToken}`,
      },
    });
    await expect(requireAuth(tamperedBearerWithCookie)).rejects.toBeInstanceOf(AuthError);
    await expect(requireAuth(tamperedBearerWithCookie)).rejects.toMatchObject({
      status: 401,
      code: "INVALID_TOKEN",
    });

    // Oversized Bearer (> 2048 chars) is rejected by extractBearerToken
    const oversizedReq = new NextRequest("http://localhost:3000/api/auth/me", {
      headers: {
        authorization: `Bearer ${"a".repeat(2049)}`,
      },
    });
    expect(extractBearerToken(oversizedReq)).toBeNull();
  });

  it("normalizes Tandem-iOS/* User-Agents to identical userAgentHash across app versions", () => {
    const v1Signals = getRequestSignals(
      new NextRequest("http://localhost:3000/api/auth/me", {
        headers: { "user-agent": "Tandem-iOS/1.0 (iPhone16,2; iOS 18.1)" },
      })
    );
    const v2Signals = getRequestSignals(
      new NextRequest("http://localhost:3000/api/auth/me", {
        headers: { "user-agent": "Tandem-iOS/2.1 (iPhone17,1; iOS 18.4)" },
      })
    );
    const otherSignals = getRequestSignals(
      new NextRequest("http://localhost:3000/api/auth/me", {
        headers: { "user-agent": "curl/8.6.0" },
      })
    );

    expect(v1Signals.userAgentHash).toBe(v2Signals.userAgentHash);
    expect(v1Signals.userAgentHash).toBe(hashSignal("tandem-ios"));
    expect(v1Signals.userAgentHash).not.toBe(otherSignals.userAgentHash);
  });

  it("allows cookie-free native Bearer / X-Tandem-Client requests in verifyCsrf while blocking cookie-bearing requests lacking Origin/Referer", () => {
    // 1. Cookie-free Bearer allowed
    expect(
      verifyCsrf(
        new NextRequest("http://localhost:3000/api/couple/pair", {
          method: "POST",
          headers: { authorization: "Bearer some.jwt.token" },
        })
      )
    ).toBe(true);

    // 2. Cookie-free X-Tandem-Client: ios allowed
    const iosLoginReq = new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { [NATIVE_CLIENT_HEADER]: "ios" },
    });
    expect(isNativeClientRequest(iosLoginReq)).toBe(true);
    expect(verifyCsrf(iosLoginReq)).toBe(true);

    // 3. Cookie-bearing request WITHOUT Origin/Referer MUST fail even with X-Tandem-Client: ios or Bearer
    expect(
      verifyCsrf(
        new NextRequest("http://localhost:3000/api/auth/me", {
          method: "DELETE",
          headers: {
            [NATIVE_CLIENT_HEADER]: "ios",
            authorization: "Bearer some.jwt.token",
            cookie: `${ACCESS_COOKIE_NAME}=cookie-jwt`,
          },
        })
      )
    ).toBe(false);

    expect(
      verifyCsrf(
        new NextRequest("http://localhost:3000/api/auth/refresh", {
          method: "POST",
          headers: {
            [NATIVE_CLIENT_HEADER]: "ios",
            cookie: `${REFRESH_COOKIE_NAME}=cookie-refresh`,
          },
        })
      )
    ).toBe(false);

    // 4. Cross-site Sec-Fetch-Site MUST still be blocked even with native headers
    expect(
      verifyCsrf(
        new NextRequest("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: {
            [NATIVE_CLIENT_HEADER]: "ios",
            "sec-fetch-site": "cross-site",
          },
        })
      )
    ).toBe(false);

    // 5. Foreign Origin MUST still be blocked even with native headers
    expect(
      verifyCsrf(
        new NextRequest("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: {
            [NATIVE_CLIENT_HEADER]: "ios",
            origin: "https://evil.com",
          },
        })
      )
    ).toBe(false);
  });

  it("POST /api/auth/login with X-Tandem-Client: ios returns JSON tokens and omits Set-Cookie", async () => {
    const storedHash = await hashPassword("StrongPassword!2026");
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "u1",
          email: "pedro@tandem.app",
          display_name: "Pedro",
          password_hash: storedHash,
          avatar_url: null,
          accent_color: "blue",
          avatar_ring_color: "gold",
          timezone: "America/Sao_Paulo",
          daily_water_goal_ml: 2500,
          daily_kcal_target: 2200,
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
          if (sql.includes("INSERT INTO sessions")) return { rows: [{ id: "s-ios-1" }] };
          return { rows: [] };
        }),
      })
    );

    const res = await loginPost(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          [NATIVE_CLIENT_HEADER]: "ios",
          "user-agent": "Tandem-iOS/1.0",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "pedro@tandem.app",
          password: "StrongPassword!2026",
        }),
      })
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    const body = await res.json();
    expect(body.coupleId).toBe("c1");
    expect(body.user.accentColor).toBe("blue");
    expect(body.user.avatarRingColor).toBe("gold");
    expect(body.tokens.accessToken).toBeTruthy();
    expect(body.tokens.refreshToken).toBeTruthy();
    expect(body.tokens.expiresIn).toBe(ACCESS_TOKEN_TTL_SECONDS);
  });

  it("POST /api/auth/refresh rotates refresh token cleanly for native iOS and web cookies, and POST /api/auth/logout revokes native sessions without Set-Cookie", async () => {
    const oldRefresh = "native-refresh-token-value-12345";
    const oldRefreshHash = sha256Hex(oldRefresh);

    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM sessions") && sql.includes("WHERE refresh_token_hash")) {
            return {
              rows: [
                {
                  id: "s-old",
                  user_id: "u1",
                  ip_hash: hashSignal("untrusted-client"),
                  user_agent_hash: hashSignal("tandem-ios"),
                  expires_at: new Date(Date.now() + 86_400_000).toISOString(),
                  revoked_at: null,
                },
              ],
            };
          }
          if (sql.includes("FROM couples")) return { rows: [{ id: "c1" }] };
          if (sql.includes("UPDATE sessions") && sql.includes("RETURNING id")) {
            return { rows: [{ id: "s-old" }] };
          }
          if (sql.includes("INSERT INTO sessions")) return { rows: [{ id: "s-new" }] };
          return { rows: [] };
        }),
      })
    );

    const refreshRes = await refreshPost(
      new NextRequest("http://localhost:3000/api/auth/refresh", {
        method: "POST",
        headers: {
          [NATIVE_CLIENT_HEADER]: "ios",
          "user-agent": "Tandem-iOS/2.1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ refreshToken: oldRefresh }),
      })
    );
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.headers.get("cache-control")).toBe("private, no-store");
    expect(refreshRes.headers.get("set-cookie")).toBeNull();
    const refreshBody = await refreshRes.json();
    expect(refreshBody.coupleId).toBe("c1");
    expect(refreshBody.tokens.accessToken).toBeTruthy();
    expect(refreshBody.tokens.refreshToken).toBeTruthy();
    expect(refreshBody.tokens.refreshToken).not.toBe(oldRefresh);
    expect(refreshBody.tokens.expiresIn).toBe(ACCESS_TOKEN_TTL_SECONDS);

    // Native logout revokes by Bearer & body refreshToken without Set-Cookie
    mockQuery.mockResolvedValueOnce({ rows: [{ id: "s-new", user_id: "u1" }] });
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const logoutRes = await logoutPost(
      new NextRequest("http://localhost:3000/api/auth/logout", {
        method: "POST",
        headers: {
          [NATIVE_CLIENT_HEADER]: "ios",
          authorization: `Bearer ${refreshBody.tokens.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ refreshToken: oldRefresh }),
      })
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie")).toBeNull();
    expect(mockQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE sessions"),
      ["s-new", oldRefreshHash]
    );
  });

  it("supports PUBLIC_REGISTRATION_ENABLED=true without inviteSecret/MAX_USERS while keeping false locked", async () => {
    expect(isPublicRegistrationEnabled()).toBe(true);

    // Locked mode when explicitly disabled: missing inviteSecret -> 400
    process.env.PUBLIC_REGISTRATION_ENABLED = "false";
    expect(isPublicRegistrationEnabled()).toBe(false);
    const lockedMissingSecret = await registerPost(
      new NextRequest("http://localhost:3000/api/auth/register", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "solo@tandem.app",
          displayName: "Solo",
          password: "StrongPassword!2026",
        }),
      })
    );
    expect(lockedMissingSecret.status).toBe(400);

    // Public mode: allows signup without inviteSecret and without MAX_USERS lock
    process.env.PUBLIC_REGISTRATION_ENABLED = "true";
    expect(isPublicRegistrationEnabled()).toBe(true);

    const txSql: string[] = [];
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          txSql.push(sql);
          if (sql.includes("SELECT id FROM users WHERE email")) return { rows: [] };
          if (sql.includes("INSERT INTO users")) {
            return {
              rows: [
                {
                  id: "u-pub-1",
                  email: "pub@tandem.app",
                  display_name: "PublicUser",
                  avatar_url: null,
                  accent_color: "mint",
                  avatar_ring_color: "violet",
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
          if (sql.includes("INSERT INTO sessions")) return { rows: [{ id: "sess-pub-1" }] };
          return { rows: [] };
        }),
      })
    );

    const pubRes = await registerPost(
      new NextRequest("http://localhost:3000/api/auth/register", {
        method: "POST",
        headers: {
          [NATIVE_CLIENT_HEADER]: "ios",
          "user-agent": "Tandem-iOS/1.0",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "pub@tandem.app",
          displayName: "PublicUser",
          password: "StrongPassword!2026",
        }),
      })
    );

    expect(pubRes.status).toBe(201);
    expect(pubRes.headers.get("set-cookie")).toBeNull();
    expect(txSql.some((s) => s.includes("SELECT id FROM users FOR UPDATE"))).toBe(false);
    const pubBody = await pubRes.json();
    expect(pubBody.user.id).toBe("u-pub-1");
    expect(pubBody.coupleId).toBeNull();
    expect(pubBody.tokens.accessToken).toBeTruthy();
    expect(pubBody.tokens.refreshToken).toBeTruthy();
  });

  it("DELETE /api/auth/me validates password (403 on wrong password) and promotes partner_b before deleting user", async () => {
    const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const partnerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const coupleId = "11111111-1111-4111-8111-111111111111";
    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const token = signAccessToken(
      { userId, coupleId, sessionId },
      TEST_SESSION_SECRET
    );
    const passwordHash = await hashPassword("RightPass!2026");

    // 1. Wrong password -> 403
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: sessionId,
          user_id: userId,
          ip_hash: hashSignal("untrusted-client"),
          user_agent_hash: hashSignal("tandem-ios"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: coupleId,
        },
      ],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM users") && sql.includes("FOR UPDATE")) {
            return {
              rows: [{ id: userId, password_hash: passwordHash, timezone: "America/Sao_Paulo" }],
            };
          }
          return { rows: [] };
        }),
      })
    );

    const wrongPwRes = await meDelete(
      new NextRequest("http://localhost:3000/api/auth/me", {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token}`,
          "user-agent": "Tandem-iOS/1.0",
          "content-type": "application/json",
        },
        body: JSON.stringify({ password: "WrongPassword" }),
      })
    );
    expect(wrongPwRes.status).toBe(403);

    // 2. Correct password -> promotes partner_b to partner_a_id, logs audit, deletes user
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: sessionId,
          user_id: userId,
          ip_hash: hashSignal("untrusted-client"),
          user_agent_hash: hashSignal("tandem-ios"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: coupleId,
        },
      ],
    });
    const txCalls: Array<{ sql: string; params?: unknown[] }> = [];
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          txCalls.push({ sql, params });
          if (sql.includes("FROM users") && sql.includes("FOR UPDATE")) {
            return {
              rows: [{ id: userId, password_hash: passwordHash, timezone: "America/Sao_Paulo" }],
            };
          }
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [{ id: coupleId, partner_a_id: userId, partner_b_id: partnerId }],
            };
          }
          if (sql.includes("SELECT timezone FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          return { rows: [] };
        }),
      })
    );

    const deleteRes = await meDelete(
      new NextRequest("http://localhost:3000/api/auth/me", {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token}`,
          "user-agent": "Tandem-iOS/1.0",
          "content-type": "application/json",
        },
        body: JSON.stringify({ password: "RightPass!2026" }),
      })
    );

    expect(deleteRes.status).toBe(200);
    expect(deleteRes.headers.get("set-cookie")).toBeNull();
    expect(await deleteRes.json()).toEqual({ deleted: true });

    const promoteIdx = txCalls.findIndex((c) => c.sql.includes("UPDATE couples"));
    const auditIdx = txCalls.findIndex(
      (c) => c.sql.includes("INSERT INTO audit_logs") && c.params?.[1] === "auth.account.deleted"
    );
    const deleteUserIdx = txCalls.findIndex((c) => c.sql.includes("DELETE FROM users"));
    expect(promoteIdx).toBeGreaterThan(-1);
    expect(auditIdx).toBeGreaterThan(promoteIdx);
    expect(deleteUserIdx).toBeGreaterThan(auditIdx);
    expect(txCalls[promoteIdx]?.params?.[0]).toBe(partnerId);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`feed:${coupleId}:p1`);
  });

  it("DELETE /api/couple/pair detaches cleanly and POST /api/couple/pair works in public multi-couple mode for iOS", async () => {
    process.env.PUBLIC_REGISTRATION_ENABLED = "true";
    const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const coupleId = "11111111-1111-4111-8111-111111111111";
    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const token = signAccessToken({ userId, coupleId: null, sessionId }, TEST_SESSION_SECRET);

    // 1. POST create in public mode skips single-couple lock & returns accessToken
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: sessionId,
          user_id: userId,
          ip_hash: hashSignal("untrusted-client"),
          user_agent_hash: hashSignal("tandem-ios"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: null,
        },
      ],
    });
    const createSql: string[] = [];
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          createSql.push(sql);
          if (sql.includes("WHERE partner_a_id = $1 OR partner_b_id = $1")) {
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO couples")) {
            return { rows: [{ id: coupleId }] };
          }
          return { rows: [] };
        }),
      })
    );

    const createRes = await pairPost(
      new NextRequest("http://localhost:3000/api/couple/pair", {
        method: "POST",
        headers: {
          [NATIVE_CLIENT_HEADER]: "ios",
          authorization: `Bearer ${token}`,
          "user-agent": "Tandem-iOS/1.0",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action: "create" }),
      })
    );
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get("set-cookie")).toBeNull();
    expect(createSql.some((s) => s.includes("SELECT id FROM couples FOR UPDATE"))).toBe(false);
    const createBody = await createRes.json();
    expect(createBody.coupleId).toBe(coupleId);
    expect(createBody.accessToken).toBeTruthy();

    // 2. DELETE /api/couple/pair detaches cleanly
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: sessionId,
          user_id: userId,
          ip_hash: hashSignal("untrusted-client"),
          user_agent_hash: hashSignal("tandem-ios"),
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          revoked_at: null,
          couple_id: coupleId,
        },
      ],
    });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM couples") && sql.includes("FOR UPDATE")) {
            return {
              rows: [{ id: coupleId, partner_a_id: userId, partner_b_id: null }],
            };
          }
          if (sql.includes("SELECT timezone FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          return { rows: [] };
        }),
      })
    );

    const unpairRes = await pairDelete(
      new NextRequest("http://localhost:3000/api/couple/pair", {
        method: "DELETE",
        headers: {
          [NATIVE_CLIENT_HEADER]: "ios",
          authorization: `Bearer ${createBody.accessToken}`,
          "user-agent": "Tandem-iOS/1.0",
        },
      })
    );
    expect(unpairRes.status).toBe(200);
    expect(unpairRes.headers.get("set-cookie")).toBeNull();
    const unpairBody = await unpairRes.json();
    expect(unpairBody.unpaired).toBe(true);
    expect(unpairBody.coupleId).toBeNull();
    expect(unpairBody.accessToken).toBeTruthy();
  });

  it("POST and DELETE /api/push/device validate APNs hex tokens, lowercase them, and persist/delete cleanly", async () => {
    const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const sessionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const token = signAccessToken({ userId, coupleId: null, sessionId }, TEST_SESSION_SECRET);
    const apnsHexUpper = "A1B2C3D4".repeat(8);
    const apnsHexLower = apnsHexUpper.toLowerCase();

    const mockActiveSession = () => {
      mockQuery.mockResolvedValueOnce({
        rows: [
          {
            id: sessionId,
            user_id: userId,
            ip_hash: hashSignal("untrusted-client"),
            user_agent_hash: hashSignal("tandem-ios"),
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            revoked_at: null,
            couple_id: null,
          },
        ],
      });
    };

    // 1. Invalid iOS APNs token -> 400
    mockActiveSession();
    const invalidRes = await pushDevicePost(
      new NextRequest("http://localhost:3000/api/push/device", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "user-agent": "Tandem-iOS/1.0",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          platform: "ios",
          token: "not-a-valid-hex-token",
          bundleId: "app.tandem.ios",
        }),
      })
    );
    expect(invalidRes.status).toBe(400);

    // 2. Valid uppercase APNs hex token -> lowercased and upserted (201)
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "dev-1",
          platform: "ios",
          environment: "sandbox",
        },
      ],
    });
    const okPostRes = await pushDevicePost(
      new NextRequest("http://localhost:3000/api/push/device", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "user-agent": "Tandem-iOS/1.0",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          platform: "ios",
          token: apnsHexUpper,
          bundleId: "app.tandem.ios",
          environment: "sandbox",
        }),
      })
    );
    expect(okPostRes.status).toBe(201);
    expect(await okPostRes.json()).toEqual({
      registered: true,
      device: {
        id: "dev-1",
        platform: "ios",
        environment: "sandbox",
      },
    });
    expect(mockQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("INSERT INTO device_push_tokens"),
      [userId, "ios", apnsHexLower, "app.tandem.ios", "sandbox"]
    );

    // 3. DELETE via query param deletes lowercased token cleanly
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({ rows: [{ id: "dev-1" }] });
    const delRes = await pushDeviceDelete(
      new NextRequest(
        `http://localhost:3000/api/push/device?token=${apnsHexUpper}`,
        {
          method: "DELETE",
          headers: {
            authorization: `Bearer ${token}`,
            "user-agent": "Tandem-iOS/1.0",
          },
        }
      )
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({
      unregistered: true,
      deleted: true,
    });
    expect(mockQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("DELETE FROM device_push_tokens"),
      [userId, apnsHexLower]
    );
  });
});
