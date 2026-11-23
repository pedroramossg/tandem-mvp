import { z } from "zod";
import { delCacheKeys } from "@/lib/cache/redis";
import { enqueuePushNotification } from "@/lib/push/queue";
import { redactSensitive } from "@/lib/security/logger";
import {
  normalizeAvatarRingColor,
  type AvatarRingColorId,
} from "@/lib/theme/appearance";
import {
  UUID_PATTERN,
  canAccessUpload,
  parseAvatarUploadId,
  parseUploadId,
} from "@/lib/security/magic-bytes";

export const REACTION_TYPES = ["flame", "clap", "heart", "flex"] as const;
export type ReactionType = (typeof REACTION_TYPES)[number];

export const REACTION_LABELS: Record<ReactionType, string> = {
  flame: "Fogo",
  clap: "Palmas",
  heart: "Amei",
  flex: "Força",
};

export const FEED_POST_TYPES = ["meal", "workout", "streak", "chat"] as const;
export type FeedPostType = (typeof FEED_POST_TYPES)[number];

export const CREATABLE_FEED_POST_TYPES = ["chat", "meal", "workout"] as const;
export type CreatableFeedPostType = (typeof CREATABLE_FEED_POST_TYPES)[number];

export const FEED_CACHE_TTL_SECONDS = 30;

const BASE64URL_RE = /^[A-Za-z0-9_-]{8,512}$/;
const SAFE_UPLOAD_MEDIA_RE =
  /^\/api\/uploads\/(?:avatar_)?[0-9a-f-]{36}_[0-9a-f-]{36}\.webp$/i;
const ISO_TIMESTAMP_PRECISION_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3,6})?(?:Z|[+-]\d{2}:\d{2})$/;

const feedTimestampSchema = z
  .string()
  .regex(ISO_TIMESTAMP_PRECISION_RE, "Invalid timestamp precision")
  .datetime({ offset: true })
  .refine((val) => Number.isFinite(Date.parse(val)), "Invalid timestamp");

const feedCursorSchema = z
  .object({
    createdAt: feedTimestampSchema,
    id: z.string().regex(UUID_PATTERN),
  })
  .strict();

export interface FeedCursor {
  createdAt: string;
  id: string;
}

export interface FeedReactionSummary {
  reaction: ReactionType;
  count: number;
  reactedByMe: boolean;
}

export interface FeedCommentItem {
  id: string;
  postId: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  body: string;
  createdAt: string;
}

export interface CachedFeedReactionBucket {
  reaction: ReactionType;
  userIds: string[];
}

export interface CachedFeedPostItem {
  id: string;
  coupleId: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  authorRingColor?: AvatarRingColorId;
  postType: FeedPostType;
  refId: string | null;
  caption: string | null;
  mediaUrl: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  reactionUsers: CachedFeedReactionBucket[];
  comments?: FeedCommentItem[];
}

export interface FeedPostItem {
  id: string;
  coupleId: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  authorRingColor?: AvatarRingColorId;
  postType: FeedPostType;
  refId: string | null;
  caption: string | null;
  mediaUrl: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  reactions: FeedReactionSummary[];
  comments?: FeedCommentItem[];
}

/**
 * Preserves microsecond-precision UTC ISO strings without millisecond truncation.
 */
export function normalizeFeedTimestamp(value: string | Date): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  const trimmed = String(value).trim();
  if (feedTimestampSchema.safeParse(trimmed).success) {
    return trimmed;
  }
  return new Date(trimmed).toISOString();
}

/**
 * Encodes a `(createdAt, id)` keyset pagination cursor as base64url JSON,
 * preserving sub-millisecond microsecond precision when present.
 */
