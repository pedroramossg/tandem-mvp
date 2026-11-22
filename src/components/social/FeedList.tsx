"use client";

import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, type AppIconName } from "@/components/ui/AppIcon";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { triggerHaptic } from "@/lib/haptics";
import type {
  FeedPostClientItem,
  FeedPostType,
  ReactionType,
} from "@/lib/types/app";

const REACTION_CHOICES: ReadonlyArray<{
  type: ReactionType;
  label: string;
  icon: AppIconName;
}> = [
  { type: "flame", label: "Fogo", icon: "flame" },
  { type: "clap", label: "Palmas", icon: "clap" },
  { type: "heart", label: "Amei", icon: "heart" },
  { type: "flex", label: "Força", icon: "flex" },
];

const POST_TYPE_LABELS: Record<FeedPostType, { label: string; icon: AppIconName }> = {
  meal: { label: "Refeição", icon: "utensils" },
  workout: { label: "Treino", icon: "dumbbell" },
  streak: { label: "Streak", icon: "flame" },
  chat: { label: "Recado", icon: "chat" },
};

function formatRelativePostTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";

    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    if (diffMs >= 0 && diffMs < 60_000) {
      return "Agora";
    }
    if (diffMs >= 60_000 && diffMs < 3_600_000) {
      const mins = Math.floor(diffMs / 60_000);
      return `há ${mins}m`;
    }

    const startOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate()
    ).getTime();
    const startOfPostDay = new Date(
      d.getFullYear(),
      d.getMonth(),
      d.getDate()
    ).getTime();
    const dayDiff = Math.round((startOfToday - startOfPostDay) / 86_400_000);

    if (dayDiff === 0 && diffMs >= 0) {
      const hours = Math.max(1, Math.floor(diffMs / 3_600_000));
      return `há ${hours}h`;
    }
    if (dayDiff === 1) {
      return "Ontem";
    }

    return new Intl.DateTimeFormat("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return "";
  }
}

export interface FeedListProps {
  items: FeedPostClientItem[];
  currentUserId: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onToggleReaction: (postId: string, reaction: ReactionType) => void;
}

