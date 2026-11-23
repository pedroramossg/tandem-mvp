import type { NextRequest } from "next/server";
import { z } from "zod";
import { getCachedJson, setCachedJson } from "@/lib/cache/redis";
import { query } from "@/lib/db/pool";
import {
  applyRefreshedCookies,
  authenticateRequest,
  jsonNoStore,
} from "@/lib/security/auth-guard";
import { redactSensitive } from "@/lib/security/logger";
import {
  FEED_CACHE_TTL_SECONDS,
  decodeFeedCursor,
  encodeFeedCursor,
  escapeLikePattern,
  getFeedCacheKey,
  groupReactionBuckets,
  normalizeFeedTimestamp,
  sanitizeMediaUrl,
  toViewerFeedPost,
  type CachedFeedPostItem,
  type FeedCommentItem,
  type FeedPostType,
} from "@/lib/social/feed-helpers";
import { normalizeAvatarRingColor } from "@/lib/theme/appearance";

const feedQuerySchema = z
  .object({
    cursor: z.string().trim().min(1).max(512).optional(),
    limit: z.coerce.number().int().min(1).max(30).optional().default(20),
    q: z.string().trim().max(100).optional(),
  })
  .strict();

interface CachedFeedPage {
  items: CachedFeedPostItem[];
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

interface FeedPostRow {
  id: string;
  couple_id: string;
  author_id: string;
  post_type: FeedPostType;
  ref_id: string | null;
  caption: string | null;
  media_url: string | null;
  metadata_json: Record<string, unknown> | null;
  created_at?: string | Date;
  created_at_iso?: string | null;
  author_display_name: string;
  author_avatar_url: string | null;
  author_avatar_ring_color?: string | null;
}

interface FeedReactionRow {
  post_id: string;
  user_id: string;
  reaction: string;
}

interface FeedCommentRow {
  id: string;
  post_id: string;
  user_id: string;
  body: string;
  created_at?: string | Date;
  created_at_iso?: string | null;
  author_display_name: string;
  author_avatar_url: string | null;
  author_avatar_ring_color?: string | null;
}

export async function GET(req: NextRequest) {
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

  const sp = new URL(req.url).searchParams;
  const rawQuery: Record<string, string> = {};
  for (const key of ["cursor", "limit", "q"]) {
    const val = sp.get(key);
    if (val !== null && val !== "") {
      rawQuery[key] = val;
    }
  }

  const parsedQuery = feedQuerySchema.safeParse(rawQuery);
  if (!parsedQuery.success) {
    return applyRefreshedCookies(
      jsonNoStore({ error: "Invalid feed query parameters" }, 400),
      auth
    );
  }

  const { cursor, limit } = parsedQuery.data;
  const searchTerm = parsedQuery.data.q?.trim() || null;

  let decodedCursor: { createdAt: string; id: string } | null = null;
  if (cursor) {
    decodedCursor = decodeFeedCursor(cursor);
    if (!decodedCursor) {
      return applyRefreshedCookies(
        jsonNoStore({ error: "Invalid feed cursor" }, 400),
        auth
      );
    }
  }

  const isDefaultPageOne = !decodedCursor && !searchTerm && limit === 20;
  const cacheKey = getFeedCacheKey(coupleId);

  if (isDefaultPageOne) {
    try {
      const cached = await getCachedJson<CachedFeedPage>(cacheKey);
      if (cached && cached.limit === limit && Array.isArray(cached.items)) {
        return applyRefreshedCookies(
          jsonNoStore(
            {
              items: cached.items.map((item) =>
                toViewerFeedPost(item, auth.userId)
              ),
              nextCursor: cached.nextCursor,
              hasMore: cached.hasMore,
            },
            200
          ),
          auth
        );
      }
    } catch (cacheErr) {
      console.warn(
        JSON.stringify(
          redactSensitive({
            type: "feed_cache_read_error",
            coupleId,
            error: cacheErr,
          })
        )
      );
    }
  }

  try {
    const likePattern = searchTerm
      ? `%${escapeLikePattern(searchTerm)}%`
      : null;

    const postsRes = await query<FeedPostRow>(
      `
      SELECT
        fp.id,
        fp.couple_id,
        fp.author_id,
        fp.post_type,
        fp.ref_id,
        fp.caption,
        fp.media_url,
        fp.metadata_json,
        to_char(fp.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
        u.display_name AS author_display_name,
        u.avatar_url AS author_avatar_url,
        u.avatar_ring_color AS author_avatar_ring_color
      FROM feed_posts fp
      INNER JOIN users u ON u.id = fp.author_id
      WHERE fp.couple_id = $1
        AND (
          $2::timestamptz IS NULL
          OR (fp.created_at, fp.id) < ($2::timestamptz, $3::uuid)
        )
        AND (
          $4::text IS NULL
          OR fp.caption ILIKE $4 ESCAPE '\\'
          OR u.display_name ILIKE $4 ESCAPE '\\'
        )
      ORDER BY fp.created_at DESC, fp.id DESC
      LIMIT $5
      `,
      [
        coupleId,
        decodedCursor?.createdAt ?? null,
        decodedCursor?.id ?? null,
        likePattern,
        limit + 1,
      ]
    );

    const hasMore = postsRes.rows.length > limit;
    const pageRows = hasMore
      ? postsRes.rows.slice(0, limit)
      : postsRes.rows;

    const postIds = pageRows.map((row) => row.id);
    const reactionsByPostId = new Map<
      string,
      Array<{ reaction: string; userId: string }>
    >();
    const commentsByPostId = new Map<string, FeedCommentItem[]>();

    if (postIds.length > 0) {
      // Single batch query per relation for all page reactions & comments (zero N+1)
      const [reactionsRes, commentsRes] = await Promise.all([
        query<FeedReactionRow>(
          `
          SELECT
            pr.post_id,
            pr.user_id,
            pr.reaction
          FROM post_reactions pr
          INNER JOIN feed_posts fp ON fp.id = pr.post_id
          WHERE pr.post_id = ANY($1::uuid[])
            AND fp.couple_id = $2
          ORDER BY pr.created_at ASC
          `,
          [postIds, coupleId]
        ),
        query<FeedCommentRow>(
          `
          SELECT
            pc.id,
            pc.post_id,
            pc.user_id,
            pc.body,
            to_char(pc.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso,
            pc.created_at,
            u.display_name AS author_display_name,
            u.avatar_url AS author_avatar_url
          FROM post_comments pc
          INNER JOIN users u ON u.id = pc.user_id
          WHERE pc.post_id = ANY($1::uuid[])
            AND pc.couple_id = $2
          ORDER BY pc.created_at ASC
          `,
          [postIds, coupleId]
        ),
      ]);

      for (const r of reactionsRes.rows ?? []) {
        let list = reactionsByPostId.get(r.post_id);
        if (!list) {
          list = [];
          reactionsByPostId.set(r.post_id, list);
        }
        list.push({ reaction: r.reaction, userId: r.user_id });
      }

      for (const c of commentsRes?.rows ?? []) {
        let list = commentsByPostId.get(c.post_id);
        if (!list) {
          list = [];
          commentsByPostId.set(c.post_id, list);
        }
        list.push({
          id: c.id,
          postId: c.post_id,
          authorId: c.user_id,
          authorName: c.author_display_name,
          authorAvatarUrl: sanitizeMediaUrl(c.author_avatar_url),
          body: c.body,
          createdAt: normalizeFeedTimestamp(
            c.created_at_iso ?? c.created_at ?? new Date()
          ),
        });
      }
    }

    const cachedItems: CachedFeedPostItem[] = pageRows.map((row) => ({
      id: row.id,
      coupleId: row.couple_id,
      authorId: row.author_id,
      authorName: row.author_display_name,
      authorAvatarUrl: sanitizeMediaUrl(row.author_avatar_url),
      ...(row.author_avatar_ring_color != null
        ? {
            authorRingColor: normalizeAvatarRingColor(
              row.author_avatar_ring_color
            ),
          }
        : {}),
      postType: row.post_type,
      refId: row.ref_id,
      caption: row.caption ?? null,
      mediaUrl: sanitizeMediaUrl(row.media_url),
      metadata:
        row.metadata_json &&
        typeof row.metadata_json === "object" &&
        !Array.isArray(row.metadata_json)
          ? row.metadata_json
          : {},
      createdAt: normalizeFeedTimestamp(row.created_at_iso ?? row.created_at ?? new Date()),
      reactionUsers: groupReactionBuckets(reactionsByPostId.get(row.id) ?? []),
      comments: commentsByPostId.get(row.id) ?? [],
    }));

    const lastItem = cachedItems[cachedItems.length - 1];
    const nextCursor =
      hasMore && lastItem
        ? encodeFeedCursor(lastItem.createdAt, lastItem.id)
        : null;

    if (isDefaultPageOne) {
      try {
        await setCachedJson(
          cacheKey,
          {
            items: cachedItems,
            nextCursor,
            hasMore,
            limit,
          } satisfies CachedFeedPage,
          FEED_CACHE_TTL_SECONDS
        );
      } catch (cacheWriteErr) {
        console.warn(
          JSON.stringify(
            redactSensitive({
              type: "feed_cache_write_error",
              coupleId,
              error: cacheWriteErr,
            })
          )
        );
      }
    }

    return applyRefreshedCookies(
      jsonNoStore(
        {
          items: cachedItems.map((item) => toViewerFeedPost(item, auth.userId)),
          nextCursor,
          hasMore,
        },
        200
      ),
      auth
    );
  } catch (err) {
    console.error(
      JSON.stringify(
        redactSensitive({
          type: "social_feed_get_error",
          coupleId,
          error: err,
        })
      )
    );
    return applyRefreshedCookies(
      jsonNoStore({ error: "Failed to load social feed" }, 500),
      auth
    );
  }
}
