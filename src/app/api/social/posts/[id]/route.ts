import type { NextRequest } from "next/server";
import { z } from "zod";
import { checkRateLimit } from "@/lib/cache/redis";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { csrfForbiddenResponse, verifyCsrf } from "@/lib/security/csrf";
import { redactSensitive, writeAuditLog } from "@/lib/security/logger";
import { getRequestSignals } from "@/lib/security/session";
import { computeOptionMacros } from "@/lib/diet/macro-analyzer";
import { safeInvalidateFeedCache } from "@/lib/social/feed-helpers";
import type { FeedPostType } from "@/lib/social/feed-helpers";
import {
  normalizeWorkoutModality,
  parseSessionDetails,
} from "@/lib/workouts/modalities";

const postIdSchema = z.string().uuid();

interface ExistingFeedPostRow {
  id: string;
  couple_id: string;
  author_id: string;
}

interface FeedPostDetailRow {
  id: string;
  couple_id: string;
  author_id: string;
  post_type: FeedPostType;
  ref_id: string | null;
  caption: string | null;
  media_url: string | null;
  metadata_json: Record<string, unknown> | null;
}

interface MealDetailRow {
  id: string;
  custom_title: string | null;
  is_free_meal: boolean;
  slot_name: string | null;
  option_title: string | null;
  items_json: unknown;
  est_calories: number | null;
  est_protein_g: number | null;
  est_carbs_g: number | null;
  est_fat_g: number | null;
}

interface WorkoutSessionDetailRow {
  id: string;
  title: string;
  modality: string | null;
  details_json: unknown;
  duration_seconds: number | null;
  total_volume_kg: string | number;
  notes: string | null;
}

interface WorkoutSetDetailRow {
  exercise_name: string;
  weight_kg: string | number;
  reps: number;
  completed: boolean;
}

