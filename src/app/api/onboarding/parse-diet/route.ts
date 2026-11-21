import type { NextRequest } from "next/server";
import {
  handleOnboardingParseRoute,
  streamDietParse,
} from "@/lib/ai/gemini-parser";

export async function POST(req: NextRequest) {
  return handleOnboardingParseRoute(req, {
    kind: "diet",
    rateLimitPrefix: "rl:onboarding:parse_diet",
    streamFn: streamDietParse,
  });
}
