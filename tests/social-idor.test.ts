import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockQuery = vi.fn();
const mockWithTransaction = vi.fn();
const mockCheckRateLimit = vi.fn();
const mockGetCachedJson = vi.fn();
const mockSetCachedJson = vi.fn();
const mockDelCacheKeys = vi.fn();
const mockGetRedis = vi.fn();
const mockWebPushSendNotification = vi.fn();
const mockWebPushSetVapidDetails = vi.fn();
const mockQueueAdd = vi.fn();
const mockQueueClose = vi.fn();
const mockUpsertJobScheduler = vi.fn();

vi.mock("@/lib/db/pool", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
  getPool: () => ({ query: (...args: unknown[]) => mockQuery(...args) }),
  closePool: vi.fn(),
}));

vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => mockGetRedis(),
  checkRateLimit: (...args: unknown[]) => mockCheckRateLimit(...args),
  getCachedJson: (...args: unknown[]) => mockGetCachedJson(...args),
  setCachedJson: (...args: unknown[]) => mockSetCachedJson(...args),
  delCacheKeys: (...args: unknown[]) => mockDelCacheKeys(...args),
  closeRedis: vi.fn(),
}));

vi.mock("web-push", () => ({
  default: {
    setVapidDetails: (...args: unknown[]) => mockWebPushSetVapidDetails(...args),
    sendNotification: (...args: unknown[]) => mockWebPushSendNotification(...args),
  },
  setVapidDetails: (...args: unknown[]) => mockWebPushSetVapidDetails(...args),
  sendNotification: (...args: unknown[]) => mockWebPushSendNotification(...args),
}));

vi.mock("bullmq", () => ({
  Queue: vi.fn().mockImplementation(() => ({
    on: vi.fn(),
    add: (...args: unknown[]) => mockQueueAdd(...args),
    close: (...args: unknown[]) => mockQueueClose(...args),
    upsertJobScheduler: (...args: unknown[]) => mockUpsertJobScheduler(...args),
  })),
  Worker: vi.fn().mockImplementation(() => ({
    on: vi.fn(),
    close: vi.fn(),
  })),
}));

import {
  encodeFeedCursor,
  decodeFeedCursor,
  assertSameCouple,
  sanitizeMediaUrl,
} from "../src/lib/social/feed-helpers";
import {
  isAllowedPushEndpoint,
  buildPushPayload,
  enqueuePushNotification,
  sendWebPushToUser,
  resetPushQueueForTests,
} from "../src/lib/push/queue";
import {
  processPushJob,
  runHourlyNotificationCheck,
  startWorker,
} from "../src/worker/index";
import { GET as feedGet } from "../src/app/api/social/feed/route";
import { POST as postsPost } from "../src/app/api/social/posts/route";
import {
  GET as postGet,
  DELETE as postDelete,
} from "../src/app/api/social/posts/[id]/route";
import { POST as commentsPost } from "../src/app/api/social/comments/route";
import { POST as reactionsPost } from "../src/app/api/social/reactions/route";
import {
  GET as nudgesGet,
  POST as nudgesPost,
} from "../src/app/api/social/nudges/route";
import { GET as leaderboardGet } from "../src/app/api/social/leaderboard/route";
import { POST as workoutRoutinePost } from "../src/app/api/workouts/routine/route";
import { DELETE as workoutSessionDelete } from "../src/app/api/workouts/sessions/[id]/route";
import {
  GET as pushSubscribeGet,
  POST as pushSubscribePost,
  DELETE as pushSubscribeDelete,
} from "../src/app/api/push/subscribe/route";
import {
  GET as cronNotificationsGet,
  POST as cronNotificationsPost,
} from "../src/app/api/internal/cron/notifications/route";
import {
  ACCESS_COOKIE_NAME,
  hashSignal,
  signAccessToken,
} from "../src/lib/security/session";

const TEST_SESSION_SECRET = "test-secret-32-chars-minimum-123456";
const USER_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const COUPLE_A_ID = "11111111-1111-4111-8111-111111111111";
const COUPLE_B_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_A_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const POST_1_ID = "550e8400-e29b-41d4-a716-446655440000";
const POST_2_ID = "660e8400-e29b-41d4-a716-446655440001";
const FILE_UUID = "770e8400-e29b-41d4-a716-446655440002";

function makeAuthCookie(
  userId = USER_A_ID,
  coupleId: string | null = COUPLE_A_ID,
  sessionId = SESSION_A_ID
) {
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
        couple_id:
          options.coupleId !== undefined ? options.coupleId : COUPLE_A_ID,
      },
    ],
  });
}

