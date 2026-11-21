import type { NextRequest } from "next/server";
import { z } from "zod";
import { searchExercises } from "@/lib/catalog/exercises";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";

const catalogQuerySchema = z
  .object({
    q: z.string().trim().max(80).optional(),
    muscleGroup: z.string().trim().max(40).optional(),
    page: z.coerce.number().int().min(1).max(1000).optional().default(1),
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  })
  .strict();

export async function GET(req: NextRequest) {
  const authResult = await authenticateRequest(req);
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const sp = new URL(req.url).searchParams;

  const rawQuery: Record<string, string> = {};
  for (const key of ["q", "muscleGroup", "page", "limit"]) {
    const val = sp.get(key);
    if (val !== null && val !== "") {
      rawQuery[key] = val;
    }
  }

  const parsed = catalogQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid catalog search parameters" }, 400),
      auth
    );
  }

  const result = searchExercises(parsed.data);
  return applyRefreshedCookies(jsonNoStore(result, 200), auth);
}
