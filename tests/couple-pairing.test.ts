import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

process.env.SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.PUBLIC_REGISTRATION_ENABLED = "true";

const mockQuery = vi.fn();
const mockWithTransaction = vi.fn();

vi.mock("@/lib/db/pool", () => ({
  query: (...args: unknown[]) => mockQuery(...args),
  withTransaction: (...args: unknown[]) => mockWithTransaction(...args),
}));

vi.mock("@/lib/cache/redis", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 10, resetInSeconds: 60 }),
  delCacheKeys: async () => undefined,
  getCachedJson: async () => null,
  setCachedJson: async () => undefined,
}));

import { POST as pairPost } from "../src/app/api/couple/pair/route";
import { getRequestSignals, sha256Hex, signAccessToken } from "../src/lib/security/session";

const ME = "11111111-1111-4111-8111-111111111111";
const PARTNER = "22222222-2222-4222-8222-222222222222";
const CODE = "ABCDEF0123456789";

interface Scenario {
  ownPartnerB?: string | null;
  hasSharedContent?: boolean;
  target?: { id: string; partner_a_id: string; partner_b_id: string | null } | null;
}

async function join({
  ownPartnerB = null,
  hasSharedContent = false,
  target = { id: "target", partner_a_id: PARTNER, partner_b_id: null },
}: Scenario = {}) {
  const writes: string[] = [];
  mockWithTransaction.mockImplementation(async (fn) =>
    fn({
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes("has_shared_content")) {
          return { rows: [{ has_shared_content: hasSharedContent }] };
        }
        if (sql.includes("WHERE partner_a_id = $1 OR partner_b_id = $1")) {
          return { rows: [{ id: "own-invite", partner_a_id: ME, partner_b_id: ownPartnerB }] };
        }
        if (sql.includes("invite_code_hash = $1") && sql.includes("SELECT")) {
          return { rows: target ? [{ ...target, invite_code_hash: sha256Hex(CODE) }] : [] };
        }
        if (sql.includes("DELETE FROM couples")) {
          writes.push(`delete:${params[0]}`);
        }
        if (sql.includes("SET partner_b_id = $1")) {
          writes.push(`join:${params[1]}`);
          return { rows: [{ id: "target", partner_a_id: PARTNER, partner_b_id: ME }] };
        }
        return { rows: [] };
      },
    })
  );
  const res = await pairPost(
    new NextRequest("http://localhost:3000/api/couple/pair", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${signAccessToken({ userId: ME, coupleId: "own-invite", sessionId: "s" })}`,
        "User-Agent": "vitest",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "join", inviteCode: CODE }),
    })
  );
  return { res, writes };
}

beforeEach(() => {
  vi.clearAllMocks();
  const signals = getRequestSignals(
    new Request("http://localhost:3000", { headers: { "User-Agent": "vitest" } })
  );
  mockQuery.mockResolvedValue({
    rows: [
      {
        id: "s",
        user_id: ME,
        ip_hash: signals.ipHash,
        user_agent_hash: signals.userAgentHash,
        expires_at: new Date(Date.now() + 60_000),
        revoked_at: null,
        couple_id: "own-invite",
      },
    ],
  });
});

describe("Joining a couple while holding an own pending invite", () => {
  it("discards the pending invite before joining", async () => {
    const { res, writes } = await join();
    expect(res.status).toBe(200);
    expect((await res.json()).coupleId).toBe("target");
    expect(writes).toEqual(["delete:own-invite", "join:target"]);
  });

  it("keeps the pending invite when the code is invalid", async () => {
    const { res, writes } = await join({ target: null });
    expect(res.status).toBe(403);
    expect(writes).toEqual([]);
  });

  it("keeps the pending invite when the code is the caller's own", async () => {
    const { res, writes } = await join({
      target: { id: "own-invite", partner_a_id: ME, partner_b_id: null },
    });
    expect(res.status).toBe(400);
    expect(writes).toEqual([]);
  });

  it("refuses instead of deleting feed posts or couple workouts", async () => {
    const { res, writes } = await join({ hasSharedContent: true });
    expect(res.status).toBe(409);
    expect(writes).toEqual([]);
  });

  it("still refuses when the caller is already paired", async () => {
    const { res, writes } = await join({ ownPartnerB: "33333333-3333-4333-8333-333333333333" });
    expect(res.status).toBe(409);
    expect(writes).toEqual([]);
  });
});
