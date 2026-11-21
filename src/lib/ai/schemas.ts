import { z } from "zod";

export const MAX_PARSE_TEXT_CHARS = 16_000;

export const parseInputSchema = z
  .object({
    rawText: z
      .string()
      .transform((value) => value.replace(/[\u200B-\u200D\uFEFF]/g, "").trim())
      .pipe(z.string().min(1).max(MAX_PARSE_TEXT_CHARS)),
  })
  .strict();

export const mealOptionSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    items: z.array(z.string().trim().min(1).max(500)).min(1).max(40),
    estCalories: z
      .number()
      .int()
      .min(0)
      .max(10_000)
      .nullable()
      .optional()
      .default(null),
    estProteinG: z
      .number()
      .int()
      .min(0)
      .max(1_000)
      .nullable()
      .optional()
      .default(null),
    estCarbsG: z
      .number()
      .int()
      .min(0)
      .max(1_000)
      .nullable()
      .optional()
      .default(null),
    estFatG: z
      .number()
      .int()
      .min(0)
      .max(1_000)
      .nullable()
      .optional()
      .default(null),
  })
  .strict();

export const mealSlotSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    timeHint: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .nullable()
      .optional()
      .default(null),
    dailyLimit: z.number().int().min(1).max(10).optional().default(1),
    options: z.array(mealOptionSchema).min(1).max(20),
  })
  .strict();

export const parsedDietPlanSchema = z
  .object({
    slots: z.array(mealSlotSchema).min(1).max(12),
    dailyWaterGoalMl: z
      .number()
      .int()
      .min(250)
      .max(10_000)
      .optional()
      .default(2000),
    dailyKcalTarget: z
      .number()
      .int()
      .min(500)
      .max(10_000)
      .nullable()
      .optional()
      .default(null),
    weeklyFreeMealsLimit: z
      .number()
      .int()
      .min(0)
      .max(14)
      .optional()
      .default(1),
    freeMealNotes: z
      .array(z.string().trim().min(1).max(300))
      .max(20)
      .optional()
      .default([]),
  })
  .strict();

export const workoutExerciseSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    muscleGroup: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .nullable()
      .optional()
      .default(null),
    targetSets: z.number().int().min(1).max(20).optional().default(3),
    targetReps: z.string().trim().min(1).max(40).optional().default("8-12"),
    restSeconds: z.number().int().min(0).max(600).optional().default(90),
    isOpenSlot: z.boolean().optional().default(false),
    notes: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .nullable()
      .optional()
      .default(null),
  })
  .strict();

export const workoutDaySchema = z
  .object({
    dayOfWeek: z
      .number()
      .int()
      .min(0)
      .max(6)
      .nullable()
      .optional()
      .default(null),
    label: z.string().trim().min(1).max(120),
    focusMuscles: z
      .array(z.string().trim().min(1).max(60))
      .max(15)
      .optional()
      .default([]),
    mirrorsDayIndex: z
      .number()
      .int()
      .min(0)
      .max(13)
      .nullable()
      .optional()
      .default(null),
    exercises: z.array(workoutExerciseSchema).max(30).optional().default([]),
  })
  .strict();

export const parsedWorkoutRoutineSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional().default("Minha Rotina"),
    days: z.array(workoutDaySchema).min(1).max(14),
  })
  .strict()
  .superRefine((routine, ctx) => {
    const dayCount = routine.days.length;
    for (let i = 0; i < dayCount; i += 1) {
      const mirrorIdx = routine.days[i]?.mirrorsDayIndex;
      if (mirrorIdx === null || mirrorIdx === undefined) {
        continue;
      }
      if (mirrorIdx < 0 || mirrorIdx >= dayCount) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["days", i, "mirrorsDayIndex"],
          message: "mirrorsDayIndex references an out-of-range day",
        });
        continue;
      }
      if (mirrorIdx === i) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["days", i, "mirrorsDayIndex"],
          message: "A workout day cannot mirror itself",
        });
        continue;
      }

      const visited = new Set<number>([i]);
      let cursor: number | null | undefined = mirrorIdx;
      while (cursor !== null && cursor !== undefined) {
        if (visited.has(cursor)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["days", i, "mirrorsDayIndex"],
            message: "Workout day mirror chain cannot contain cycles",
          });
          break;
        }
        visited.add(cursor);
        cursor = routine.days[cursor]?.mirrorsDayIndex;
      }
    }
  });

export const onboardingCommitSchema = z
  .object({
    dietPlan: parsedDietPlanSchema.optional(),
    rawDietText: z.string().trim().max(MAX_PARSE_TEXT_CHARS).optional(),
    workoutRoutine: parsedWorkoutRoutineSchema.optional(),
    rawWorkoutText: z.string().trim().max(MAX_PARSE_TEXT_CHARS).optional(),
    dailyWaterGoalMl: z.number().int().min(250).max(10_000).optional(),
    dailyKcalTarget: z.number().int().min(500).max(10_000).nullable().optional(),
  })
  .strict()
  .refine(
    (data) => data.dietPlan !== undefined || data.workoutRoutine !== undefined,
    {
      message: "At least one of dietPlan or workoutRoutine must be provided",
    }
  );

export type ParseInput = z.infer<typeof parseInputSchema>;
export type ParsedMealOption = z.infer<typeof mealOptionSchema>;
export type ParsedMealSlot = z.infer<typeof mealSlotSchema>;
export type ParsedDietPlan = z.infer<typeof parsedDietPlanSchema>;
export type ParsedWorkoutExercise = z.infer<typeof workoutExerciseSchema>;
export type ParsedWorkoutDay = z.infer<typeof workoutDaySchema>;
export type ParsedWorkoutRoutine = z.infer<typeof parsedWorkoutRoutineSchema>;
export type OnboardingCommitInput = z.infer<typeof onboardingCommitSchema>;