interface DeletedFeedPostRow {
  id: string;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const authResult = await authenticateRequest(req, { requirePaired: true });
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const coupleId = auth.coupleId;
  if (!coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const { id } = await context.params;
  const parsedId = postIdSchema.safeParse(id);
  if (!parsedId.success) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid post id" }, 400),
      auth
    );
  }
  const postId = parsedId.data;
  const signals = getRequestSignals(req);

  try {
    const postRes = await query<FeedPostDetailRow>(
      `
      SELECT
        fp.id,
        fp.couple_id,
        fp.author_id,
        fp.post_type,
        fp.ref_id,
        fp.caption,
        fp.media_url,
        fp.metadata_json
      FROM feed_posts fp
      WHERE fp.id = $1
      LIMIT 1
      `,
      [postId]
    );

    const existing = postRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Post not found" }, 404),
        auth
      );
    }

    if (existing.couple_id !== coupleId) {
      await writeAuditLog({
        actorUserId: auth.userId,
        action: "social.post.get_forbidden",
        target: `feed_post:${postId}`,
        ipHash: signals.ipHash,
        metadata: {
          coupleId,
          postCoupleId: existing.couple_id,
        },
      });
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden" }, 403),
        auth
      );
    }

    const meta =
      existing.metadata_json && typeof existing.metadata_json === "object"
        ? existing.metadata_json
        : {};

    if (existing.post_type === "meal") {
      const metaMacros =
        typeof meta.calories === "number" &&
        typeof meta.proteinG === "number" &&
        typeof meta.carbsG === "number" &&
        typeof meta.fatG === "number"
          ? {
              calories: meta.calories,
              proteinG: meta.proteinG,
              carbsG: meta.carbsG,
              fatG: meta.fatG,
            }
          : null;

      if (existing.ref_id) {
        const mealRes = await query<MealDetailRow>(
          `
          SELECT
            ml.id,
            ml.custom_title,
            ml.is_free_meal,
            ms.name AS slot_name,
            mo.title AS option_title,
            mo.items_json,
            mo.est_calories,
            mo.est_protein_g,
            mo.est_carbs_g,
            mo.est_fat_g
          FROM meal_logs ml
          LEFT JOIN meal_options mo ON mo.id = ml.option_id
          LEFT JOIN meal_slots ms ON ms.id = ml.slot_id
          WHERE ml.id = $1 AND ml.couple_id = $2
          LIMIT 1
          `,
          [existing.ref_id, coupleId]
        );
        const mealRow = mealRes.rows[0];
        if (mealRow) {
          const items = Array.isArray(mealRow.items_json)
            ? mealRow.items_json.map((x) => String(x))
            : Array.isArray(meta.items)
              ? meta.items.map((x) => String(x))
              : [];
          const mealTitle =
            mealRow.custom_title ??
            mealRow.option_title ??
            (typeof meta.mealTitle === "string" ? meta.mealTitle : null) ??
            (mealRow.is_free_meal
              ? "Refeição Livre"
              : mealRow.slot_name ?? "Refeição");
          const computed =
            mealRow.option_title ||
            items.length > 0 ||
            typeof mealRow.est_calories === "number"
              ? computeOptionMacros({
                  title: mealRow.option_title ?? mealTitle,
                  items,
                  estCalories: mealRow.est_calories,
                  estProteinG: mealRow.est_protein_g,
                  estCarbsG: mealRow.est_carbs_g,
                  estFatG: mealRow.est_fat_g,
                })
              : null;
          const macros =
            metaMacros ??
            (computed
              ? {
                  calories: computed.calories,
                  proteinG: computed.proteinG,
                  carbsG: computed.carbsG,
                  fatG: computed.fatG,
                }
              : null);

          return applyRefreshedCookies(
            jsonNoStore(
              {
                id: existing.id,
                postType: "meal",
                mealTitle,
                slotName: mealRow.slot_name ?? null,
                items,
                macros,
                metadata: existing.metadata_json,
              },
              200
            ),
            auth
          );
        }
      }

      return applyRefreshedCookies(
        jsonNoStore(
          {
            id: existing.id,
            postType: "meal",
            mealTitle:
              typeof meta.mealTitle === "string" ? meta.mealTitle : null,
            slotName: null,
            items: Array.isArray(meta.items)
              ? meta.items.map((x) => String(x))
              : [],
            macros: metaMacros,
            metadata: existing.metadata_json,
          },
          200
        ),
        auth
      );
    }

    if (existing.post_type === "workout") {
      if (existing.ref_id) {
        const wsRes = await query<WorkoutSessionDetailRow>(
          `
          SELECT
            ws.id,
            ws.title,
            ws.modality,
            ws.details_json,
            ws.duration_seconds,
            ws.total_volume_kg,
            ws.notes
          FROM workout_sessions ws
          WHERE ws.id = $1 AND ws.couple_id = $2
          LIMIT 1
          `,
          [existing.ref_id, coupleId]
        );
        const wsRow = wsRes.rows[0];
        if (wsRow) {
          const setsRes = await query<WorkoutSetDetailRow>(
            `
            SELECT
              exercise_name,
              weight_kg,
              reps,
              completed
            FROM workout_sets
            WHERE session_id = $1
            ORDER BY exercise_name ASC, set_number ASC
            `,
            [existing.ref_id]
          );

          const exercisesMap = new Map<
            string,
            {
              name: string;
              setsCount: number;
              bestWeightKg: number;
              totalReps: number;
            }
          >();
          for (const s of setsRes.rows) {
            if (!s.completed) continue;
            const trimmedName = s.exercise_name.trim();
            if (!trimmedName) continue;
            const key = trimmedName.toLowerCase();
            const existingEx = exercisesMap.get(key);
            const weightNum = Number(s.weight_kg);
            const weight =
              Number.isFinite(weightNum) && weightNum > 0 ? weightNum : 0;
            const repsNum = Number(s.reps);
            const reps = Number.isFinite(repsNum) && repsNum > 0 ? repsNum : 0;
            if (existingEx) {
              existingEx.setsCount += 1;
              if (weight > existingEx.bestWeightKg) {
                existingEx.bestWeightKg = weight;
              }
              existingEx.totalReps += reps;
            } else if (exercisesMap.size < 25) {
              exercisesMap.set(key, {
                name: trimmedName,
                setsCount: 1,
                bestWeightKg: weight,
                totalReps: reps,
              });
            }
          }

          const modality = normalizeWorkoutModality(wsRow.modality);
          const details = parseSessionDetails(modality, wsRow.details_json);

          return applyRefreshedCookies(
            jsonNoStore(
              {
                id: existing.id,
                postType: "workout",
                title: wsRow.title,
                modality,
                details,
                durationSeconds: wsRow.duration_seconds,
                totalVolumeKg: Number(wsRow.total_volume_kg) || 0,
                notes: wsRow.notes,
                exercises: Array.from(exercisesMap.values()),
                metadata: existing.metadata_json,
              },
              200
            ),
            auth
          );
        }
      }

      const fallbackModality = normalizeWorkoutModality(meta.modality);
      return applyRefreshedCookies(
        jsonNoStore(
          {
            id: existing.id,
            postType: "workout",
            title: typeof meta.title === "string" ? meta.title : null,
            modality: fallbackModality,
            details: parseSessionDetails(fallbackModality, meta.details),
            durationSeconds:
              typeof meta.durationSeconds === "number"
                ? meta.durationSeconds
                : null,
            totalVolumeKg:
              typeof meta.totalVolumeKg === "number" ? meta.totalVolumeKg : 0,
            notes: typeof meta.notes === "string" ? meta.notes : null,
            exercises: Array.isArray(meta.exercises) ? meta.exercises : [],
            metadata: existing.metadata_json,
          },
          200
        ),
        auth
      );
    }

    return applyRefreshedCookies(
      jsonNoStore(
        {
          id: existing.id,
          postType: existing.post_type,
          metadata: existing.metadata_json,
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_post_get_error",
          coupleId,
          postId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load post" }, 500),
      auth
    );
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  if (!verifyCsrf(req)) {
    return csrfForbiddenResponse();
  }

  const authResult = await authenticateRequest(req, { requirePaired: true });
  if (!authResult.ok) {
    return authResult.response;
  }

  const auth = authResult.auth;
  const coupleId = auth.coupleId;
  if (!coupleId) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Couple pairing required" }, 403),
      auth
    );
  }

  const { id } = await context.params;
  const parsedId = postIdSchema.safeParse(id);
  if (!parsedId.success) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid post id" }, 400),
      auth
    );
  }
  const postId = parsedId.data;
  const signals = getRequestSignals(req);

  let rl: Awaited<ReturnType<typeof checkRateLimit>>;
  try {
    rl = await checkRateLimit(`rl:social:post:del:${auth.userId}`, 60, 900);
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_post_delete_ratelimit_error",
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Service temporarily unavailable" }, 503),
      auth
    );
  }

  if (!rl.allowed) {
    return applyRefreshedCookies(
      jsonNoStore(
        { error: "Too many post deletions, please wait" },
        429,
        { "Retry-After": String(Math.max(1, rl.resetInSeconds)) }
      ),
      auth
    );
  }

  try {
    const existingRes = await query<ExistingFeedPostRow>(
      `
      SELECT id, couple_id, author_id
      FROM feed_posts
      WHERE id = $1
      LIMIT 1
      `,
      [postId]
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Post not found" }, 404),
        auth
      );
    }

    if (existing.couple_id !== coupleId || existing.author_id !== auth.userId) {
      await writeAuditLog({
        actorUserId: auth.userId,
        action: "social.post.delete_forbidden",
        target: `feed_post:${postId}`,
        ipHash: signals.ipHash,
        metadata: {
          coupleId,
          postCoupleId: existing.couple_id,
        },
      });
      return applyRefreshedCookies(
        jsonNoStore({ error: "Forbidden" }, 403),
        auth
      );
    }

    const deleteRes = await query<DeletedFeedPostRow>(
      `
      DELETE FROM feed_posts
      WHERE id = $1 AND couple_id = $2 AND author_id = $3
      RETURNING id
      `,
      [postId, coupleId, auth.userId]
    );

    const deletedId = deleteRes.rows[0]?.id;
    if (!deletedId) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Post not found" }, 404),
        auth
      );
    }

    await safeInvalidateFeedCache(coupleId);

    await writeAuditLog({
      actorUserId: auth.userId,
      action: "social.post.deleted",
      target: `feed_post:${deletedId}`,
      ipHash: signals.ipHash,
      metadata: {
        coupleId,
      },
    });

    return applyRefreshedCookies(
      jsonNoStore({ deleted: true, id: deletedId }, 200),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_post_delete_error",
          coupleId,
          postId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to delete post" }, 500),
      auth
    );
  }
}
