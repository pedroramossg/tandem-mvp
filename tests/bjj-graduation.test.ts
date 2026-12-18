import { describe, it, expect, vi, beforeEach } from "vitest";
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
  BJJ_BELT_DEFAULTS,
  computeBjjGraduationProgress,
  type BjjGraduationProfile,
} from "../src/lib/workouts/bjj-graduation";
import * as pushQueueModule from "../src/lib/push/queue";
import { runHourlyNotificationCheck } from "../src/lib/push/sweep";
import {
  GET as bjjGet,
  PUT as bjjPut,
} from "../src/app/api/workouts/bjj-graduation/route";
import { POST as bjjPromotePost } from "../src/app/api/workouts/bjj-graduation/promote/route";
import { DELETE as bjjHistoryDelete } from "../src/app/api/workouts/bjj-graduation/history/[id]/route";

describe("BJJ Graduation Engine, API & Notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckRateLimit.mockResolvedValue({ allowed: true, remaining: 59, resetSeconds: 3600 });
  });

  it("matches Gracie Barra scenario and increments classes automatically when BJJ sessions are logged", () => {
    const profile: BjjGraduationProfile = {
      belt: "blue",
      stripes: 1,
      lastPromotionDate: "2026-12-01",
      baselineTotalClasses: 98,
      baselineClassesInDegree: 2,
      minDaysInDegree: 140,
      targetClassesInDegree: 40,
      minClassesPerValidWeek: 2,
      competitionsCount: 0,
      instructorName: "Raiana Franceschetti",
      academyName: "Gracie Barra",
      remindersEnabled: true,
      reminderDays: [1, 3, 5],
      reminderHour: 18,
      reminderMinute: 0,
    };

    // Baseline state on 2026-12-09 (matches user screenshot: 8/140 days, 2/40 classes, 1/20 valid weeks, 98 total)
    const beforeLog = computeBjjGraduationProgress(profile, [], "2026-12-09");
    expect(beforeLog.beltLabel).toBe("Faixa Azul Adulto");
    expect(beforeLog.degreeLabel).toBe("1º grau");
    expect(beforeLog.nextMilestoneLabel).toBe("2º grau");
    expect(beforeLog.daysInCurrentDegree).toBe(8);
    expect(beforeLog.daysRemaining).toBe(132);
    expect(beforeLog.totalClasses).toBe(98);
    expect(beforeLog.classesInCurrentDegree).toBe(2);
    expect(beforeLog.classesRemaining).toBe(38);
    expect(beforeLog.validWeeksCount).toBe(1);
    expect(beforeLog.targetValidWeeks).toBe(20);
    expect(beforeLog.futureBelts.map((b) => b.belt)).toEqual(["purple", "brown", "black"]);
    expect(beforeLog.isReadyForPromotion).toBe(false);

    // After logging 1 BJJ session before promotion (e.g. Nov 20) + 2 sessions in current degree (Dec 08 & Dec 09)
    const afterLog = computeBjjGraduationProgress(
      profile,
      ["2026-11-20", "2026-12-08", "2026-12-09"],
      "2026-12-09"
    );
    expect(afterLog.totalClasses).toBe(101);
    expect(afterLog.loggedClassesInDegree).toBe(2);
    expect(afterLog.classesInCurrentDegree).toBe(4);
    expect(afterLog.classesRemaining).toBe(36);
    expect(afterLog.classesThisWeek).toBe(2);
    expect(afterLog.classesRemainingThisWeek).toBe(0);
    expect(afterLog.lastSessionDate).toBe("2026-12-09");

    // On 4th stripe blue belt, next milestone targets Faixa Roxa Adulto
    const fourStripeBlue = computeBjjGraduationProgress(
      { ...profile, stripes: 4, minDaysInDegree: 10, targetClassesInDegree: 2 },
      ["2026-12-08", "2026-12-09"],
      "2026-12-15"
    );
    expect(fourStripeBlue.nextMilestoneLabel).toBe("Faixa Roxa Adulto");
    expect(fourStripeBlue.nextBelt).toBe("purple");
    expect(fourStripeBlue.isReadyForPromotion).toBe(true);
    expect(BJJ_BELT_DEFAULTS.purple.targetClassesInDegree).toBe(45);
  });

  it("enforces authentication and CSRF on BJJ graduation API endpoints", async () => {
    const unauthGet = await bjjGet(
      new NextRequest("http://localhost:3000/api/workouts/bjj-graduation")
    );
    expect(unauthGet.status).toBe(401);

    const noCsrfPut = await bjjPut(
      new NextRequest("http://localhost:3000/api/workouts/bjj-graduation", {
        method: "PUT",
        body: JSON.stringify({}),
      })
    );
    expect(noCsrfPut.status).toBe(403);

    const noCsrfPromote = await bjjPromotePost(
      new NextRequest("http://localhost:3000/api/workouts/bjj-graduation/promote", {
        method: "POST",
        body: JSON.stringify({}),
      })
    );
    expect(noCsrfPromote.status).toBe(403);

    const noCsrfDelete = await bjjHistoryDelete(
      new NextRequest(
        "http://localhost:3000/api/workouts/bjj-graduation/history/11111111-1111-4111-8111-111111111111",
        { method: "DELETE" }
      ),
      { params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }) }
    );
    expect(noCsrfDelete.status).toBe(403);
  });

  it("enqueues BJJ weekly training reminder when local day & hour match and user has not trained today", async () => {
    const enqueueSpy = vi
      .spyOn(pushQueueModule, "enqueuePushNotification")
      .mockResolvedValue(null);

    // Wednesday 2026-12-09 18:05 SP -> 2026-12-09T21:05:00.000Z
    mockQuery
      .mockResolvedValueOnce({ rows: [] }) // no regular habit users
      .mockResolvedValueOnce({
        rows: [
          {
            user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            timezone: "America/Sao_Paulo",
          },
        ],
      }) // bjj_graduation_profiles query
      .mockResolvedValueOnce({
        rows: [
          {
            belt: "blue",
            stripes: 1,
            last_promotion_date: "2026-12-01",
            baseline_total_classes: 98,
            baseline_classes_in_degree: 2,
            min_days_in_degree: 140,
            target_classes_in_degree: 40,
            min_classes_per_valid_week: 2,
            competitions_count: 0,
            instructor_name: "Raiana",
            academy_name: "Gracie Barra",
            reminders_enabled: true,
            reminder_days: [1, 3, 5],
            reminder_hour: 18,
            reminder_minute: 0,
          },
        ],
      }) // profile
      .mockResolvedValueOnce({ rows: [] }) // history
      .mockResolvedValueOnce({ rows: [{ session_date: "2026-12-07" }] }); // logged Monday, NOT today (Wed Dec 09)

    const summary = await runHourlyNotificationCheck(
      new Date("2026-12-09T21:05:00.000Z")
    );
    expect(summary.bjjRemindersQueued).toBe(1);
    expect(enqueueSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "bjj_graduation_reminder",
        nextMilestoneLabel: "2º grau",
        classesInDegree: 3,
        targetClassesInDegree: 40,
      })
    );

    enqueueSpy.mockRestore();
  });
});