export function encodeFeedCursor(createdAtIso: string, id: string): string {
  const trimmedIso = typeof createdAtIso === "string" ? createdAtIso.trim() : "";
  if (
    !feedTimestampSchema.safeParse(trimmedIso).success ||
    !UUID_PATTERN.test(id)
  ) {
    throw new Error("INVALID_FEED_CURSOR_INPUT");
  }

  const payload = JSON.stringify({
    createdAt: trimmedIso,
    id: id.toLowerCase(),
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

/**
 * Decodes and strictly validates a keyset feed cursor, returning `null` if tampered or malformed.
 */
export function decodeFeedCursor(cursor: string): FeedCursor | null {
  if (typeof cursor !== "string" || !BASE64URL_RE.test(cursor)) {
    return null;
  }

  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsedJson: unknown = JSON.parse(raw);
    const validated = feedCursorSchema.safeParse(parsedJson);
    if (!validated.success) {
      return null;
    }

    return {
      createdAt: validated.data.createdAt,
      id: validated.data.id.toLowerCase(),
    };
  } catch {
    return null;
  }
}

/**
 * Enforces couple-level tenancy isolation, throwing `FORBIDDEN_COUPLE_SCOPE` on mismatch.
 */
export function assertSameCouple(
  expectedCoupleId: string | null | undefined,
  actualCoupleId: string | null | undefined
): void {
  if (!canAccessUpload(expectedCoupleId, actualCoupleId)) {
    throw new Error("FORBIDDEN_COUPLE_SCOPE");
  }
}

/**
 * Allows only local authenticated upload proxy WebP paths (couple media or user avatars),
 * stripping any external/tracker/XSS URLs.
 */
export function sanitizeMediaUrl(
  url: string | null | undefined
): string | null {
  if (typeof url !== "string") {
    return null;
  }
  const trimmed = url.trim();
  if (!trimmed || !SAFE_UPLOAD_MEDIA_RE.test(trimmed)) {
    return null;
  }
  const rawId = trimmed.slice("/api/uploads/".length);
  const parsed = parseUploadId(rawId) ?? parseAvatarUploadId(rawId);
  if (!parsed) {
    return null;
  }
  return `/api/uploads/${parsed.id}`;
}

/**
 * Escapes `%`, `_`, and `\` for safe parameterized PostgreSQL `ILIKE ... ESCAPE '\'` queries.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * Returns the Redis cache key for unfiltered page 1 of a couple's social feed.
 */
export function getFeedCacheKey(coupleId: string): string {
  return `feed:${coupleId}:p1`;
}

/**
 * Best-effort invalidation of the couple's page-1 feed cache without failing mutations.
 */
export async function safeInvalidateFeedCache(coupleId: string): Promise<void> {
  if (!coupleId) return;
  try {
    await delCacheKeys(getFeedCacheKey(coupleId));
  } catch (err) {
    console.warn(
      JSON.stringify(
        redactSensitive({
          type: "feed_cache_invalidation_error",
          coupleId,
          error: err,
        })
      )
    );
  }
}

/**
 * Best-effort enqueueing of a partner `"feed_post"` push notification without failing mutations.
 */
export async function safeEnqueueFeedPostPush(params: {
  partnerId: string | null | undefined;
  coupleId: string;
  postId: string;
  authorId: string;
  authorName: string;
  postType: FeedPostType;
  preview?: string | null;
}): Promise<void> {
  if (!params.partnerId) return;
  try {
    await enqueuePushNotification({
      type: "feed_post",
      userId: params.partnerId,
      coupleId: params.coupleId,
      postId: params.postId,
      authorId: params.authorId,
      authorName: params.authorName,
      postType: params.postType,
      preview: params.preview,
    });
  } catch (pushErr) {
    console.warn(
      JSON.stringify(
        redactSensitive({
          type: "feed_post_push_enqueue_error",
          postId: params.postId,
          postType: params.postType,
          error: pushErr,
        })
      )
    );
  }
}

/**
 * Best-effort enqueueing of a partner `"feed_comment"` push notification without failing mutations.
 */
export async function safeEnqueueCommentPush(params: {
  partnerId: string | null | undefined;
  coupleId: string;
  postId: string;
  authorId: string;
  authorName: string;
  commentPreview: string;
}): Promise<void> {
  if (!params.partnerId) return;
  try {
    await enqueuePushNotification({
      type: "feed_comment",
      userId: params.partnerId,
      coupleId: params.coupleId,
      postId: params.postId,
      authorId: params.authorId,
      authorName: params.authorName,
      commentPreview: params.commentPreview,
    });
  } catch (pushErr) {
    console.warn(
      JSON.stringify(
        redactSensitive({
          type: "feed_comment_push_enqueue_error",
          postId: params.postId,
          error: pushErr,
        })
      )
    );
  }
}

/**
 * Best-effort enqueueing of a partner `"feed_reaction"` push notification without failing mutations.
 */
export async function safeEnqueueReactionPush(params: {
  partnerId: string | null | undefined;
  coupleId: string;
  postId: string;
  actorId: string;
  actorName: string;
  reactionLabel: string;
}): Promise<void> {
  if (!params.partnerId) return;
  try {
    await enqueuePushNotification({
      type: "feed_reaction",
      userId: params.partnerId,
      coupleId: params.coupleId,
      postId: params.postId,
      actorId: params.actorId,
      actorName: params.actorName,
      reactionLabel: params.reactionLabel,
    });
  } catch (pushErr) {
    console.warn(
      JSON.stringify(
        redactSensitive({
          type: "feed_reaction_push_enqueue_error",
          postId: params.postId,
          error: pushErr,
        })
      )
    );
  }
}

/**
 * Groups raw reaction rows into ordered `CachedFeedReactionBucket[]` entries.
 */
export function groupReactionBuckets(
  rows: Array<{ reaction: string; userId: string }>
): CachedFeedReactionBucket[] {
  const byType = new Map<ReactionType, Set<string>>();
  for (const row of rows) {
    if (!(REACTION_TYPES as readonly string[]).includes(row.reaction)) {
      continue;
    }
    const reactionType = row.reaction as ReactionType;
    let users = byType.get(reactionType);
    if (!users) {
      users = new Set<string>();
      byType.set(reactionType, users);
    }
    users.add(row.userId);
  }

  const buckets: CachedFeedReactionBucket[] = [];
  for (const reactionType of REACTION_TYPES) {
    const users = byType.get(reactionType);
    if (users && users.size > 0) {
      buckets.push({
        reaction: reactionType,
        userIds: Array.from(users),
      });
    }
  }
  return buckets;
}

/**
 * Maps cached reaction buckets into viewer-scoped `{ reaction, count, reactedByMe }`.
 */
export function toViewerReactions(
  buckets: CachedFeedReactionBucket[],
  viewerUserId: string
): FeedReactionSummary[] {
  return buckets.map((bucket) => ({
    reaction: bucket.reaction,
    count: bucket.userIds.length,
    reactedByMe: bucket.userIds.includes(viewerUserId),
  }));
}

/**
 * Projects a cached feed item into a viewer-scoped feed post response item.
 */
export function toViewerFeedPost(
  cached: CachedFeedPostItem,
  viewerUserId: string
): FeedPostItem {
  return {
    id: cached.id,
    coupleId: cached.coupleId,
    authorId: cached.authorId,
    authorName: cached.authorName,
    authorAvatarUrl: sanitizeMediaUrl(cached.authorAvatarUrl),
    authorRingColor: normalizeAvatarRingColor(
      cached.authorRingColor,
      cached.authorId === viewerUserId ? "mint" : "violet"
    ),
    postType: cached.postType,
    refId: cached.refId,
    caption: cached.caption,
    mediaUrl: sanitizeMediaUrl(cached.mediaUrl),
    metadata: cached.metadata,
    createdAt: cached.createdAt,
    reactions: toViewerReactions(cached.reactionUsers, viewerUserId),
    comments: (cached.comments ?? []).map((c) => ({
      ...c,
      authorAvatarUrl: sanitizeMediaUrl(c.authorAvatarUrl),
    })),
  };
}
