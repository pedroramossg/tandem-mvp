"use client";

import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, useState } from "react";
import { AppIcon, type AppIconName } from "@/components/ui/AppIcon";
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

function formatPostTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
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
    estimateSize: () => 220,
    overscan: 4,
    scrollMargin,
    getItemKey: (index) => items[index]?.id ?? index,
    measureElement: (element) => element.getBoundingClientRect().height,
  });

  if (items.length === 0) {
    return (
      <div className="opal-ambient-card p-6 text-center">
        <AppIcon
          name="chat"
          size={28}
          className="mx-auto text-[var(--text-secondary)]"
        />
        <p className="mt-2 text-[15px] font-semibold text-[var(--text-primary)]">
          Nenhuma atividade ainda
        </p>
        <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
          Envie uma foto, recado ou compartilhe sua próxima refeição ou treino.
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
              className="pb-3"
            >
              <article className="opal-ambient-card p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[13px] font-bold ${
                        isMine
                          ? "bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                          : "bg-[var(--accent-violet-soft)] text-[var(--accent-violet)]"
                      }`}
                    >
                      {post.authorName.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <span className="block truncate text-[14px] font-semibold text-[var(--text-primary)]">
                        {post.authorName}
                      </span>
                      <span className="font-lcd block text-[11px] text-[var(--text-muted)]">
                        {formatPostTime(post.createdAt)}
                      </span>
                    </div>
                  </div>

                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                    <AppIcon name={typeMeta.icon} size={12} />
                    <span>{typeMeta.label}</span>
                  </span>
                </div>

                {post.caption && (
                  <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[var(--text-primary)]">
                    {post.caption}
                  </p>
                )}

                {post.postType === "workout" &&
                  (volumeKg !== null || durationSeconds !== null) && (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {volumeKg !== null && (
                        <span className="font-lcd rounded-full bg-[var(--accent-mint-soft)] px-3 py-1 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                          {volumeKg.toFixed(0)} kg volume
                        </span>
                      )}
                      {durationSeconds !== null && (
                        <span className="font-lcd rounded-full bg-[var(--surface-3)] px-3 py-1 text-[12px] text-[var(--text-secondary)]">
                          {Math.max(1, Math.round(durationSeconds / 60))} min
                        </span>
                      )}
                    </div>
                  )}

                {post.mediaUrl && (
                  <div className="mt-3 overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)]">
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
                      className="max-h-80 w-full object-cover"
                    />
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  {REACTION_CHOICES.map((choice) => {
                    const summary = post.reactions.find(
                      (r) => r.reaction === choice.type
                    );
                    const count = summary?.count ?? 0;
                    const reacted = summary?.reactedByMe ?? false;

                    return (
                      <button
                        key={choice.type}
                        type="button"
                        aria-label={`Reagir com ${choice.label}`}
                        aria-pressed={reacted}
                        onClick={() => {
                          triggerHaptic("light");
                          onToggleReaction(post.id, choice.type);
                        }}
                        className={`pressable-touch inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold transition-colors ${
                          reacted
                            ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                            : "border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-secondary)]"
                        }`}
                      >
                        <AppIcon
                          name={choice.icon}
                          filled={reacted}
                          size={15}
                        />
                        {count > 0 && <span className="font-lcd">{count}</span>}
                      </button>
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