export function FeedList({
  items,
  currentUserId,
  hasMore,
  loadingMore,
  onLoadMore,
  onToggleReaction,
}: FeedListProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const listRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  useEffect(() => {
    const syncMargin = () => {
      if (listRef.current) {
        setScrollMargin(listRef.current.offsetTop);
      }
    };
    syncMargin();

    if (typeof ResizeObserver === "function" && listRef.current?.parentElement) {
      const observer = new ResizeObserver(syncMargin);
      observer.observe(listRef.current.parentElement);
      return () => observer.disconnect();
    }
  }, [items.length]);

  const virtualizer = useWindowVirtualizer({
    count: items.length,
    estimateSize: () => 260,
    overscan: 4,
    scrollMargin,
    getItemKey: (index) => items[index]?.id ?? index,
    measureElement: (element) => element.getBoundingClientRect().height,
  });

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)] px-6 py-8 text-center">
        <ApolloMascot state="blink" size={112} moodGlow="mint" />
        <p className="mt-4 text-[16px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
          Nenhum momento por aqui ainda
        </p>
        <p className="mt-1 max-w-xs text-[13px] leading-relaxed text-[var(--text-secondary)]">
          Compartilhe uma refeição, um treino concluído ou mande um recado rápido para começar o feed.
        </p>
      </div>
    );
  }

  return (
    <div ref={listRef} className="space-y-4">
      <div
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const post = items[virtualRow.index];
          if (!post) return null;

          const typeMeta = POST_TYPE_LABELS[post.postType];
          const isMine = currentUserId !== null && post.authorId === currentUserId;
          const volumeKg =
            typeof post.metadata.totalVolumeKg === "number"
              ? post.metadata.totalVolumeKg
              : null;
          const durationSeconds =
            typeof post.metadata.durationSeconds === "number"
              ? post.metadata.durationSeconds
              : null;
          const durationMin =
            durationSeconds !== null
              ? Math.max(1, Math.round(durationSeconds / 60))
              : null;
          const hasWorkoutStats = volumeKg !== null || durationMin !== null;
          const workoutStatsLabel = [
            volumeKg !== null ? `${volumeKg.toFixed(0)} kg` : null,
            durationMin !== null ? `${durationMin} min` : null,
          ]
            .filter(Boolean)
            .join(" · ");

          return (
            <div
              key={post.id}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`,
              }}
              className="pb-3.5"
            >
              <article className="overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                {/* Author Header */}
                <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <UserAvatar
                      src={post.authorAvatarUrl}
                      name={post.authorName}
                      size={38}
                      ring={isMine ? "mint" : "violet"}
                    />
                    <div className="min-w-0">
                      <span className="block truncate text-[14px] font-semibold text-[var(--text-primary)]">
                        {post.authorName}
                      </span>
                      <span className="font-lcd block text-[11px] text-[var(--text-muted)]">
                        {formatRelativePostTime(post.createdAt)}
                      </span>
                    </div>
                  </div>

                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--surface-3)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                    <AppIcon name={typeMeta.icon} size={12} />
                    <span>{typeMeta.label}</span>
                  </span>
                </div>

                {post.caption && (
                  <p className="px-4 pb-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[var(--text-primary)]">
                    {post.caption}
                  </p>
                )}

                {!post.mediaUrl && post.postType === "workout" && hasWorkoutStats && (
                  <div className="px-4 pb-3">
                    <span className="font-lcd inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-mint-soft)] px-3 py-1.5 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                      <AppIcon name="dumbbell" size={13} />
                      <span>{workoutStatsLabel}</span>
                    </span>
                  </div>
                )}

                {post.mediaUrl && (
                  <div className="relative w-full overflow-hidden bg-[var(--surface-3)]">
                    <img
                      src={post.mediaUrl}
                      alt={post.caption ?? `Foto de ${post.authorName}`}
                      loading="lazy"
                      decoding="async"
                      onLoad={() => {
                        const rowEl = listRef.current?.querySelector(
                          `[data-index="${virtualRow.index}"]`
                        );
                        if (rowEl) {
                          virtualizer.measureElement(rowEl);
                        }
                      }}
                      onError={() => {
                        const rowEl = listRef.current?.querySelector(
                          `[data-index="${virtualRow.index}"]`
                        );
                        if (rowEl) {
                          virtualizer.measureElement(rowEl);
                        }
                      }}
                      className="max-h-[380px] w-full object-cover"
                    />

                    {hasWorkoutStats && (
                      <div className="glass-surface font-lcd absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold text-[var(--text-primary)] shadow-[var(--shadow-glass)]">
                        <AppIcon
                          name="dumbbell"
                          size={13}
                          className="text-[var(--accent-mint-text)]"
                        />
                        <span>{workoutStatsLabel}</span>
                      </div>
                    )}
                  </div>
                )}

                {/* Animated Reaction Strip */}
                <div className="flex flex-wrap items-center gap-1.5 px-4 py-3">
                  {REACTION_CHOICES.map((choice) => {
                    const summary = post.reactions.find(
                      (r) => r.reaction === choice.type
                    );
                    const count = summary?.count ?? 0;
                    const reacted = summary?.reactedByMe ?? false;

                    return (
                      <motion.button
                        key={choice.type}
                        type="button"
                        aria-label={`Reagir com ${choice.label}`}
                        aria-pressed={reacted}
                        whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
                        onClick={() => {
                          triggerHaptic("light");
                          onToggleReaction(post.id, choice.type);
                        }}
                        className={`inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold transition-colors ${
                          reacted
                            ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                            : "border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-secondary)]"
                        }`}
                      >
                        <motion.span
                          animate={
                            reacted && !prefersReducedMotion
                              ? { scale: [1, 1.28, 1] }
                              : { scale: 1 }
                          }
                          transition={
                            prefersReducedMotion
                              ? { duration: 0 }
                              : {
                                  type: "spring",
                                  stiffness: 520,
                                  damping: 20,
                                }
                          }
                          className="inline-flex items-center justify-center"
                        >
                          <AppIcon
                            name={choice.icon}
                            filled={reacted}
                            size={15}
                          />
                        </motion.span>
                        {count > 0 && (
                          <AnimatedNumber value={count} className="text-[12px]" />
                        )}
                      </motion.button>
                    );
                  })}
                </div>
              </article>
            </div>
          );
        })}
      </div>

      {hasMore && (
        <button
          type="button"
          disabled={loadingMore}
          onClick={() => {
            triggerHaptic("light");
            onLoadMore();
          }}
          className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-2)] px-4 text-[14px] font-semibold text-[var(--text-primary)] disabled:opacity-60"
        >
          {loadingMore ? "Carregando..." : "Carregar mais"}
        </button>
      )}
    </div>
  );
}
