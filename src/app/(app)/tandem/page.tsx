"use client";

import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { FeedList } from "@/components/social/FeedList";
import { AppIcon, IconSwap } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { StickyHeader } from "@/components/ui/StickyHeader";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { uploadCouplePhoto } from "@/lib/client/upload-photo";
import {
  showApolloError,
  showApolloSuccess,
  showApolloThinking,
} from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import type {
  FeedPostClientItem,
  FeedPostType,
  MeProfileResponse,
  ReactionType,
} from "@/lib/types/app";

type FeedFilterValue = "all" | "meal" | "workout" | "chat";

const FEED_FILTERS: ReadonlyArray<{
  value: FeedFilterValue;
  label: string;
}> = [
  { value: "all", label: "Todos" },
  { value: "meal", label: "Refeições" },
  { value: "workout", label: "Treinos" },
  { value: "chat", label: "Recados" },
];

const POST_TYPE_CHECKIN_LABEL: Record<FeedPostType, string> = {
  meal: "Refeição",
  workout: "Treino",
  streak: "Streak",
  chat: "Recado",
};

function getPartnerCheckinLabel(
  items: FeedPostClientItem[],
  userId: string | null | undefined,
  fallback: string
): string {
  if (!userId) return fallback;
  const latest = items.find((post) => post.authorId === userId);
  if (!latest) return fallback;
  return POST_TYPE_CHECKIN_LABEL[latest.postType] ?? fallback;
}