describe("Social Feed Security, IDOR, Push & Worker", () => {
  const originalSessionSecret = process.env.SESSION_SECRET;
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  const originalRedisUrl = process.env.REDIS_URL;
  const originalVapidPublic = process.env.VAPID_PUBLIC_KEY;
  const originalVapidPrivate = process.env.VAPID_PRIVATE_KEY;
  const originalVapidSubject = process.env.VAPID_SUBJECT;

  beforeEach(() => {
    vi.clearAllMocks();
    resetPushQueueForTests();

    process.env.SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    delete process.env.REDIS_URL;
    process.env.VAPID_PUBLIC_KEY = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8";
    process.env.VAPID_PRIVATE_KEY = "test-vapid-private-key-value";
    process.env.VAPID_SUBJECT = "mailto:admin@tandem.local";

    mockGetRedis.mockReturnValue(null);
    mockCheckRateLimit.mockResolvedValue({
      allowed: true,
      remaining: 50,
      resetInSeconds: 900,
    });
    mockGetCachedJson.mockResolvedValue(null);
    mockSetCachedJson.mockResolvedValue(undefined);
    mockDelCacheKeys.mockResolvedValue(undefined);
    mockQueueAdd.mockResolvedValue({ id: "job-1" });
    mockQueueClose.mockResolvedValue(undefined);
    mockUpsertJobScheduler.mockResolvedValue({ id: "sched-1" });
    mockWebPushSendNotification.mockResolvedValue({ statusCode: 201 });
    mockQuery.mockResolvedValue({ rows: [] });
  });

  afterEach(() => {
    resetPushQueueForTests();
    if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = originalSessionSecret;
    if (originalAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
    if (originalVapidPublic === undefined) delete process.env.VAPID_PUBLIC_KEY;
    else process.env.VAPID_PUBLIC_KEY = originalVapidPublic;
    if (originalVapidPrivate === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = originalVapidPrivate;
    if (originalVapidSubject === undefined) delete process.env.VAPID_SUBJECT;
    else process.env.VAPID_SUBJECT = originalVapidSubject;
  });

  it("round-trips valid cursor (including microsecond precision) and rejects tampered or malformed cursors", () => {
    const cursor = encodeFeedCursor("2026-11-21T15:00:00.000Z", POST_1_ID);
    const decoded = decodeFeedCursor(cursor);
    expect(decoded).toEqual({
      createdAt: "2026-11-21T15:00:00.000Z",
      id: POST_1_ID,
    });

    const microIso = "2026-11-21T15:00:00.123456Z";
    const microCursor = encodeFeedCursor(microIso, POST_1_ID);
    expect(decodeFeedCursor(microCursor)).toEqual({
      createdAt: microIso,
      id: POST_1_ID,
    });

    expect(decodeFeedCursor("not-base64-bad")).toBeNull();
    expect(decodeFeedCursor("")).toBeNull();
    expect(
      decodeFeedCursor(
        Buffer.from(
          JSON.stringify({ createdAt: "not-a-date", id: POST_1_ID }),
          "utf8"
        ).toString("base64url")
      )
    ).toBeNull();
    expect(
      decodeFeedCursor(
        Buffer.from(
          JSON.stringify({ createdAt: "2026-11-21T15:00:00.000Z", id: "bad-uuid" }),
          "utf8"
        ).toString("base64url")
      )
    ).toBeNull();
    expect(
      decodeFeedCursor(
        Buffer.from(
          JSON.stringify({
            createdAt: "2026-11-21T15:00:00.000Z",
            id: POST_1_ID,
            extra: "inject",
          }),
          "utf8"
        ).toString("base64url")
      )
    ).toBeNull();
  });

  it("blocks cross-couple access via assertSameCouple", () => {
    expect(() => assertSameCouple("couple-1", "couple-1")).not.toThrow();
    expect(() => assertSameCouple("couple-1", "couple-2")).toThrow(
      "FORBIDDEN_COUPLE_SCOPE"
    );
    expect(() => assertSameCouple(COUPLE_A_ID, COUPLE_B_ID)).toThrow(
      "FORBIDDEN_COUPLE_SCOPE"
    );
    expect(() => assertSameCouple("", COUPLE_A_ID)).toThrow(
      "FORBIDDEN_COUPLE_SCOPE"
    );
  });

  it("sanitizes mediaUrl to allow only local /api/uploads/<uuid>_<uuid>.webp and avatar_<uuid>_<uuid>.webp paths", () => {
    const valid = `/api/uploads/${COUPLE_A_ID}_${FILE_UUID}.webp`;
    expect(sanitizeMediaUrl(valid)).toBe(valid);
    expect(sanitizeMediaUrl(valid.toUpperCase())).toBe(valid);

    const validAvatar = `/api/uploads/avatar_${USER_A_ID}_${FILE_UUID}.webp`;
    expect(sanitizeMediaUrl(validAvatar)).toBe(validAvatar);
    expect(sanitizeMediaUrl(validAvatar.toUpperCase())).toBe(validAvatar);

    expect(sanitizeMediaUrl(null)).toBeNull();
    expect(sanitizeMediaUrl(undefined)).toBeNull();
    expect(sanitizeMediaUrl("")).toBeNull();
    expect(sanitizeMediaUrl("https://evil.com/tracker.png")).toBeNull();
    expect(sanitizeMediaUrl("http://127.0.0.1/image.webp")).toBeNull();
    expect(sanitizeMediaUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeMediaUrl("data:image/webp;base64,AAAA")).toBeNull();
    expect(sanitizeMediaUrl("//evil.com/api/uploads/foo.webp")).toBeNull();
    expect(sanitizeMediaUrl("/api/uploads/../../etc/passwd.webp")).toBeNull();
    expect(sanitizeMediaUrl(`/api/uploads/${COUPLE_A_ID}_${FILE_UUID}.png`)).toBeNull();
  });

  it("rejects SSRF push endpoints and accepts only trusted HTTPS Web Push hosts", () => {
    expect(
      isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/e1234567890")
    ).toBe(true);
    expect(
      isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")
    ).toBe(true);
    expect(isAllowedPushEndpoint("https://web.push.apple.com/QAbc123")).toBe(true);
    expect(
      isAllowedPushEndpoint("https://wns2-bl2p.notify.windows.com/w/?token=xyz")
    ).toBe(true);
    expect(
      isAllowedPushEndpoint("https://us-east-1.push.apple.com/3/device/xyz")
    ).toBe(true);

    // SSRF & protocol / subdomain bypass attempts
    expect(isAllowedPushEndpoint("http://127.0.0.1:8080/hook")).toBe(false);
    expect(isAllowedPushEndpoint("https://127.0.0.1/hook")).toBe(false);
    expect(isAllowedPushEndpoint("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isAllowedPushEndpoint("https://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isAllowedPushEndpoint("https://localhost/push")).toBe(false);
    expect(isAllowedPushEndpoint("https://10.0.0.5/push")).toBe(false);
    expect(isAllowedPushEndpoint("https://192.168.1.1/push")).toBe(false);
    expect(isAllowedPushEndpoint("https://[::1]/push")).toBe(false);
    expect(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com.evil.com/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://evil-notify.windows.com/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://user:pass@fcm.googleapis.com/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com:8443/abc")).toBe(false);
  });

  it("loads feed with cursor pagination, escaped search, and single-query batch reactions (zero N+1)", async () => {
    // 1. Unauthenticated -> 401
    const unauth = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed")
    );
    expect(unauth.status).toBe(401);

    // 2. Unpaired -> 403
    mockActiveSession({ coupleId: null });
    const unpaired = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed", {
        headers: { cookie: makeAuthCookie(USER_A_ID, null) },
      })
    );
    expect(unpaired.status).toBe(403);

    // 3. Tampered cursor -> 400
    mockActiveSession();
    const badCursor = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed?cursor=bad-cursor", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(badCursor.status).toBe(400);

    // 4. Limit > 30 -> 400
    mockActiveSession();
    const badLimit = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed?limit=50", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(badLimit.status).toBe(400);

    // 5. Valid feed fetch with 2 posts -> 1 auth + 1 posts + 1 batch reactions + 1 batch comments = 4 SQL queries total
    vi.clearAllMocks();
    mockGetCachedJson.mockResolvedValueOnce(null);
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: POST_1_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_A_ID,
            post_type: "meal",
            ref_id: null,
            caption: "Almoço 100% <script>alert(1)</script>",
            media_url: `/api/uploads/${COUPLE_A_ID}_${FILE_UUID}.webp`,
            metadata_json: {},
            created_at: "2026-11-21T15:00:00.000Z",
            author_display_name: "Pedro",
            author_avatar_url: "https://evil.com/tracker.png",
          },
          {
            id: POST_2_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_B_ID,
            post_type: "chat",
            ref_id: null,
            caption: "Bora treinar!",
            media_url: "https://external.invalid/evil.jpg",
            metadata_json: {},
            created_at: "2026-11-21T14:00:00.000Z",
            author_display_name: "Ana",
            author_avatar_url: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          { post_id: POST_1_ID, user_id: USER_A_ID, reaction: "flame" },
          { post_id: POST_1_ID, user_id: USER_B_ID, reaction: "flame" },
          { post_id: POST_2_ID, user_id: USER_B_ID, reaction: "heart" },
        ],
      });

    const okFeed = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed?limit=20", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(okFeed.status).toBe(200);
    expect(okFeed.headers.get("cache-control")).toBe("private, no-store");
    expect(mockQuery).toHaveBeenCalledTimes(4);

    const reactionsSqlCall = mockQuery.mock.calls[2]?.[0] as string;
    expect(reactionsSqlCall).toContain("post_id = ANY($1::uuid[])");

    const feedBody = await okFeed.json();
    expect(feedBody.items).toHaveLength(2);
    expect(feedBody.hasMore).toBe(false);
    expect(feedBody.nextCursor).toBeNull();
    // Plain text caption preserved, external URLs stripped
    expect(feedBody.items[0].caption).toBe("Almoço 100% <script>alert(1)</script>");
    expect(feedBody.items[0].mediaUrl).toBe(`/api/uploads/${COUPLE_A_ID}_${FILE_UUID}.webp`);
    expect(feedBody.items[0].authorAvatarUrl).toBeNull();
    expect(feedBody.items[1].mediaUrl).toBeNull();
    expect(feedBody.items[0].reactions).toEqual([
      { reaction: "flame", count: 2, reactedByMe: true },
    ]);
    expect(feedBody.items[1].reactions).toEqual([
      { reaction: "heart", count: 1, reactedByMe: false },
    ]);
    expect(mockSetCachedJson).toHaveBeenCalledWith(
      `feed:${COUPLE_A_ID}:p1`,
      expect.any(Object),
      expect.any(Number)
    );

    // 6. Search q escapes % and _ wildcards and skips page-1 cache
    vi.clearAllMocks();
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const searchRes = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed?q=100%25_real", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(searchRes.status).toBe(200);
    expect(mockGetCachedJson).not.toHaveBeenCalled();
    const searchParams = mockQuery.mock.calls[1]?.[1] as unknown[];
    expect(searchParams[3]).toBe("%100\\%\\_real%");

    // 7. Page-1 warm Redis cache hit returns viewer-specific reactedByMe without querying posts
    vi.clearAllMocks();
    mockGetCachedJson.mockResolvedValueOnce({
      items: [
        {
          id: POST_1_ID,
          coupleId: COUPLE_A_ID,
          authorId: USER_A_ID,
          authorName: "Pedro",
          authorAvatarUrl: null,
          postType: "chat",
          refId: null,
          caption: "Cached item",
          mediaUrl: null,
          metadata: {},
          createdAt: "2026-11-21T15:00:00.000Z",
          reactionUsers: [{ reaction: "flame", userIds: [USER_A_ID] }],
        },
      ],
      nextCursor: null,
      hasMore: false,
      limit: 20,
    });
    mockActiveSession({ userId: USER_B_ID, coupleId: COUPLE_A_ID });
    const cachedPartnerBRes = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed", {
        headers: { cookie: makeAuthCookie(USER_B_ID, COUPLE_A_ID) },
      })
    );
    expect(cachedPartnerBRes.status).toBe(200);
    expect(mockQuery).toHaveBeenCalledTimes(1); // auth check only
    const cachedPartnerBBody = await cachedPartnerBRes.json();
    expect(cachedPartnerBBody.items[0].reactions).toEqual([
      { reaction: "flame", count: 1, reactedByMe: false },
    ]);

    // 8. Cursor pagination computes nextCursor when limit+1 rows are returned
    vi.clearAllMocks();
    mockGetCachedJson.mockResolvedValueOnce(null);
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: POST_1_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_A_ID,
            post_type: "chat",
            ref_id: null,
            caption: "Post 1",
            media_url: null,
            metadata_json: {},
            created_at: "2026-11-21T15:00:00.000Z",
            author_display_name: "Pedro",
            author_avatar_url: null,
          },
          {
            id: POST_2_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_B_ID,
            post_type: "chat",
            ref_id: null,
            caption: "Post 2",
            media_url: null,
            metadata_json: {},
            created_at: "2026-11-21T14:00:00.000Z",
            author_display_name: "Ana",
            author_avatar_url: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });
    const page1Res = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed?limit=1", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(page1Res.status).toBe(200);
    const page1Body = await page1Res.json();
    expect(page1Body.items).toHaveLength(1);
    expect(page1Body.hasMore).toBe(true);
    expect(decodeFeedCursor(page1Body.nextCursor)).toEqual({
      createdAt: "2026-11-21T15:00:00.000Z",
      id: POST_1_ID,
    });

    // 9. Microsecond-precision created_at_iso from Postgres survives nextCursor round-trip
    vi.clearAllMocks();
    mockGetCachedJson.mockResolvedValueOnce(null);
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: POST_1_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_A_ID,
            post_type: "chat",
            ref_id: null,
            caption: "Microsecond 1",
            media_url: null,
            metadata_json: {},
            created_at_iso: "2026-11-21T15:00:00.123456Z",
            author_display_name: "Pedro",
            author_avatar_url: null,
          },
          {
            id: POST_2_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_B_ID,
            post_type: "chat",
            ref_id: null,
            caption: "Microsecond 2",
            media_url: null,
            metadata_json: {},
            created_at_iso: "2026-11-21T15:00:00.123100Z",
            author_display_name: "Ana",
            author_avatar_url: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });
    const microFeedRes = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed?limit=1", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(microFeedRes.status).toBe(200);
    const microFeedBody = await microFeedRes.json();
    expect(microFeedBody.items[0].createdAt).toBe("2026-11-21T15:00:00.123456Z");
    expect(decodeFeedCursor(microFeedBody.nextCursor)).toEqual({
      createdAt: "2026-11-21T15:00:00.123456Z",
      id: POST_1_ID,
    });
  });

  it("validates POST /api/social/posts mediaUrl ownership, invalidates feed cache, and enqueues push best-effort", async () => {
    // 1. CSRF mismatch -> 403
    const csrfRes = await postsPost(
      new NextRequest("http://localhost:3000/api/social/posts", {
        method: "POST",
        headers: { origin: "https://evil.com", cookie: makeAuthCookie() },
        body: JSON.stringify({ postType: "chat", caption: "Oi" }),
      })
    );
    expect(csrfRes.status).toBe(403);

    // 2. External mediaUrl -> 400
    mockActiveSession();
    const extRes = await postsPost(
      new NextRequest("http://localhost:3000/api/social/posts", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          postType: "chat",
          caption: "Veja",
          mediaUrl: "https://evil.com/pixel.png",
        }),
      })
    );
    expect(extRes.status).toBe(400);

    // 3. Cross-couple mediaUrl IDOR -> 403
    mockActiveSession();
    const idorMediaRes = await postsPost(
      new NextRequest("http://localhost:3000/api/social/posts", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          postType: "meal",
          caption: "Almoço",
          mediaUrl: `/api/uploads/${COUPLE_B_ID}_${FILE_UUID}.webp`,
        }),
      })
    );
    expect(idorMediaRes.status).toBe(403);

    // 4. Valid post succeeds even if BullMQ queue throws (best-effort push)
    process.env.REDIS_URL = "redis://localhost:6379";
    mockQueueAdd.mockRejectedValueOnce(new Error("Redis hiccup"));
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            display_name: "Pedro",
            avatar_url: null,
            partner_id: USER_B_ID,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: POST_1_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_A_ID,
            post_type: "chat",
            ref_id: null,
            caption: "Treino pago hoje!",
            media_url: `/api/uploads/${COUPLE_A_ID}_${FILE_UUID}.webp`,
            metadata_json: {},
            created_at: "2026-11-21T16:00:00.000Z",
          },
        ],
      });

    const okRes = await postsPost(
      new NextRequest("http://localhost:3000/api/social/posts", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          postType: "chat",
          caption: "Treino pago hoje!",
          mediaUrl: `/api/uploads/${COUPLE_A_ID}_${FILE_UUID}.webp`,
        }),
      })
    );
    expect(okRes.status).toBe(201);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    const okBody = await okRes.json();
    expect(okBody.post.id).toBe(POST_1_ID);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`feed:${COUPLE_A_ID}:p1`);
  });

  it("blocks cross-couple reaction IDOR with 403 and atomically toggles same-couple reactions", async () => {
    // 1. Cross-couple post IDOR -> 403
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM feed_posts")) {
            return { rows: [{ id: POST_1_ID, couple_id: COUPLE_B_ID }] };
          }
          return { rows: [] };
        }),
      })
    );

    const idorReactRes = await reactionsPost(
      new NextRequest("http://localhost:3000/api/social/reactions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ postId: POST_1_ID, reaction: "flame" }),
      })
    );
    expect(idorReactRes.status).toBe(403);

    // 2. Toggle ON then Toggle OFF
    let exists = false;
    mockWithTransaction.mockImplementation(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM feed_posts")) {
            return { rows: [{ id: POST_1_ID, couple_id: COUPLE_A_ID }] };
          }
          if (sql.includes("DELETE FROM post_reactions")) {
            if (exists) {
              exists = false;
              return { rows: [{ id: "react-1" }] };
            }
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO post_reactions")) {
            exists = true;
            return { rows: [{ id: "react-1" }] };
          }
          if (sql.includes("FROM post_reactions")) {
            return {
              rows: exists
                ? [{ reaction: "flame", user_id: USER_A_ID }]
                : [],
            };
          }
          return { rows: [] };
        }),
      })
    );

    mockActiveSession();
    const toggleOnRes = await reactionsPost(
      new NextRequest("http://localhost:3000/api/social/reactions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ postId: POST_1_ID, reaction: "flame" }),
      })
    );
    expect(toggleOnRes.status).toBe(200);
    expect(await toggleOnRes.json()).toMatchObject({
      postId: POST_1_ID,
      reaction: "flame",
      active: true,
    });
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`feed:${COUPLE_A_ID}:p1`);

    mockActiveSession();
    const toggleOffRes = await reactionsPost(
      new NextRequest("http://localhost:3000/api/social/reactions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ postId: POST_1_ID, reaction: "flame" }),
      })
    );
    expect(toggleOffRes.status).toBe(200);
    expect(await toggleOffRes.json()).toMatchObject({
      postId: POST_1_ID,
      reaction: "flame",
      active: false,
    });
  });

  it("enforces server-resolved partner, strict schema, and rate limit on POST /api/social/nudges", async () => {
    // 1. Client attempting to specify receiverId -> 400
    mockActiveSession();
    const spoofReceiverRes = await nudgesPost(
      new NextRequest("http://localhost:3000/api/social/nudges", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          receiverId: USER_B_ID,
          message: "Oi!",
        }),
      })
    );
    expect(spoofReceiverRes.status).toBe(400);

    // 2. Rate limited -> 429 + Retry-After
    mockActiveSession();
    mockCheckRateLimit.mockResolvedValueOnce({
      allowed: false,
      remaining: 0,
      resetInSeconds: 1800,
    });
    const rlRes = await nudgesPost(
      new NextRequest("http://localhost:3000/api/social/nudges", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ message: "Bora!" }),
      })
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get("retry-after")).toBe("1800");

    // 3. Valid nudge -> resolves partner_b_id from couples, persists, enqueues push
    process.env.REDIS_URL = "redis://localhost:6379";
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            couple_id: COUPLE_A_ID,
            partner_a_id: USER_A_ID,
            partner_b_id: USER_B_ID,
            sender_name: "Pedro",
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "880e8400-e29b-41d4-a716-446655440003",
            couple_id: COUPLE_A_ID,
            sender_id: USER_A_ID,
            receiver_id: USER_B_ID,
            message: "Não esquece do treino de perna!",
            created_at: "2026-11-21T18:00:00.000Z",
          },
        ],
      });

    const okNudge = await nudgesPost(
      new NextRequest("http://localhost:3000/api/social/nudges", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ message: "Não esquece do treino de perna!" }),
      })
    );
    expect(okNudge.status).toBe(201);
    const nudgeBody = await okNudge.json();
    expect(nudgeBody.nudge.receiverId).toBe(USER_B_ID);
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "nudge",
      expect.objectContaining({
        type: "nudge",
        userId: USER_B_ID,
        senderId: USER_A_ID,
      }),
      expect.any(Object)
    );
  });

  it("blocks SSRF push subscription URLs and allows valid unpaired push subscriptions", async () => {
    const validKeys = {
      p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM",
      auth: "tBHItJI5svbpez7KI4CCXg",
    };

    // 1. SSRF endpoint http://127.0.0.1 -> 400
    mockActiveSession({ coupleId: null });
    const ssrfLocalRes = await pushSubscribePost(
      new NextRequest("http://localhost:3000/api/push/subscribe", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(USER_A_ID, null),
        },
        body: JSON.stringify({
          endpoint: "http://127.0.0.1:9000/internal-hook",
          keys: validKeys,
        }),
      })
    );
    expect(ssrfLocalRes.status).toBe(400);

    // 2. SSRF endpoint 169.254.169.254 -> 400
    mockActiveSession({ coupleId: null });
    const ssrfMetaRes = await pushSubscribePost(
      new NextRequest("http://localhost:3000/api/push/subscribe", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(USER_A_ID, null),
        },
        body: JSON.stringify({
          endpoint: "https://169.254.169.254/latest/meta-data/",
          keys: validKeys,
        }),
      })
    );
    expect(ssrfMetaRes.status).toBe(400);

    // 3. Valid FCM subscription for unpaired user -> 201
    mockActiveSession({ coupleId: null });
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "990e8400-e29b-41d4-a716-446655440004",
          endpoint: "https://fcm.googleapis.com/fcm/send/token-abc",
          created_at: "2026-11-21T18:10:00.000Z",
        },
      ],
    });
    const okSubRes = await pushSubscribePost(
      new NextRequest("http://localhost:3000/api/push/subscribe", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(USER_A_ID, null),
        },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/token-abc",
          keys: validKeys,
        }),
      })
    );
    expect(okSubRes.status).toBe(201);
    expect(okSubRes.headers.get("cache-control")).toBe("private, no-store");

    // 4. DELETE scopes strictly by user_id and endpoint
    mockActiveSession({ coupleId: null });
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: "990e8400-e29b-41d4-a716-446655440004" }],
    });
    const delRes = await pushSubscribeDelete(
      new NextRequest("http://localhost:3000/api/push/subscribe", {
        method: "DELETE",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(USER_A_ID, null),
        },
        body: JSON.stringify({
          endpoint: "https://fcm.googleapis.com/fcm/send/token-abc",
        }),
      })
    );
    expect(delRes.status).toBe(200);
    const delSqlCall = mockQuery.mock.calls[mockQuery.mock.calls.length - 1];
    expect(delSqlCall?.[0]).toContain("WHERE user_id = $1 AND endpoint = $2");
    expect(delSqlCall?.[1]).toEqual([
      USER_A_ID,
      "https://fcm.googleapis.com/fcm/send/token-abc",
    ]);

    // 5. GET /api/push/subscribe returns VAPID public key & subscription count
    mockActiveSession({ coupleId: null });
    mockQuery.mockResolvedValueOnce({ rows: [{ count: 2 }] });
    const statusRes = await pushSubscribeGet(
      new NextRequest("http://localhost:3000/api/push/subscribe", {
        headers: { cookie: makeAuthCookie(USER_A_ID, null) },
      })
    );
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toMatchObject({
      configured: true,
      subscriptionCount: 2,
    });

    // 6. GET /api/social/nudges scopes by coupleId
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "880e8400-e29b-41d4-a716-446655440003",
          couple_id: COUPLE_A_ID,
          sender_id: USER_A_ID,
          receiver_id: USER_B_ID,
          message: "Bora!",
          created_at: "2026-11-21T18:00:00.000Z",
        },
      ],
    });
    const nudgesListRes = await nudgesGet(
      new NextRequest("http://localhost:3000/api/social/nudges", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(nudgesListRes.status).toBe(200);
    expect((await nudgesListRes.json()).nudges).toHaveLength(1);
  });

  it("delivers Web Push matching sw.js payload, prunes 404/410 subscriptions, and runs worker schedules", async () => {
    // 1. sendWebPushToUser delivers valid payload & prunes 410 Gone subscription
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: "sub-ok",
            endpoint: "https://fcm.googleapis.com/fcm/send/ok",
            p256dh: "p256-ok",
            auth: "auth-ok",
          },
          {
            id: "sub-gone",
            endpoint: "https://fcm.googleapis.com/fcm/send/gone",
            p256dh: "p256-gone",
            auth: "auth-gone",
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    mockWebPushSendNotification
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce(Object.assign(new Error("Gone"), { statusCode: 410 }));

    const result = await sendWebPushToUser(USER_A_ID, {
      title: "Apollo",
      body: "Hora da refeição!",
      url: "/dieta",
      tag: "tandem-meal",
    });

    expect(result.sent).toBe(1);
    expect(result.pruned).toBe(1);
    expect(mockWebPushSendNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: "https://fcm.googleapis.com/fcm/send/ok",
      }),
      JSON.stringify({
        title: "Apollo",
        body: "Hora da refeição!",
        url: "/dieta",
        tag: "tandem-meal",
      })
    );
    expect(mockQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("DELETE FROM push_subscriptions"),
      [["sub-gone"]]
    );

    // 1b. Transient 503 failure with sent === 0 throws so BullMQ retries with backoff (without leaking secrets)
    vi.clearAllMocks();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: "sub-transient",
          endpoint: "https://fcm.googleapis.com/fcm/send/secret-sub-token",
          p256dh: "secret-p256dh-key",
          auth: "secret-auth-key",
        },
      ],
    });
    mockWebPushSendNotification.mockRejectedValueOnce(
      Object.assign(new Error("Service Unavailable"), { statusCode: 503 })
    );

    await expect(
      sendWebPushToUser(USER_A_ID, {
        title: "Apollo",
        body: "Retry test",
        url: "/",
        tag: "tandem-retry",
      })
    ).rejects.toSatisfy((err: Error) => {
      expect(err.message).toContain("WEB_PUSH_TRANSIENT_FAILURE");
      expect(err.message).not.toContain("secret-sub-token");
      expect(err.message).not.toContain("secret-p256dh-key");
      expect(err.message).not.toContain("secret-auth-key");
      return true;
    });

    // 1c. Pruning 410 only (zero transient failures) resolves cleanly without throwing
    vi.clearAllMocks();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: "sub-gone-only",
            endpoint: "https://fcm.googleapis.com/fcm/send/gone-only",
            p256dh: "p256-gone-only",
            auth: "auth-gone-only",
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });
    mockWebPushSendNotification.mockRejectedValueOnce(
      Object.assign(new Error("Gone"), { statusCode: 410 })
    );

    await expect(
      sendWebPushToUser(USER_A_ID, {
        title: "Apollo",
        body: "Prune only",
        url: "/",
        tag: "tandem-prune",
      })
    ).resolves.toEqual({ sent: 0, pruned: 1 });

    // 2. Worker hourly check alerts incomplete user at 20:00 local weekday time and skips completed users
    vi.clearAllMocks();
    process.env.REDIS_URL = "redis://localhost:6379";
    // 2026-11-23T23:00:00.000Z is Monday 20:00 in America/Sao_Paulo (UTC-3)
    const refTime = new Date("2026-11-23T23:00:00.000Z");

    mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM users u") && sql.includes("push_subscriptions")) {
        return {
          rows: [
            {
              id: USER_A_ID,
              display_name: "Pedro",
              timezone: "America/Sao_Paulo",
              notification_prefs: {
                mealReminders: ["09:00", "20:00"],
                streakWarningHour: 20,
                pushPartnerEvents: true,
              },
              current_streak: 6,
              last_completed_date: "2026-11-20",
            },
            {
              id: USER_B_ID,
              display_name: "Ana",
              timezone: "America/Sao_Paulo",
              notification_prefs: {
                mealReminders: ["20:00"],
                streakWarningHour: 20,
                pushPartnerEvents: true,
              },
              current_streak: 7,
              last_completed_date: "2026-11-23",
            },
          ],
        };
      }
      if (sql.includes("FROM diet_plans")) {
        return { rows: [{ weekly_free_meals_limit: 1, total_active_slots: 5 }] };
      }
      if (sql.includes("FROM meal_logs") && sql.includes("logged_slots")) {
        return { rows: [{ logged_slots: 2, free_meals_today: 0 }] };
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
      return { rows: [] };
    });

    const sweep = await runHourlyNotificationCheck(refTime);
    const hourlySql = mockQuery.mock.calls.find(
      (call) =>
        typeof call[0] === "string" &&
        call[0].includes("FROM users u") &&
        call[0].includes("push_subscriptions")
    )?.[0] as string | undefined;
    expect(hourlySql).toContain("u.onboarding_completed = TRUE");
    expect(sweep.mealRemindersQueued).toBe(1);
    expect(sweep.streakWarningsQueued).toBe(1);
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "meal_reminder",
      expect.objectContaining({ userId: USER_A_ID, reminderTime: "20:00" }),
      expect.any(Object)
    );
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "streak_warning",
      expect.objectContaining({ userId: USER_A_ID, currentStreak: 6 }),
      expect.any(Object)
    );

    // 3. processPushJob respects pushPartnerEvents: false for nudge/feed_post
    vi.clearAllMocks();
    mockQuery.mockResolvedValueOnce({
      rows: [{ notification_prefs: { pushPartnerEvents: false } }],
    });
    await processPushJob({
      name: "nudge",
      data: {
        type: "nudge",
        userId: USER_B_ID,
        coupleId: COUPLE_A_ID,
        senderId: USER_A_ID,
        senderName: "Pedro",
        message: "Bora!",
      },
    } as never);
    expect(mockWebPushSendNotification).not.toHaveBeenCalled();

    // 4. enqueuePushNotification returns null gracefully when Redis is disabled in tests
    delete process.env.REDIS_URL;
    resetPushQueueForTests();
    await expect(
      enqueuePushNotification({
        type: "midnight_rollover",
      })
    ).resolves.toBeNull();

    // 5. Worker shutdown deduplicates concurrent calls via single promise and isolates failures
    process.env.REDIS_URL = "redis://127.0.0.1:6399";
    resetPushQueueForTests();
    const { shutdown } = await startWorker();
    const firstShutdown = shutdown();
    const secondShutdown = shutdown();
    expect(secondShutdown).toBe(firstShutdown);
    await expect(firstShutdown).resolves.toBeUndefined();
    delete process.env.REDIS_URL;
    resetPushQueueForTests();
  });

  it("enforces IDOR/CSRF/validation on POST /api/social/comments, attaches batch comments on GET /api/social/feed, and enqueues feed_comment push", async () => {
    // 1. CSRF rejected -> 403
    const csrfRes = await commentsPost(
      new NextRequest("http://localhost:3000/api/social/comments", {
        method: "POST",
        headers: { origin: "https://evil.com", cookie: makeAuthCookie() },
        body: JSON.stringify({ postId: POST_1_ID, body: "Oi" }),
      })
    );
    expect(csrfRes.status).toBe(403);

    // 2. Null byte or empty body -> 400
    mockActiveSession();
    const badBodyRes = await commentsPost(
      new NextRequest("http://localhost:3000/api/social/comments", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ postId: POST_1_ID, body: "bad\0comment" }),
      })
    );
    expect(badBodyRes.status).toBe(400);

    // 3. Cross-couple post IDOR -> 403 + audit log social.comment.idor_attempt
    mockActiveSession();
    const idorAuditCalls: unknown[][] = [];
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params: unknown[] = []) => {
          if (sql.includes("FROM feed_posts")) {
            return {
              rows: [{ id: POST_1_ID, couple_id: COUPLE_B_ID, author_id: USER_B_ID }],
            };
          }
          if (sql.includes("INSERT INTO audit_logs")) {
            idorAuditCalls.push(params);
          }
          return { rows: [] };
        }),
      })
    );

    const idorRes = await commentsPost(
      new NextRequest("http://localhost:3000/api/social/comments", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({ postId: POST_1_ID, body: "Tentativa IDOR" }),
      })
    );
    expect(idorRes.status).toBe(403);
    expect(idorAuditCalls[0]).toContain("social.comment.idor_attempt");

    // 4. Partner comments on User A's post -> 201, invalidates cache, enqueues feed_comment push
    process.env.REDIS_URL = "redis://localhost:6379";
    mockActiveSession({ userId: USER_B_ID, coupleId: COUPLE_A_ID });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM feed_posts")) {
            return {
              rows: [{ id: POST_1_ID, couple_id: COUPLE_A_ID, author_id: USER_A_ID }],
            };
          }
          if (sql.includes("INSERT INTO post_comments")) {
            return {
              rows: [
                {
                  id: "991e8400-e29b-41d4-a716-446655440010",
                  post_id: POST_1_ID,
                  user_id: USER_B_ID,
                  body: "Parabéns pelo treino!",
                  created_at: "2026-11-22T12:00:00.000Z",
                  author_display_name: "Ana",
                  author_avatar_url: `/api/uploads/avatar_${USER_B_ID}_${FILE_UUID}.webp`,
                  partner_id: USER_A_ID,
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );

    const okCommentRes = await commentsPost(
      new NextRequest("http://localhost:3000/api/social/comments", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(USER_B_ID, COUPLE_A_ID),
        },
        body: JSON.stringify({ postId: POST_1_ID, body: "Parabéns pelo treino!" }),
      })
    );
    expect(okCommentRes.status).toBe(201);
    const okCommentBody = await okCommentRes.json();
    expect(okCommentBody.comment).toEqual({
      id: "991e8400-e29b-41d4-a716-446655440010",
      postId: POST_1_ID,
      authorId: USER_B_ID,
      authorName: "Ana",
      authorAvatarUrl: `/api/uploads/avatar_${USER_B_ID}_${FILE_UUID}.webp`,
      body: "Parabéns pelo treino!",
      createdAt: "2026-11-22T12:00:00.000Z",
    });
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`feed:${COUPLE_A_ID}:p1`);
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "feed_comment",
      expect.objectContaining({
        type: "feed_comment",
        userId: USER_A_ID,
        coupleId: COUPLE_A_ID,
        postId: POST_1_ID,
        authorId: USER_B_ID,
        authorName: "Ana",
        commentPreview: "Parabéns pelo treino!",
      }),
      expect.any(Object)
    );

    // 5. Post author commenting on own post -> 201 without self-notification
    vi.clearAllMocks();
    mockActiveSession({ userId: USER_A_ID, coupleId: COUPLE_A_ID });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM feed_posts")) {
            return {
              rows: [{ id: POST_1_ID, couple_id: COUPLE_A_ID, author_id: USER_A_ID }],
            };
          }
          if (sql.includes("INSERT INTO post_comments")) {
            return {
              rows: [
                {
                  id: "991e8400-e29b-41d4-a716-446655440011",
                  post_id: POST_1_ID,
                  user_id: USER_A_ID,
                  body: "Valeu!",
                  created_at: "2026-11-22T12:05:00.000Z",
                  author_display_name: "Pedro",
                  author_avatar_url: null,
                  partner_id: USER_B_ID,
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );
    const selfCommentRes = await commentsPost(
      new NextRequest("http://localhost:3000/api/social/comments", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(USER_A_ID, COUPLE_A_ID),
        },
        body: JSON.stringify({ postId: POST_1_ID, body: "Valeu!" }),
      })
    );
    expect(selfCommentRes.status).toBe(201);
    expect(mockQueueAdd).not.toHaveBeenCalled();

    // 6. GET /api/social/feed hydrates avatars & attaches batch-loaded comments
    vi.clearAllMocks();
    mockGetCachedJson.mockResolvedValueOnce(null);
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: POST_1_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_A_ID,
            post_type: "meal",
            ref_id: null,
            caption: "Almoço",
            media_url: null,
            metadata_json: {},
            created_at: "2026-11-22T11:00:00.000Z",
            author_display_name: "Pedro",
            author_avatar_url: `/api/uploads/avatar_${USER_A_ID}_${FILE_UUID}.webp`,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "991e8400-e29b-41d4-a716-446655440010",
            post_id: POST_1_ID,
            user_id: USER_B_ID,
            body: "Top!",
            created_at_iso: "2026-11-22T12:00:00.000Z",
            author_display_name: "Ana",
            author_avatar_url: `/api/uploads/avatar_${USER_B_ID}_${FILE_UUID}.webp`,
          },
        ],
      });

    const feedWithComments = await feedGet(
      new NextRequest("http://localhost:3000/api/social/feed?limit=20", {
        headers: { cookie: makeAuthCookie() },
      })
    );
    expect(feedWithComments.status).toBe(200);
    const feedJson = await feedWithComments.json();
    expect(feedJson.items[0].authorAvatarUrl).toBe(
      `/api/uploads/avatar_${USER_A_ID}_${FILE_UUID}.webp`
    );
    expect(feedJson.items[0].comments).toEqual([
      {
        id: "991e8400-e29b-41d4-a716-446655440010",
        postId: POST_1_ID,
        authorId: USER_B_ID,
        authorName: "Ana",
        authorAvatarUrl: `/api/uploads/avatar_${USER_B_ID}_${FILE_UUID}.webp`,
        body: "Top!",
        createdAt: "2026-11-22T12:00:00.000Z",
      },
    ]);
  });

  it("enqueues feed_reaction push on partner reaction and enforces pushPartnerEvents preference in worker", async () => {
    process.env.REDIS_URL = "redis://localhost:6379";

    // 1. Partner (USER_B_ID) reacts to USER_A_ID's post -> enqueues feed_reaction for USER_A_ID
    mockActiveSession({ userId: USER_B_ID, coupleId: COUPLE_A_ID });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes("FROM feed_posts")) {
            return {
              rows: [{ id: POST_1_ID, couple_id: COUPLE_A_ID, author_id: USER_A_ID }],
            };
          }
          if (sql.includes("DELETE FROM post_reactions")) {
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO post_reactions")) {
            return { rows: [{ id: "react-99" }] };
          }
          if (sql.includes("FROM post_reactions")) {
            return { rows: [{ reaction: "heart", user_id: USER_B_ID }] };
          }
          if (sql.includes("FROM users")) {
            return { rows: [{ display_name: "Ana" }] };
          }
          return { rows: [] };
        }),
      })
    );

    const reactRes = await reactionsPost(
      new NextRequest("http://localhost:3000/api/social/reactions", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(USER_B_ID, COUPLE_A_ID),
        },
        body: JSON.stringify({ postId: POST_1_ID, reaction: "heart" }),
      })
    );
    expect(reactRes.status).toBe(200);
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "feed_reaction",
      expect.objectContaining({
        type: "feed_reaction",
        userId: USER_A_ID,
        coupleId: COUPLE_A_ID,
        postId: POST_1_ID,
        actorId: USER_B_ID,
        actorName: "Ana",
        reactionLabel: "Amei",
      }),
      expect.any(Object)
    );

    // 2. buildPushPayload shapes for feed_comment & feed_reaction
    expect(
      buildPushPayload({
        type: "feed_comment",
        userId: USER_A_ID,
        coupleId: COUPLE_A_ID,
        postId: POST_1_ID,
        authorId: USER_B_ID,
        authorName: "Ana",
        commentPreview: "Mandou muito!",
      })
    ).toEqual({
      title: "Ana comentou no seu post",
      body: "Mandou muito!",
      url: "/tandem",
      tag: `tandem-comment-${POST_1_ID}`,
    });

    expect(
      buildPushPayload({
        type: "feed_reaction",
        userId: USER_A_ID,
        coupleId: COUPLE_A_ID,
        postId: POST_1_ID,
        actorId: USER_B_ID,
        actorName: "Ana",
        reactionLabel: "Amei",
      })
    ).toEqual({
      title: "Ana reagiu no Tandem",
      body: "Curtiu sua publicação com Amei!",
      url: "/tandem",
      tag: `tandem-react-${POST_1_ID}`,
    });

    // 3. Worker enforces pushPartnerEvents: false for feed_comment and feed_reaction
    vi.clearAllMocks();
    mockQuery.mockResolvedValueOnce({
      rows: [{ notification_prefs: { pushPartnerEvents: false } }],
    });
    const skippedComment = await processPushJob({
      name: "feed_comment",
      data: {
        type: "feed_comment",
        userId: USER_A_ID,
        coupleId: COUPLE_A_ID,
        postId: POST_1_ID,
        authorId: USER_B_ID,
        authorName: "Ana",
        commentPreview: "Oi",
      },
    } as never);
    expect(skippedComment).toEqual({
      skipped: true,
      reason: "partner_events_disabled",
    });
    expect(mockWebPushSendNotification).not.toHaveBeenCalled();

    mockQuery.mockResolvedValueOnce({
      rows: [{ notification_prefs: { pushPartnerEvents: false } }],
    });
    const skippedReaction = await processPushJob({
      name: "feed_reaction",
      data: {
        type: "feed_reaction",
        userId: USER_A_ID,
        coupleId: COUPLE_A_ID,
        postId: POST_1_ID,
        actorId: USER_B_ID,
        actorName: "Ana",
        reactionLabel: "Fogo",
      },
    } as never);
    expect(skippedReaction).toEqual({
      skipped: true,
      reason: "partner_events_disabled",
    });
    expect(mockWebPushSendNotification).not.toHaveBeenCalled();
  });

  it("enforces ownership/IDOR on DELETE /api/social/posts/[id] and deletes feed_posts without altering logs or streaks", async () => {
    // 1. Invalid UUID -> 400 without DELETE
    mockActiveSession();
    const invalidIdRes = await postDelete(
      new NextRequest("http://localhost:3000/api/social/posts/not-a-uuid", {
        method: "DELETE",
        headers: {
          origin: "http://localhost:3000",
          cookie: makeAuthCookie(),
        },
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) }
    );
    expect(invalidIdRes.status).toBe(400);
    expect(
      mockQuery.mock.calls.some(
        (call) =>
          typeof call[0] === "string" && call[0].includes("DELETE FROM feed_posts")
      )
    ).toBe(false);

    // 2. Cross-couple post -> 403 without DELETE FROM feed_posts
    vi.clearAllMocks();
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: POST_1_ID,
          couple_id: COUPLE_B_ID,
          author_id: USER_A_ID,
        },
      ],
    });
    const crossCoupleRes = await postDelete(
      new NextRequest(`http://localhost:3000/api/social/posts/${POST_1_ID}`, {
        method: "DELETE",
        headers: {
          origin: "http://localhost:3000",
          cookie: makeAuthCookie(),
        },
      }),
      { params: Promise.resolve({ id: POST_1_ID }) }
    );
    expect(crossCoupleRes.status).toBe(403);
    expect(
      mockQuery.mock.calls.some(
        (call) =>
          typeof call[0] === "string" && call[0].includes("DELETE FROM feed_posts")
      )
    ).toBe(false);

    // 3. Partner's post in same couple -> 403 without DELETE FROM feed_posts
    vi.clearAllMocks();
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: POST_2_ID,
          couple_id: COUPLE_A_ID,
          author_id: USER_B_ID,
        },
      ],
    });
    const partnerPostRes = await postDelete(
      new NextRequest(`http://localhost:3000/api/social/posts/${POST_2_ID}`, {
        method: "DELETE",
        headers: {
          origin: "http://localhost:3000",
          cookie: makeAuthCookie(),
        },
      }),
      { params: Promise.resolve({ id: POST_2_ID }) }
    );
    expect(partnerPostRes.status).toBe(403);
    expect(
      mockQuery.mock.calls.some(
        (call) =>
          typeof call[0] === "string" && call[0].includes("DELETE FROM feed_posts")
      )
    ).toBe(false);

    // 4. Own post -> 200, executes DELETE FROM feed_posts, invalidates feed cache, zero log/streak mutations
    vi.clearAllMocks();
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: POST_1_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_A_ID,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ id: POST_1_ID }],
      });

    const ownPostRes = await postDelete(
      new NextRequest(`http://localhost:3000/api/social/posts/${POST_1_ID}`, {
        method: "DELETE",
        headers: {
          origin: "http://localhost:3000",
          cookie: makeAuthCookie(),
        },
      }),
      { params: Promise.resolve({ id: POST_1_ID }) }
    );
    expect(ownPostRes.status).toBe(200);
    expect(ownPostRes.headers.get("cache-control")).toBe("private, no-store");
    expect(await ownPostRes.json()).toEqual({ deleted: true, id: POST_1_ID });

    const sqlStatements = mockQuery.mock.calls
      .map((call) => (typeof call[0] === "string" ? call[0] : ""))
      .filter(Boolean);

    expect(
      sqlStatements.some((sql) => sql.includes("DELETE FROM feed_posts"))
    ).toBe(true);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`feed:${COUPLE_A_ID}:p1`);

    const mutationStatements = sqlStatements.filter((sql) =>
      /\b(INSERT|UPDATE|DELETE)\b/i.test(sql)
    );
    for (const sql of mutationStatements) {
      expect(sql).not.toMatch(/\b(meal_logs|workout_sessions|user_streaks|couples)\b/i);
    }
  });

  it("delivers Web Push directly inline when PUSH_DELIVERY_MODE=inline without BullMQ", async () => {
    const prevMode = process.env.PUSH_DELIVERY_MODE;
    const prevPub = process.env.VAPID_PUBLIC_KEY;
    const prevPriv = process.env.VAPID_PRIVATE_KEY;

    try {
      process.env.PUSH_DELIVERY_MODE = "inline";
      process.env.VAPID_PUBLIC_KEY = "test-public-key";
      process.env.VAPID_PRIVATE_KEY = "test-private-key";
      process.env.REDIS_URL = "redis://127.0.0.1:6399";
      resetPushQueueForTests();

      mockQuery
        .mockResolvedValueOnce({
          rows: [{ notification_prefs: { pushPartnerEvents: true } }],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: "sub-inline-1",
              endpoint: "https://web.push.apple.com/QInlineTestEndpoint",
              p256dh: "p256dh-val",
              auth: "auth-val",
            },
          ],
        });
      mockWebPushSendNotification.mockResolvedValueOnce({ statusCode: 201 });

      const result = await enqueuePushNotification({
        type: "nudge",
        userId: USER_B_ID,
        coupleId: COUPLE_A_ID,
        senderId: USER_A_ID,
        senderName: "Pedro",
        message: "Bora treinar!",
      });

      expect(result).toBeNull();
      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(mockWebPushSendNotification).toHaveBeenCalledTimes(1);

      // Respects pushPartnerEvents: false in inline mode too
      vi.clearAllMocks();
      mockQuery.mockResolvedValueOnce({
        rows: [{ notification_prefs: { pushPartnerEvents: false } }],
      });

      await enqueuePushNotification({
        type: "feed_comment",
        userId: USER_B_ID,
        coupleId: COUPLE_A_ID,
        postId: POST_1_ID,
        authorId: USER_A_ID,
        authorName: "Pedro",
        commentPreview: "Boa!",
      });

      expect(mockQueueAdd).not.toHaveBeenCalled();
      expect(mockWebPushSendNotification).not.toHaveBeenCalled();
    } finally {
      if (prevMode === undefined) delete process.env.PUSH_DELIVERY_MODE;
      else process.env.PUSH_DELIVERY_MODE = prevMode;
      if (prevPub === undefined) delete process.env.VAPID_PUBLIC_KEY;
      else process.env.VAPID_PUBLIC_KEY = prevPub;
      if (prevPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
      else process.env.VAPID_PRIVATE_KEY = prevPriv;
      delete process.env.REDIS_URL;
      resetPushQueueForTests();
    }
  });

  it("secures GET/POST /api/internal/cron/notifications with CRON_SECRET and runs sweep + rollover", async () => {
    const prevCronSecret = process.env.CRON_SECRET;

    try {
      delete process.env.CRON_SECRET;
      const missingSecretRes = await cronNotificationsGet(
        new NextRequest("http://localhost:3000/api/internal/cron/notifications", {
          method: "GET",
        })
      );
      expect(missingSecretRes.status).toBe(503);

      process.env.CRON_SECRET = "super-cron-secret-123";
      const wrongAuthRes = await cronNotificationsGet(
        new NextRequest("http://localhost:3000/api/internal/cron/notifications", {
          method: "GET",
          headers: { authorization: "Bearer wrong-secret" },
        })
      );
      expect(wrongAuthRes.status).toBe(401);

      mockQuery.mockResolvedValue({ rows: [] });
      const validGetRes = await cronNotificationsGet(
        new NextRequest("http://localhost:3000/api/internal/cron/notifications", {
          method: "GET",
          headers: { authorization: "Bearer super-cron-secret-123" },
        })
      );
      expect(validGetRes.status).toBe(200);
      const getBody = await validGetRes.json();
      expect(getBody.ok).toBe(true);
      expect(getBody.notifications).toEqual({
        evaluatedUsers: 0,
        mealRemindersQueued: 0,
        streakWarningsQueued: 0,
        bjjRemindersQueued: 0,
      });
      expect(getBody.rollover).toBeDefined();

      mockQuery.mockResolvedValue({ rows: [] });
      const validPostRes = await cronNotificationsPost(
        new NextRequest("http://localhost:3000/api/internal/cron/notifications", {
          method: "POST",
          headers: { "x-cron-secret": "super-cron-secret-123" },
        })
      );
      expect(validPostRes.status).toBe(200);
      const postBody = await validPostRes.json();
      expect(postBody.ok).toBe(true);
    } finally {
      if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCronSecret;
    }
  });

  it("blocks cross-couple GET /api/social/posts/[id] IDOR with 403 and resolves meal macros and workout exercises for same-couple posts", async () => {
    const MEAL_LOG_ID = "880e8400-e29b-41d4-a716-446655440010";
    const WORKOUT_SESSION_ID = "880e8400-e29b-41d4-a716-446655440011";

    // 1. Invalid UUID -> 400
    mockActiveSession();
    const invalidRes = await postGet(
      new NextRequest("http://localhost:3000/api/social/posts/not-a-uuid", {
        headers: { cookie: makeAuthCookie() },
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) }
    );
    expect(invalidRes.status).toBe(400);

    // 2. Cross-couple post IDOR -> 403 without querying meal_logs or workout_sessions
    vi.clearAllMocks();
    mockActiveSession();
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          id: POST_1_ID,
          couple_id: COUPLE_B_ID,
          author_id: USER_B_ID,
          post_type: "meal",
          ref_id: MEAL_LOG_ID,
          caption: "Almoço secreto",
          media_url: null,
          metadata_json: {},
        },
      ],
    });
    const crossCoupleRes = await postGet(
      new NextRequest(`http://localhost:3000/api/social/posts/${POST_1_ID}`, {
        headers: { cookie: makeAuthCookie() },
      }),
      { params: Promise.resolve({ id: POST_1_ID }) }
    );
    expect(crossCoupleRes.status).toBe(403);
    expect(
      mockQuery.mock.calls.some(
        (call) =>
          typeof call[0] === "string" &&
          /(meal_logs|workout_sessions|workout_sets)/i.test(call[0])
      )
    ).toBe(false);

    // 3. Same-couple meal post with empty metadata resolves option items and computes macros
    vi.clearAllMocks();
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: POST_1_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_B_ID,
            post_type: "meal",
            ref_id: MEAL_LOG_ID,
            caption: "Café da manhã",
            media_url: null,
            metadata_json: {},
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: MEAL_LOG_ID,
            custom_title: null,
            is_free_meal: false,
            slot_name: "Café da Manhã",
            option_title: "Ovos mexidos com pão",
            items_json: ["2 ovos mexidos", "2 fatias de pão integral"],
            est_calories: null,
            est_protein_g: null,
            est_carbs_g: null,
            est_fat_g: null,
          },
        ],
      });

    const mealRes = await postGet(
      new NextRequest(`http://localhost:3000/api/social/posts/${POST_1_ID}`, {
        headers: { cookie: makeAuthCookie() },
      }),
      { params: Promise.resolve({ id: POST_1_ID }) }
    );
    expect(mealRes.status).toBe(200);
    expect(mealRes.headers.get("cache-control")).toBe("private, no-store");
    const mealBody = await mealRes.json();
    expect(mealBody).toMatchObject({
      id: POST_1_ID,
      postType: "meal",
      mealTitle: "Ovos mexidos com pão",
      slotName: "Café da Manhã",
      items: ["2 ovos mexidos", "2 fatias de pão integral"],
      metadata: {},
    });
    expect(mealBody.macros).toEqual({
      calories: 278,
      proteinG: 18,
      carbsG: 25,
      fatG: 12,
    });

    // 4. Same-couple workout post resolves session + aggregated exercises
    vi.clearAllMocks();
    mockActiveSession();
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: POST_2_ID,
            couple_id: COUPLE_A_ID,
            author_id: USER_A_ID,
            post_type: "workout",
            ref_id: WORKOUT_SESSION_ID,
            caption: "Treino A finalizado",
            media_url: null,
            metadata_json: {},
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: WORKOUT_SESSION_ID,
            title: "Treino A - Peito",
            modality: "strength",
            details_json: {},
            duration_seconds: 2700,
            total_volume_kg: "1450.00",
            notes: "PR no supino",
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            exercise_name: "Crucifixo",
            weight_kg: "14.00",
            reps: 12,
            completed: true,
          },
          {
            exercise_name: "Supino Reto",
            weight_kg: "60.00",
            reps: 10,
            completed: true,
          },
          {
            exercise_name: "supino reto",
            weight_kg: "70.00",
            reps: 8,
            completed: true,
          },
        ],
      });

    const workoutRes = await postGet(
      new NextRequest(`http://localhost:3000/api/social/posts/${POST_2_ID}`, {
        headers: { cookie: makeAuthCookie() },
      }),
      { params: Promise.resolve({ id: POST_2_ID }) }
    );
    expect(workoutRes.status).toBe(200);
    const workoutBody = await workoutRes.json();
    expect(workoutBody).toEqual({
      id: POST_2_ID,
      postType: "workout",
      title: "Treino A - Peito",
      modality: "strength",
      details: {},
      durationSeconds: 2700,
      totalVolumeKg: 1450,
      notes: "PR no supino",
      exercises: [
        {
          name: "Crucifixo",
          setsCount: 1,
          bestWeightKg: 14,
          totalReps: 12,
        },
        {
          name: "Supino Reto",
          setsCount: 2,
          bestWeightKg: 70,
          totalReps: 18,
        },
      ],
      metadata: {},
    });
  });

  it("returns real leaderboard stats for unpaired and paired users with timezone windows and ranking sort", async () => {
    // 1. Unauthenticated -> 401
    const unauthRes = await leaderboardGet(
      new NextRequest("http://localhost:3000/api/social/leaderboard")
    );
    expect(unauthRes.status).toBe(401);

    // 2. Unpaired user -> partner: null, coupleStreak: 0, fallback todayMealTarget: 4
    vi.clearAllMocks();
    mockActiveSession({ coupleId: null });
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM users u")) {
        return {
          rows: [
            {
              id: USER_A_ID,
              display_name: "Pedro",
              avatar_url: `/api/uploads/avatar_${USER_A_ID}_${FILE_UUID}.webp`,
              timezone: "America/Sao_Paulo",
              daily_water_goal_ml: 2500,
              current_streak: 4,
              longest_streak: 10,
              freeze_tokens: 1,
            },
          ],
        };
      }
      if (sql.includes("WITH workout_days_7 AS")) {
        return {
          rows: [
            {
              weekly_workouts: 3,
              today_workouts: 1,
              weekly_meals: 10,
              today_meals_logged: 2,
              water_goal_days: 2,
              today_water_ml: 1800,
              weekly_active_days: 4,
              today_meal_target: null,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const unpairedRes = await leaderboardGet(
      new NextRequest("http://localhost:3000/api/social/leaderboard", {
        headers: { cookie: makeAuthCookie(USER_A_ID, null) },
      })
    );
    expect(unpairedRes.status).toBe(200);
    expect(unpairedRes.headers.get("cache-control")).toBe("private, no-store");
    const unpairedBody = await unpairedRes.json();

    // 3*35 + 10*5 + 2*15 + 4*10 + 15 = 105 + 50 + 30 + 40 + 15 = 240
    expect(unpairedBody.coupleStreak).toBe(0);
    expect(unpairedBody.partner).toBeNull();
    expect(unpairedBody.apolloBenchmark).toBe(120);
    expect(unpairedBody.weekStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(unpairedBody.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(
      (Date.parse(`${unpairedBody.today}T00:00:00Z`) -
        Date.parse(`${unpairedBody.weekStart}T00:00:00Z`)) /
        86_400_000
    ).toBe(6);
    expect(unpairedBody.me).toEqual({
      userId: USER_A_ID,
      name: "Pedro",
      avatarUrl: `/api/uploads/avatar_${USER_A_ID}_${FILE_UUID}.webp`,
      dailyWaterGoalMl: 2500,
      currentStreak: 4,
      longestStreak: 10,
      freezeTokens: 1,
      weeklyWorkouts: 3,
      weeklyMeals: 10,
      waterGoalDays: 2,
      weeklyActiveDays: 4,
      todayMealsLogged: 2,
      todayMealTarget: 4,
      todayWorkouts: 1,
      todayWaterMl: 1800,
      weeklyScore: 240,
    });
    expect(unpairedBody.ranking).toEqual([unpairedBody.me]);

    // 3. Paired user -> ranks partner ahead when weeklyScore is higher, and uses tie-breakers
    vi.clearAllMocks();
    mockActiveSession({ coupleId: COUPLE_A_ID });
    mockQuery.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes("FROM users u")) {
        return {
          rows: [
            {
              id: USER_A_ID,
              display_name: "Pedro",
              avatar_url: "https://evil.com/tracker.png",
              timezone: "America/Sao_Paulo",
              daily_water_goal_ml: 2000,
              current_streak: 2,
              longest_streak: 7,
              freeze_tokens: 0,
            },
          ],
        };
      }
      if (sql.includes("FROM couples c")) {
        return {
          rows: [
            {
              couple_streak: 6,
              partner_id: USER_B_ID,
              partner_display_name: "Ana",
              partner_avatar_url: `/api/uploads/avatar_${USER_B_ID}_${FILE_UUID}.webp`,
              partner_timezone: "UTC",
              partner_daily_water_goal_ml: 2200,
              partner_current_streak: 5,
              partner_longest_streak: 12,
              partner_freeze_tokens: 2,
            },
          ],
        };
      }
      if (sql.includes("WITH workout_days_7 AS")) {
        const uid = params?.[0];
        if (uid === USER_A_ID) {
          // 1*35 + 4*5 + 1*15 + 2*10 + 0 = 90
          return {
            rows: [
              {
                weekly_workouts: 1,
                today_workouts: 0,
                weekly_meals: 4,
                today_meals_logged: 1,
                water_goal_days: 1,
                today_water_ml: 1000,
                weekly_active_days: 3,
                today_meal_target: 5,
              },
            ],
          };
        }
        if (uid === USER_B_ID) {
          // 2*35 + 6*5 + 3*15 + 5*10 + 15 = 70 + 30 + 45 + 50 + 15 = 210
          return {
            rows: [
              {
                weekly_workouts: 2,
                today_workouts: 1,
                weekly_meals: 6,
                today_meals_logged: 3,
                water_goal_days: 3,
                today_water_ml: 2200,
                weekly_active_days: 5,
                today_meal_target: 3,
              },
            ],
          };
        }
      }
      return { rows: [] };
    });

    const pairedRes = await leaderboardGet(
      new NextRequest("http://localhost:3000/api/social/leaderboard", {
        headers: { cookie: makeAuthCookie(USER_A_ID, COUPLE_A_ID) },
      })
    );
    expect(pairedRes.status).toBe(200);
    const pairedBody = await pairedRes.json();
    expect(pairedBody.coupleStreak).toBe(6);
    expect(pairedBody.me.avatarUrl).toBeNull();
    expect(pairedBody.me.todayMealTarget).toBe(5);
    expect(pairedBody.me.weeklyScore).toBe(90);
    expect(pairedBody.partner).toMatchObject({
      userId: USER_B_ID,
      name: "Ana",
      avatarUrl: `/api/uploads/avatar_${USER_B_ID}_${FILE_UUID}.webp`,
      todayMealTarget: 3,
      weeklyScore: 210,
    });
    expect(pairedBody.ranking.map((r: { userId: string }) => r.userId)).toEqual([
      USER_B_ID,
      USER_A_ID,
    ]);
  });

  it("validates and persists imported workout days in POST /api/workouts/routine", async () => {
    // 1. CSRF mismatch -> 403
    const csrfRes = await workoutRoutinePost(
      new NextRequest("http://localhost:3000/api/workouts/routine", {
        method: "POST",
        headers: { origin: "https://evil.com", cookie: makeAuthCookie() },
        body: JSON.stringify({
          title: "Treino Push",
          exercises: [{ name: "Supino Reto" }],
        }),
      })
    );
    expect(csrfRes.status).toBe(403);

    // 2. Unauthenticated -> 401
    const unauthRes = await workoutRoutinePost(
      new NextRequest("http://localhost:3000/api/workouts/routine", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          title: "Treino Push",
          exercises: [{ name: "Supino Reto" }],
        }),
      })
    );
    expect(unauthRes.status).toBe(401);

    // 3. Invalid payloads -> 400
    for (const badBody of [
      { title: "   ", exercises: [{ name: "Supino" }] },
      { title: "Push", exercises: [] },
      {
        title: "Push",
        exercises: Array.from({ length: 31 }, (_, i) => ({ name: `Ex ${i}` })),
      },
      { title: "Push", exercises: [{ name: "Supino", restSeconds: 10 }] },
      { title: "Push", exercises: [{ name: "Supino", targetSets: 25 }] },
    ]) {
      mockActiveSession();
      const badRes = await workoutRoutinePost(
        new NextRequest("http://localhost:3000/api/workouts/routine", {
          method: "POST",
          headers: {
            origin: "http://localhost:3000",
            "content-type": "application/json",
            cookie: makeAuthCookie(),
          },
          body: JSON.stringify(badBody),
        })
      );
      expect(badRes.status).toBe(400);
    }

    // 4. Existing active routine -> appends workout_days with next sort_order, defaults, invalidates /api/today cache
    const EXISTING_ROUTINE_ID = "990e8400-e29b-41d4-a716-446655440020";
    const NEW_DAY_ID_1 = "990e8400-e29b-41d4-a716-446655440021";
    const txQueries1: Array<{ sql: string; params?: unknown[] }> = [];

    vi.clearAllMocks();
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          txQueries1.push({ sql, params });
          if (sql.includes("SELECT timezone FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [{ id: EXISTING_ROUTINE_ID }] };
          }
          if (sql.includes("MAX(sort_order)")) {
            return { rows: [{ next_sort_order: 3 }] };
          }
          if (sql.includes("INSERT INTO workout_days")) {
            return { rows: [{ id: NEW_DAY_ID_1 }] };
          }
          return { rows: [] };
        }),
      })
    );

    const existingRes = await workoutRoutinePost(
      new NextRequest("http://localhost:3000/api/workouts/routine", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(),
        },
        body: JSON.stringify({
          title: "  Upper Importado  ",
          focusMuscles: ["  Peito  ", "Costas"],
          exercises: [{ name: "  Supino Inclinado  " }],
        }),
      })
    );
    expect(existingRes.status).toBe(201);
    expect(existingRes.headers.get("cache-control")).toBe("private, no-store");
    expect(await existingRes.json()).toEqual({
      routineId: EXISTING_ROUTINE_ID,
      dayId: NEW_DAY_ID_1,
      title: "Upper Importado",
      exerciseCount: 1,
    });

    const dayInsert1 = txQueries1.find((q) =>
      q.sql.includes("INSERT INTO workout_days")
    );
    expect(dayInsert1?.sql).toContain("day_of_week");
    expect(dayInsert1?.params).toEqual([
      EXISTING_ROUTINE_ID,
      "Upper Importado",
      ["Peito", "Costas"],
      3,
    ]);

    const exInsert1 = txQueries1.find((q) =>
      q.sql.includes("INSERT INTO workout_exercises")
    );
    expect(exInsert1?.params).toEqual([
      NEW_DAY_ID_1,
      ["Supino Inclinado"],
      ["Geral"],
      [3],
      ["8-12"],
      [90],
      [0],
    ]);
    expect(mockDelCacheKeys).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^today:${USER_A_ID}:\\d{4}-\\d{2}-\\d{2}$`))
    );

    // 5. No active routine -> creates "Minha Rotina" and inserts day at sort_order 0
    const CREATED_ROUTINE_ID = "990e8400-e29b-41d4-a716-446655440030";
    const NEW_DAY_ID_2 = "990e8400-e29b-41d4-a716-446655440031";
    const txQueries2: Array<{ sql: string; params?: unknown[] }> = [];

    vi.clearAllMocks();
    mockActiveSession({ coupleId: null });
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          txQueries2.push({ sql, params });
          if (sql.includes("SELECT timezone FROM users")) {
            return { rows: [{ timezone: "UTC" }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [] };
          }
          if (sql.includes("INSERT INTO workout_routines")) {
            return { rows: [{ id: CREATED_ROUTINE_ID }] };
          }
          if (sql.includes("MAX(sort_order)")) {
            return { rows: [{ next_sort_order: 0 }] };
          }
          if (sql.includes("INSERT INTO workout_days")) {
            return { rows: [{ id: NEW_DAY_ID_2 }] };
          }
          return { rows: [] };
        }),
      })
    );

    const createdRes = await workoutRoutinePost(
      new NextRequest("http://localhost:3000/api/workouts/routine", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "content-type": "application/json",
          cookie: makeAuthCookie(USER_A_ID, null),
        },
        body: JSON.stringify({
          title: "Leg Day",
          exercises: [
            {
              name: "Agachamento Livre",
              targetSets: 4,
              targetReps: "6-8",
              muscleGroup: "Quadríceps",
              restSeconds: 120,
            },
            {
              name: "Mesa Flexora",
              targetSets: 3,
              targetReps: "10-12",
              muscleGroup: "Posterior",
              restSeconds: 75,
            },
          ],
        }),
      })
    );
    expect(createdRes.status).toBe(201);
    expect(await createdRes.json()).toEqual({
      routineId: CREATED_ROUTINE_ID,
      dayId: NEW_DAY_ID_2,
      title: "Leg Day",
      exerciseCount: 2,
    });
    const routineInsert2 = txQueries2.find((q) =>
      q.sql.includes("INSERT INTO workout_routines")
    );
    expect(routineInsert2?.params).toEqual([USER_A_ID, "Minha Rotina", ""]);
  });

  it("enforces CSRF, auth, UUID validation, IDOR ownership, and deletes linked feed posts & cascades session in DELETE /api/workouts/sessions/[id]", async () => {
    const WORKOUT_SESSION_ID = "880e8400-e29b-41d4-a716-446655440010";

    // 1. CSRF mismatch -> 403
    const csrfRes = await workoutSessionDelete(
      new NextRequest(
        `http://localhost:3000/api/workouts/sessions/${WORKOUT_SESSION_ID}`,
        {
          method: "DELETE",
          headers: { origin: "https://evil.com", cookie: makeAuthCookie() },
        }
      ),
      { params: Promise.resolve({ id: WORKOUT_SESSION_ID }) }
    );
    expect(csrfRes.status).toBe(403);

    // 2. Unauthenticated -> 401
    const unauthRes = await workoutSessionDelete(
      new NextRequest(
        `http://localhost:3000/api/workouts/sessions/${WORKOUT_SESSION_ID}`,
        {
          method: "DELETE",
          headers: { origin: "http://localhost:3000" },
        }
      ),
      { params: Promise.resolve({ id: WORKOUT_SESSION_ID }) }
    );
    expect(unauthRes.status).toBe(401);

    // 3. Invalid UUID -> 400
    mockActiveSession();
    const badIdRes = await workoutSessionDelete(
      new NextRequest("http://localhost:3000/api/workouts/sessions/not-a-uuid", {
        method: "DELETE",
        headers: {
          origin: "http://localhost:3000",
          cookie: makeAuthCookie(),
        },
      }),
      { params: Promise.resolve({ id: "not-a-uuid" }) }
    );
    expect(badIdRes.status).toBe(400);

    // 4. Missing session -> 404
    vi.clearAllMocks();
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async () => ({ rows: [] })),
      })
    );
    const notFoundRes = await workoutSessionDelete(
      new NextRequest(
        `http://localhost:3000/api/workouts/sessions/${WORKOUT_SESSION_ID}`,
        {
          method: "DELETE",
          headers: {
            origin: "http://localhost:3000",
            cookie: makeAuthCookie(),
          },
        }
      ),
      { params: Promise.resolve({ id: WORKOUT_SESSION_ID }) }
    );
    expect(notFoundRes.status).toBe(404);

    // 5. Another user's session (IDOR) -> 403 + audit log, no deletes
    vi.clearAllMocks();
    const idorQueries: string[] = [];
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          idorQueries.push(sql);
          if (sql.includes("FROM workout_sessions")) {
            return {
              rows: [
                {
                  id: WORKOUT_SESSION_ID,
                  user_id: USER_B_ID,
                  couple_id: COUPLE_A_ID,
                  started_at: new Date().toISOString(),
                  finished_at: new Date().toISOString(),
                },
              ],
            };
          }
          return { rows: [] };
        }),
      })
    );
    const idorRes = await workoutSessionDelete(
      new NextRequest(
        `http://localhost:3000/api/workouts/sessions/${WORKOUT_SESSION_ID}`,
        {
          method: "DELETE",
          headers: {
            origin: "http://localhost:3000",
            cookie: makeAuthCookie(USER_A_ID, COUPLE_A_ID),
          },
        }
      ),
      { params: Promise.resolve({ id: WORKOUT_SESSION_ID }) }
    );
    expect(idorRes.status).toBe(403);
    expect(idorQueries.some((q) => q.includes("DELETE FROM"))).toBe(false);
    expect(idorQueries.some((q) => q.includes("INSERT INTO audit_logs"))).toBe(
      true
    );

    // 6. Owner deletes session -> deletes linked feed_posts, deletes workout_sessions, evaluates day completion, invalidates caches -> 200 { deletedId }
    vi.clearAllMocks();
    const ownerQueries: Array<{ sql: string; params?: unknown[] }> = [];
    const startedAtIso = "2026-11-23T12:00:00.000Z";
    mockActiveSession();
    mockWithTransaction.mockImplementationOnce(async (fn) =>
      fn({
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          ownerQueries.push({ sql, params });
          if (sql.includes("FROM workout_sessions")) {
            if (sql.includes("FOR UPDATE")) {
              return {
                rows: [
                  {
                    id: WORKOUT_SESSION_ID,
                    user_id: USER_A_ID,
                    couple_id: COUPLE_A_ID,
                    started_at: startedAtIso,
                    finished_at: startedAtIso,
                  },
                ],
              };
            }
            return { rows: [{ finished_count: 0 }] };
          }
          if (sql.includes("SELECT timezone FROM users")) {
            return { rows: [{ timezone: "America/Sao_Paulo" }] };
          }
          if (sql.includes("FROM diet_plans")) {
            return {
              rows: [{ weekly_free_meals_limit: 1, total_active_slots: 4 }],
            };
          }
          if (sql.includes("FROM meal_logs")) {
            return { rows: [{ logged_slots: 4, free_meals_today: 0 }] };
          }
          if (sql.includes("FROM workout_routines")) {
            return { rows: [{ scheduled_count: 1 }] };
          }
          return { rows: [] };
        }),
      })
    );

    const okRes = await workoutSessionDelete(
      new NextRequest(
        `http://localhost:3000/api/workouts/sessions/${WORKOUT_SESSION_ID}`,
        {
          method: "DELETE",
          headers: {
            origin: "http://localhost:3000",
            cookie: makeAuthCookie(USER_A_ID, COUPLE_A_ID),
          },
        }
      ),
      { params: Promise.resolve({ id: WORKOUT_SESSION_ID }) }
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    expect(await okRes.json()).toEqual({ deletedId: WORKOUT_SESSION_ID });

    const feedPostDel = ownerQueries.find((q) =>
      q.sql.includes("DELETE FROM feed_posts")
    );
    expect(feedPostDel?.params).toEqual([USER_A_ID, WORKOUT_SESSION_ID]);

    const sessionDel = ownerQueries.find((q) =>
      q.sql.includes("DELETE FROM workout_sessions")
    );
    expect(sessionDel?.params).toEqual([WORKOUT_SESSION_ID, USER_A_ID]);

    expect(mockDelCacheKeys.mock.calls.flat()).toContain(
      `today:${USER_A_ID}:2026-11-23`
    );
    expect(mockDelCacheKeys).toHaveBeenCalledWith(`feed:${COUPLE_A_ID}:p1`);
  });
});
