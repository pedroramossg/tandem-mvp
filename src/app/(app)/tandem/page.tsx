"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { FeedList } from "@/components/social/FeedList";
import { AppIcon } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { StickyHeader } from "@/components/ui/StickyHeader";
import { uploadCouplePhoto } from "@/lib/client/upload-photo";
import { triggerHaptic } from "@/lib/haptics";
import type {
  FeedPostClientItem,
  MeProfileResponse,
  ReactionType,
} from "@/lib/types/app";

export default function TandemPage() {
  const router = useRouter();
  const [me, setMe] = useState<MeProfileResponse | null>(null);
  const [items, setItems] = useState<FeedPostClientItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unpaired, setUnpaired] = useState(false);

  // Search (250ms debounce)
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  // Quick composer
  const [caption, setCaption] = useState("");
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [posting, setPosting] = useState(false);
  const postingRef = useRef(false);

  // Nudges & feedback
  const [nudgeBusy, setNudgeBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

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
    setPhotoUploading(true);
    try {
      const uploaded = await uploadCouplePhoto(file);
      setPhotoUrl(uploaded.url);
      triggerHaptic("confirm");
    } catch (err) {
      triggerHaptic("error");
      setErrorBanner(err instanceof Error ? err.message : "Erro ao enviar foto.");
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
      setErrorBanner("Escreva um recado ou selecione uma foto para publicar.");
      return;
    }

    setErrorBanner(null);
    setStatusBanner(null);
    postingRef.current = true;
    setPosting(true);
    triggerHaptic("light");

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
        setErrorBanner(body.error || "Não foi possível publicar no feed.");
        return;
      }

      setItems((prev) => [body.post!, ...prev]);
      setCaption("");
      setPhotoUrl(null);
      triggerHaptic("confirm");
      setStatusBanner("Publicado no Tandem!");
    } catch {
      triggerHaptic("error");
      setErrorBanner("Falha de rede ao publicar.");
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
        setErrorBanner(body.error || "Não foi possível registrar reação.");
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
      setErrorBanner("Erro de rede ao reagir.");
    }
  };

  const handleNudge = async () => {
    if (nudgeBusy) return;
    setErrorBanner(null);
    setStatusBanner(null);
    setNudgeBusy(true);
    triggerHaptic("confirm");
    setStatusBanner(
      `Cutucada enviada para ${me?.couple?.partner?.displayName ?? "seu par"}!`
    );

    try {
      const res = await fetch("/api/social/nudges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusBanner(null);
        triggerHaptic("error");
        setErrorBanner(
          res.status === 429
            ? "Limite de cutucadas por hora atingido."
            : body.error || "Não foi possível cutucar agora."
        );
      }
    } catch {
      setStatusBanner(null);
      triggerHaptic("error");
      setErrorBanner("Erro de rede ao cutucar.");
    } finally {
      setNudgeBusy(false);
    }
  };

  const partnerName = me?.couple?.partner?.displayName;

  return (
    <div>
      <StickyHeader
        title="Tandem"
        subtitle={partnerName ? `Você e ${partnerName}` : "Feed privado do casal"}
        rightAction={
          !unpaired && partnerName ? (
            <button
              type="button"
              disabled={nudgeBusy}
              onClick={() => void handleNudge()}
              className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3.5 text-[13px] font-semibold text-[var(--accent-mint-text)] disabled:opacity-60"
            >
              <AppIcon name="bell" size={15} />
              <span>Cutucar</span>
            </button>
          ) : (
            <Link
              href="/perfil"
              aria-label="Perfil e configurações"
              className="pressable-touch flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
            >
              <AppIcon name="settings" size={20} />
            </Link>
          )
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

        {statusBanner && (
          <div
            role="status"
            className="rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--status-success-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-success)]"
          >
            {statusBanner}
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
            {/* Quick Chat / Photo Composer */}
            <form
              onSubmit={handleCreatePost}
              className="opal-ambient-card space-y-3 p-4"
            >
              <textarea
                rows={2}
                maxLength={1000}
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="Mande um recado, foto do treino ou prato de hoje..."
                aria-label="Novo recado no Tandem"
                className="w-full resize-none bg-transparent text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />

              {photoUrl && (
                <div className="relative">
                  <img
                    src={photoUrl}
                    alt="Prévia da foto"
                    loading="lazy"
                    decoding="async"
                    className="max-h-56 w-full rounded-2xl object-cover"
                  />
                  <button
                    type="button"
                    aria-label="Remover foto"
                    onClick={() => setPhotoUrl(null)}
                    className="absolute top-2 right-2 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-glass-strong)] text-[var(--text-primary)]"
                  >
                    <AppIcon name="close" size={18} />
                  </button>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <label className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)]">
                  <AppIcon name="camera" size={16} />
                  <span>{photoUploading ? "Enviando..." : "Foto"}</span>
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
                  className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-5 text-[14px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
                >
                  <AppIcon name="send" size={15} />
                  <span>{posting ? "Enviando..." : "Publicar"}</span>
                </button>
              </div>
            </form>

            {/* Debounced 250ms Search */}
            <div className="flex items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-4">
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
                className="min-h-[44px] flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              {searchInput && (
                <button
                  type="button"
                  aria-label="Limpar busca"
                  onClick={() => setSearchInput("")}
                  className="flex h-11 w-11 cursor-pointer items-center justify-center text-[var(--text-secondary)]"
                >
                  <AppIcon name="close" size={16} />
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
                items={items}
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
    </div>
  );
}

