import { z } from "zod";

export const vitalsPayloadSchema = z
  .object({
    name: z.enum(["CLS", "FCP", "FID", "INP", "LCP", "TTFB"]),
    value: z.number().finite().nonnegative().max(300_000),
    rating: z.enum(["good", "needs-improvement", "poor"]).optional(),
    id: z.string().trim().min(1).max(128).optional(),
    path: z.string().trim().min(1).max(256).startsWith("/"),
    navigationType: z
      .enum([
        "navigate",
        "reload",
        "back-forward",
        "back-forward-cache",
        "prerender",
      ])
      .optional(),
  })
  .strict();

export type VitalsPayload = z.infer<typeof vitalsPayloadSchema>;