export default function TandemPage() {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [me, setMe] = useState<MeProfileResponse | null>(null);
  const [items, setItems] = useState<FeedPostClientItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unpaired, setUnpaired] = useState(false);

  // Filter & Search (250ms debounce)
  const [activeFilter, setActiveFilter] = useState<FeedFilterValue>("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  // Compose SpringSheet state
  const [composeOpen, setComposeOpen] = useState(false);
  const [caption, setCaption] = useState("");
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [posting, setPosting] = useState(false);
  const postingRef = useRef(false);
  const quickCameraInputRef = useRef<HTMLInputElement | null>(null);

  // Nudges & feedback
  const [nudgeBusy, setNudgeBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(id);
  }, [searchInput]);

  const fetchFeed = useCallback(
    async (options: { cursor?: string | null; q?: string; append?: boolean }) => {
      try {
        const params = new URLSearchParams();
        params.set("limit", "20");
        if (options.cursor) params.set("cursor", options.cursor);
        if (options.q) params.set("q", options.q);

        const res = await fetch(`/api/social/feed?${params.toString()}`, {
          cache: "no-store",
        });

        if (res.status === 401) {
          router.replace("/login");
          return;
        }
        if (res.status === 403) {
          setUnpaired(true);
          setItems([]);
          setHasMore(false);
          return;
        }
        if (!res.ok) {
          setErrorBanner("Não foi possível carregar o feed do casal.");
          return;
        }

        const json = (await res.json()) as {
          items: FeedPostClientItem[];
          nextCursor: string | null;
          hasMore: boolean;
        };

        setUnpaired(false);
        setItems((prev) =>
          options.append ? [...prev, ...(json.items ?? [])] : (json.items ?? [])
        );
        setNextCursor(json.nextCursor ?? null);
        setHasMore(Boolean(json.hasMore));
        setErrorBanner(null);
      } catch {
        setErrorBanner("Sem conexão ao carregar o feed.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [router]
  );

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const meRes = await fetch("/api/auth/me", { cache: "no-store" });
        if (meRes.status === 401) {
          router.replace("/login");
          return;
        }
        if (meRes.ok && active) {
          const meJson = (await meRes.json()) as MeProfileResponse;
          setMe(meJson);
        }
      } catch {
        // Ignore transient profile check failure; feed request handles auth
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [router]);

  useEffect(() => {
    setLoading(true);
    void fetchFeed({ q: debouncedQuery, append: false });
  }, [debouncedQuery, fetchFeed]);

  const handlePhotoSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setErrorBanner(null);
    setComposeOpen(true);
    setPhotoUploading(true);
    showApolloThinking("Enviando foto...");
    try {
      const uploaded = await uploadCouplePhoto(file);
      setPhotoUrl(uploaded.url);
      triggerHaptic("confirm");
      showApolloSuccess("Foto pronta!", "laugh_wave");
    } catch (err) {
      triggerHaptic("error");
      const msg = err instanceof Error ? err.message : "Erro ao enviar foto.";
      setErrorBanner(msg);
      showApolloError(msg);
    } finally {
      setPhotoUploading(false);
    }
  };

  const handleCreatePost = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (posting || postingRef.current || photoUploading) return;
    const trimmedCaption = caption.trim();
    if (!trimmedCaption && !photoUrl) {
      triggerHaptic("error");
      const msg = "Escreva um recado ou selecione uma foto para publicar.";
      setErrorBanner(msg);
      showApolloError(msg);
      return;
    }

    setErrorBanner(null);
    postingRef.current = true;
    setPosting(true);
    triggerHaptic("light");
    showApolloThinking("Publicando no Tandem...");

    try {
      const res = await fetch("/api/social/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postType: "chat",
          caption: trimmedCaption || null,
          mediaUrl: photoUrl,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        post?: FeedPostClientItem;
        error?: string;
      };

      if (!res.ok || !body.post) {
        triggerHaptic("error");
        const msg = body.error || "Não foi possível publicar no feed.";
        setErrorBanner(msg);
        showApolloError(msg);
        return;
      }

      setItems((prev) => [body.post!, ...prev]);
      setCaption("");
      setPhotoUrl(null);
      setComposeOpen(false);
      triggerHaptic("confirm");
      showApolloSuccess("Publicado no Tandem!", "laugh_wave");
    } catch {
      triggerHaptic("error");
      const msg = "Falha de rede ao publicar.";
      setErrorBanner(msg);
      showApolloError(msg);
    } finally {
      postingRef.current = false;
      setPosting(false);
    }
  };

  const handleToggleReaction = async (postId: string, reaction: ReactionType) => {
    const previousItems = items;
    setErrorBanner(null);

    // Optimistic reaction toggle
    setItems((curr) =>
      curr.map((post) => {
        if (post.id !== postId) return post;
        const existing = post.reactions.find((r) => r.reaction === reaction);
        let nextReactions = [...post.reactions];
        if (existing) {
          const nextReacted = !existing.reactedByMe;
          const nextCount = Math.max(
            0,
            existing.count + (nextReacted ? 1 : -1)
          );
          if (nextCount === 0) {
            nextReactions = nextReactions.filter((r) => r.reaction !== reaction);
          } else {
            nextReactions = nextReactions.map((r) =>
              r.reaction === reaction
                ? { ...r, count: nextCount, reactedByMe: nextReacted }
                : r
            );
          }
        } else {
          nextReactions.push({ reaction, count: 1, reactedByMe: true });
        }
        return { ...post, reactions: nextReactions };
      })
    );

    try {
      const res = await fetch("/api/social/reactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId, reaction }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        reactions?: FeedPostClientItem["reactions"];
        error?: string;
      };

      if (!res.ok) {
        setItems(previousItems);
        triggerHaptic("error");
        const msg = body.error || "Não foi possível registrar reação.";
        setErrorBanner(msg);
        showApolloError(msg);
        return;
      }

      if (body.reactions) {
        setItems((curr) =>
          curr.map((p) =>
            p.id === postId ? { ...p, reactions: body.reactions! } : p
          )
        );
      }
    } catch {
      setItems(previousItems);
      triggerHaptic("error");
      const msg = "Erro de rede ao reagir.";
      setErrorBanner(msg);
      showApolloError(msg);
    }
  };

  const handleNudge = async () => {
    if (nudgeBusy) return;
    setErrorBanner(null);
    setNudgeBusy(true);
    triggerHaptic("confirm");
    const targetName = me?.couple?.partner?.displayName ?? "seu par";
    showApolloThinking(`Cutucando ${targetName}...`);

    try {
      const res = await fetch("/api/social/nudges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        triggerHaptic("error");
        const msg =
          res.status === 429
            ? "Limite de cutucadas por hora atingido."
            : body.error || "Não foi possível cutucar agora.";
        setErrorBanner(msg);
        showApolloError(msg);
        return;
      }
      showApolloSuccess(`Cutucada enviada para ${targetName}!`, "laugh_wave");
    } catch {
      triggerHaptic("error");
      const msg = "Erro de rede ao cutucar.";
      setErrorBanner(msg);
      showApolloError(msg);
    } finally {
      setNudgeBusy(false);
    }
  };

  const partner = me?.couple?.partner;
  const partnerName = partner?.displayName;
  const isPairedCouple = !unpaired && Boolean(me?.couple?.paired && partner);

  const filteredItems = useMemo(() => {
    if (activeFilter === "all") return items;
    return items.filter((post) => post.postType === activeFilter);
  }, [activeFilter, items]);

  const myStatusLabel = getPartnerCheckinLabel(items, me?.user?.id, "Você");
  const partnerStatusLabel = getPartnerCheckinLabel(
    items,
    partner?.id,
    "Conectado"
  );

  return (
    <div>
      <StickyHeader
        title="Tandem"
        subtitle={partnerName ? `Você e ${partnerName}` : "Feed privado do casal"}
        rightAction={
          <Link
            href="/perfil"
            aria-label="Perfil e configurações"
            onClick={() => triggerHaptic("light")}
            className="pressable-touch flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
          >
            {me?.user ? (
              <UserAvatar
                src={me.user.avatarUrl}
                name={me.user.displayName}
                size={34}
              />
            ) : (
              <AppIcon name="settings" size={20} />
            )}
          </Link>
        }
      />

      <div className="space-y-4 px-4 pt-2">
        {errorBanner && (
          <div
            role="alert"
            className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
          >
            {errorBanner}
          </div>
        )}

        {unpaired ? (
          <GroupedSection title="Modo Casal Privado">
            <div className="space-y-3 p-5 text-center">
              <AppIcon
                name="lock"
                size={28}
                className="mx-auto text-[var(--accent-mint-text)]"
              />
              <p className="text-[15px] font-semibold text-[var(--text-primary)]">
                Conecte seu par para desbloquear o feed
              </p>
              <p className="text-[13px] text-[var(--text-secondary)]">
                Fotos, recados, reações e cutucadas são privados entre vocês dois.
              </p>
              <Link
                href="/perfil"
                className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--accent-solid-bg)] px-5 text-[14px] font-semibold text-[var(--accent-solid-fg)]"
              >
                Conectar no Perfil
              </Link>
            </div>
          </GroupedSection>
        ) : (
          <>
            {/* Couples Story Status Strip */}
            {isPairedCouple && (
              <section
                aria-label="Status do casal"
                className="flex items-center justify-between gap-2 rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5 py-3"
              >
                <div className="flex min-w-0 items-center gap-3 overflow-x-auto py-0.5">
                  <div className="flex shrink-0 flex-col items-center gap-1">
                    <UserAvatar
                      src={me?.user?.avatarUrl}
                      name={me?.user?.displayName}
                      size={52}
                      ring="mint"
                    />
                    <span className="max-w-[64px] truncate text-[11px] font-semibold text-[var(--text-primary)]">
                      {me?.user?.displayName?.split(" ")[0] ?? "Você"}
                    </span>
                    <span className="rounded-full bg-[var(--accent-mint-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-mint-text)]">
                      {myStatusLabel}
                    </span>
                  </div>

                  <div className="flex shrink-0 flex-col items-center gap-1">
                    <UserAvatar
                      src={partner?.avatarUrl}
                      name={partner?.displayName}
                      size={52}
                      ring="violet"
                    />
                    <span className="max-w-[64px] truncate text-[11px] font-semibold text-[var(--text-primary)]">
                      {partnerName?.split(" ")[0] ?? "Par"}
                    </span>
                    <span className="rounded-full bg-[var(--accent-violet-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-violet)]">
                      {partnerStatusLabel}
                    </span>
                  </div>

                  <div className="flex shrink-0 flex-col items-center gap-1">
                    <span className="inline-flex h-[52px] w-[52px] items-center justify-center rounded-full bg-[var(--surface-3)]">
                      <ApolloMascot state="fire" size={52} decorative />
                    </span>
                    <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                      Apollo
                    </span>
                    <span className="font-lcd rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                      {me?.couple?.coupleStreak ?? 0}d
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={nudgeBusy}
                  onClick={() => void handleNudge()}
                  className="pressable-touch flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3.5 text-[13px] font-semibold text-[var(--accent-mint-text)] disabled:opacity-60"
                >
                  <AppIcon name="bell" size={15} />
                  <span>Cutucar</span>
                </button>
              </section>
            )}

            {/* Compact Compose Trigger Bar */}
            <div className="flex items-center gap-2.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] py-1.5 pr-1.5 pl-2.5">
              <UserAvatar
                src={me?.user?.avatarUrl}
                name={me?.user?.displayName}
                size={36}
              />
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  setComposeOpen(true);
                }}
                className="min-h-[44px] flex-1 cursor-pointer truncate text-left text-[14px] text-[var(--text-muted)]"
              >
                Poste seu prato, carga ou recado...
              </button>

              <input
                ref={quickCameraInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                onChange={handlePhotoSelected}
                aria-label="Selecionar foto para publicar"
                className="sr-only"
              />
              <button
                type="button"
                aria-label="Publicar foto rápida"
                onClick={() => {
                  triggerHaptic("light");
                  quickCameraInputRef.current?.click();
                }}
                className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full bg-[var(--surface-3)] text-[var(--text-primary)]"
              >
                <AppIcon name="camera" size={18} />
              </button>
            </div>

            {/* Animated Segmented Filter Bar */}
            <div
              role="group"
              aria-label="Filtrar posts do feed"
              className="grid grid-cols-4 gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] p-1"
            >
              {FEED_FILTERS.map((filter) => {
                const active = activeFilter === filter.value;
                return (
                  <button
                    key={filter.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      triggerHaptic("light");
                      setActiveFilter(filter.value);
                    }}
                    className={`relative flex min-h-[44px] cursor-pointer items-center justify-center rounded-full px-2 text-[12px] font-semibold transition-colors ${
                      active
                        ? "text-[var(--accent-solid-fg)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="tandem-feed-filter"
                        transition={
                          prefersReducedMotion
                            ? { duration: 0 }
                            : { type: "spring", stiffness: 460, damping: 34 }
                        }
                        className="absolute inset-0 rounded-full bg-[var(--accent-solid-bg)]"
                      />
                    )}
                    <span className="relative z-10 truncate">{filter.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Debounced 250ms Search */}
            <div className="flex items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5">
              <AppIcon
                name="search"
                size={17}
                className="text-[var(--text-secondary)]"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Buscar no histórico do casal..."
                aria-label="Buscar posts do feed"
                className="min-h-[44px] flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label="Limpar busca"
                  onClick={() => {
                    triggerHaptic("light");
                    setSearchInput("");
                  }}
                  className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center text-[var(--text-secondary)]"
                >
                  <IconSwap name="close" swapKey="clear-search" size={16} />
                </button>
              )}
            </div>

            {loading ? (
              <div className="space-y-3">
                <SkeletonCard />
                <SkeletonCard />
                <SkeletonCard />
              </div>
            ) : (
              <FeedList
                items={filteredItems}
                currentUserId={me?.user?.id ?? null}
                hasMore={hasMore}
                loadingMore={loadingMore}
                onLoadMore={() => {
                  if (!nextCursor || loadingMore) return;
                  setLoadingMore(true);
                  void fetchFeed({
                    cursor: nextCursor,
                    q: debouncedQuery,
                    append: true,
                  });
                }}
                onToggleReaction={(postId, reaction) =>
                  void handleToggleReaction(postId, reaction)
                }
              />
            )}
          </>
        )}
      </div>

      {/* Compose SpringSheet */}
      <SpringSheet
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        initialDetent="medium"
        detents={["medium", "large"]}
        title="Novo post no Tandem"
        subtitle={
          partnerName ? `Compartilhado com ${partnerName}` : "Feed do casal"
        }
      >
        <form onSubmit={handleCreatePost} className="space-y-4">
          <textarea
            rows={4}
            maxLength={1000}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Mande um recado, conte sobre o treino ou prato de hoje..."
            aria-label="Novo recado no Tandem"
            className="w-full resize-none rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5 text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none focus-visible:outline-none"
          />

          {photoUrl && (
            <div className="relative overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)]">
              <img
                src={photoUrl}
                alt="Prévia da foto"
                loading="lazy"
                decoding="async"
                className="max-h-60 w-full object-cover"
              />
              <button
                type="button"
                aria-label="Remover foto"
                onClick={() => setPhotoUrl(null)}
                className="absolute top-2 right-2 flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full bg-[var(--surface-glass-strong)] text-[var(--text-primary)]"
              >
                <AppIcon name="close" size={18} />
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            <label className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)]">
              <AppIcon name="camera" size={16} />
              <span>
                {photoUploading
                  ? "Enviando..."
                  : photoUrl
                    ? "Trocar foto"
                    : "Foto"}
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                onChange={handlePhotoSelected}
                className="sr-only"
              />
            </label>

            <button
              type="submit"
              disabled={posting || photoUploading}
              className="opal-bottom-lit-pill pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full px-5 text-[14px] font-semibold disabled:opacity-60"
            >
              <AppIcon name="send" size={15} />
              <span>{posting ? "Publicando..." : "Publicar no Tandem"}</span>
            </button>
          </div>
        </form>
      </SpringSheet>
    </div>
  );
}
