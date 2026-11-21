import type { NextRequest } from "next/server";
import {
  handleOnboardingParseRoute,
  streamWorkoutParse,
} from "@/lib/ai/gemini-parser";

export async function POST(req: NextRequest) {
  return handleOnboardingParseRoute(req, {
    kind: "workout",
    rateLimitPrefix: "rl:onboarding:parse_workout",
    streamFn: streamWorkoutParse,
  });
}
