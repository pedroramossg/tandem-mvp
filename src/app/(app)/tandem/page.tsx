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
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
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
  FeedCommentItem,
  FeedPostClientItem,
  FeedPostType,
  MeProfileResponse,
  ReactionType,
  TodaySummaryResponse,
} from "@/lib/types/app";

type TandemMainView = "feed" | "leaderboard";
type FeedFilterValue = "all" | "meal" | "workout" | "chat";

const MAIN_VIEWS: ReadonlyArray<{
  value: TandemMainView;
  label: string;
}> = [
  { value: "feed", label: "Feed" },
  { value: "leaderboard", label: "Leaderboard" },
];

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

interface CircularRingProps {
  percent: number;
  tone?: "mint" | "violet" | "peach";
  prefersReducedMotion: boolean;
}

function CircularMetricRing({
  percent,
  tone = "mint",
  prefersReducedMotion,
}: CircularRingProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const size = 48;
  const strokeWidth = 4.5;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);

  const strokeVar =
    tone === "violet"
      ? "var(--accent-violet)"
      : tone === "peach"
        ? "var(--accent-peach)"
        : "var(--accent-mint)";

  return (
    <div
      className="relative flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--surface-3)"
          strokeWidth={strokeWidth}
        />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={strokeVar}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          initial={
            prefersReducedMotion ? false : { strokeDashoffset: circumference }
          }
          animate={{ strokeDashoffset: dashOffset }}
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : { type: "spring", stiffness: 220, damping: 28 }
          }
        />
      </svg>
      <span className="font-lcd absolute text-[11px] font-bold text-[var(--text-primary)]">
        <AnimatedNumber value={clamped} />%
      </span>
    </div>
  );
}

interface PodiumParticipant {
  id: string;
  kind: "me" | "partner" | "apollo";
  name: string;
  avatarUrl: string | null;
  currentStreak: number;
  longestStreak: number;
  score: number;
  isInvitePlaceholder?: boolean;
}

export default function TandemPage() {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [me, setMe] = useState<MeProfileResponse | null>(null);
  const [today, setToday] = useState<TodaySummaryResponse | null>(null);
  const [mainView, setMainView] = useState<TandemMainView>("feed");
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
    async (options: {
      cursor?: string | null;
      q?: string;
      append?: boolean;
    }) => {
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
        const [meRes, todayRes] = await Promise.all([
          fetch("/api/auth/me", { cache: "no-store" }),
          fetch("/api/today", { cache: "no-store" }),
        ]);

        if (meRes.status === 401 || todayRes.status === 401) {
          router.replace("/login");
          return;
        }

        if (meRes.ok && active) {
          const meJson = (await meRes.json()) as MeProfileResponse;
          setMe(meJson);
        }
        if (todayRes.ok && active) {
          const todayJson = (await todayRes.json()) as TodaySummaryResponse;
          setToday(todayJson);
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

  const handleToggleReaction = async (
    postId: string,
    reaction: ReactionType
  ) => {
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
            nextReactions = nextReactions.filter(
              (r) => r.reaction !== reaction
            );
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

  const handleAddComment = async (
    postId: string,
    rawBody: string
  ): Promise<boolean> => {
    const trimmed = rawBody.trim();
    if (!trimmed) return false;

    setErrorBanner(null);
    triggerHaptic("light");
    showApolloThinking("Enviando comentário...");

    try {
      const res = await fetch("/api/social/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId, body: trimmed }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        comment?: FeedCommentItem;
        error?: string;
      };

      if (!res.ok || !data.comment) {
        triggerHaptic("error");
        const msg = data.error || "Não foi possível enviar comentário.";
        setErrorBanner(msg);
        showApolloError(msg);
        return false;
      }

      const createdComment = data.comment;
      setItems((curr) =>
        curr.map((post) => {
          if (post.id !== postId) return post;
          const existing = post.comments ?? [];
          if (existing.some((c) => c.id === createdComment.id)) {
            return post;
          }
          return {
            ...post,
            comments: [...existing, createdComment],
          };
        })
      );

      triggerHaptic("confirm");
      showApolloSuccess("Comentário enviado!", "laugh_wave");
      return true;
    } catch {
      triggerHaptic("error");
      const msg = "Erro de rede ao enviar comentário.";
      setErrorBanner(msg);
      showApolloError(msg);
      return false;
    }
  };

  const handleDeletePost = async (postId: string): Promise<boolean> => {
    setErrorBanner(null);
    triggerHaptic("light");
    showApolloThinking("Removendo publicação...");

    try {
      const res = await fetch(`/api/social/posts/${postId}`, {
        method: "DELETE",
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!res.ok) {
        triggerHaptic("error");
        const msg = data.error || "Não foi possível apagar a publicação.";
        setErrorBanner(msg);
        showApolloError(msg);
        return false;
      }

      setItems((curr) => curr.filter((post) => post.id !== postId));
      triggerHaptic("confirm");
      showApolloSuccess(
        "Publicação removida! Seu streak continua intacto.",
        "laugh_wave"
      );
      return true;
    } catch {
      triggerHaptic("error");
      const msg = "Erro de rede ao apagar publicação.";
      setErrorBanner(msg);
      showApolloError(msg);
      return false;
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

  const partner = me?.couple?.partner ?? today?.streak.partner ?? null;
  const partnerName = partner?.displayName ?? null;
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

  const leaderboardStats = useMemo(() => {
    const totalSlots = today?.diet.totalActiveSlots ?? 0;
    const loggedSlots = today?.diet.loggedSlotsCount ?? 0;
    const dietPct =
      totalSlots > 0
        ? Math.min(100, Math.round((loggedSlots / totalSlots) * 100))
        : today?.completion.mealCompleted
          ? 100
          : 0;

    const waterGoal = today?.water.goalMl ?? me?.user?.dailyWaterGoalMl ?? 2000;
    const waterTotal = today?.water.totalMl ?? 0;
    const waterPct =
      waterGoal > 0
        ? Math.min(100, Math.round((waterTotal / waterGoal) * 100))
        : 0;

    const workoutDone = today?.completion.workoutCompleted ?? false;
    const workoutPct = workoutDone ? 100 : 0;

    const todayPct = Math.round((dietPct + waterPct + workoutPct) / 3);

    const weekDays = today?.streak.weekDays ?? [];
    const myWeekCount = weekDays.filter((d) => d.meCompleted).length;
    const partnerWeekCount = weekDays.filter((d) => d.partnerCompleted).length;
    const weekPct = Math.round((myWeekCount / 7) * 100);

    const myStreak = today?.streak.me.currentStreak ?? 0;
    const myLongest = today?.streak.me.longestStreak ?? 0;
    const partnerStreak = today?.streak.partner?.currentStreak ?? 0;
    const partnerLongest = today?.streak.partner?.longestStreak ?? 0;
    const coupleStreak =
      today?.streak.coupleStreak ?? me?.couple?.coupleStreak ?? 0;

    const myScore = myStreak * 10 + todayPct;
    const partnerTodayPace = today?.streak.partner?.completedToday
      ? 100
      : Math.round((partnerWeekCount / 7) * 100);
    const partnerScore = today?.streak.partner
      ? partnerStreak * 10 + partnerTodayPace
      : 0;

    // Apollo Coach baseline weekly pace benchmark
    const apolloDays = Math.max(5, Math.min(7, coupleStreak + 2));
    const apolloScore = apolloDays * 10 + 80;

    const rawParticipants: PodiumParticipant[] = [
      {
        id: me?.user?.id ?? "me",
        kind: "me",
        name:
          me?.user?.displayName?.split(" ")[0] ??
          today?.user.displayName?.split(" ")[0] ??
          "Você",
        avatarUrl: me?.user?.avatarUrl ?? today?.user.avatarUrl ?? null,
        currentStreak: myStreak,
        longestStreak: myLongest,
        score: myScore,
      },
      today?.streak.partner
        ? {
            id: today.streak.partner.id,
            kind: "partner",
            name: today.streak.partner.displayName.split(" ")[0] || "Seu Par",
            avatarUrl: today.streak.partner.avatarUrl,
            currentStreak: partnerStreak,
            longestStreak: partnerLongest,
            score: partnerScore,
          }
        : {
            id: "partner-invite",
            kind: "partner",
            name: "Convide seu par",
            avatarUrl: partner?.avatarUrl ?? null,
            currentStreak: 0,
            longestStreak: 0,
            score: 0,
            isInvitePlaceholder: true,
          },
      {
        id: "apollo-coach",
        kind: "apollo",
        name: "Apollo Coach",
        avatarUrl: null,
        currentStreak: apolloDays,
        longestStreak: 21,
        score: apolloScore,
      },
    ];

    const ranked = [...rawParticipants].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.currentStreak !== a.currentStreak) {
        return b.currentStreak - a.currentStreak;
      }
      if (a.kind === "me") return -1;
      if (b.kind === "me") return 1;
      return 0;
    });

    const recordTarget = Math.max(7, myLongest, partnerLongest);
    const recordPct = Math.min(
      100,
      Math.round((myLongest / recordTarget) * 100)
    );

    return {
      ranked,
      dietPct,
      loggedSlots,
      totalSlots,
      waterPct,
      waterTotal,
      waterGoal,
      myWeekCount,
      partnerWeekCount,
      weekPct,
      myLongest,
      partnerLongest,
      recordPct,
      coupleStreak,
    };
  }, [me, partner?.avatarUrl, today]);

  // Visual podium order: [2º left, 1º center, 3º right]
  const podiumSlots = useMemo(() => {
    const [first, second, third] = leaderboardStats.ranked;
    return [
      { rank: 2 as const, participant: second },
      { rank: 1 as const, participant: first },
      { rank: 3 as const, participant: third },
    ];
  }, [leaderboardStats.ranked]);

  return (
    <div>
      <StickyHeader
        title="Tandem"
        subtitle={
          partnerName ? `Você e ${partnerName}` : "Feed privado do casal"
        }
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

        {/* Top View Segmented Switch: Feed | Leaderboard */}
        <div
          role="tablist"
          aria-label="Alternar entre Feed e Leaderboard"
          className="grid grid-cols-2 gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] p-1"
        >
          {MAIN_VIEWS.map((view) => {
            const active = mainView === view.value;
            return (
              <button
                key={view.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  triggerHaptic("light");
                  setMainView(view.value);
                }}
                className={`relative flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors ${
                  active
                    ? "text-[var(--accent-solid-fg)]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="tandem-main-view"
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { type: "spring", stiffness: 460, damping: 34 }
                    }
                    className="absolute inset-0 rounded-full bg-[var(--accent-solid-bg)]"
                  />
                )}
                <AppIcon
                  name={view.value === "feed" ? "chat" : "trendUp"}
                  size={15}
                  className="relative z-10"
                />
                <span className="relative z-10">{view.label}</span>
              </button>
            );
          })}
        </div>

        {mainView === "leaderboard" ? (
          <div className="space-y-4">
            {/* 3-Column Elevated Glass Podium (2º | 1º | 3º) */}
            <section
              aria-label="Pódio semanal do casal"
              className="opal-ambient-card overflow-hidden px-4 pt-5 pb-4"
            >
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-mint-text)]">
                    Ritmo Tandem
                  </span>
                  <h2 className="text-[18px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                    Ranking da semana
                  </h2>
                </div>
                <span className="font-lcd inline-flex items-center gap-1 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 py-1 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                  <AppIcon name="flame" filled size={13} />
                  <AnimatedNumber value={leaderboardStats.coupleStreak} />d
                  dupla
                </span>
              </div>

              <div className="grid grid-cols-3 items-end gap-2.5 pt-2">
                {podiumSlots.map(({ rank, participant }, idx) => {
                  if (!participant) return null;
                  const isFirst = rank === 1;
                  const isSecond = rank === 2;
                  const pedestalHeightClass = isFirst
                    ? "h-[132px]"
                    : isSecond
                      ? "h-[102px]"
                      : "h-[82px]";
                  const pedestalGlassClass = isFirst
                    ? "border-[var(--accent-mint-border)] bg-gradient-to-b from-[var(--accent-mint-soft)] via-[var(--surface-2)] to-[var(--surface-1)]"
                    : isSecond
                      ? "border-[var(--border-hairline-strong)] bg-gradient-to-b from-[var(--accent-violet-soft)] via-[var(--surface-2)] to-[var(--surface-1)]"
                      : "border-[var(--border-hairline)] bg-gradient-to-b from-[var(--surface-3)] to-[var(--surface-1)]";

                  return (
                    <div
                      key={participant.id}
                      className="flex min-w-0 flex-col items-center gap-2"
                    >
                      <div className="flex flex-col items-center gap-1.5 text-center">
                        {participant.kind === "apollo" ? (
                          <span className="inline-flex h-[46px] w-[46px] items-center justify-center rounded-full border border-[var(--accent-peach)]/40 bg-[var(--accent-peach-soft)]">
                            <ApolloMascot state="fire" size={46} decorative />
                          </span>
                        ) : (
                          <UserAvatar
                            src={participant.avatarUrl}
                            name={participant.name}
                            size={46}
                            ring={
                              participant.kind === "me"
                                ? "mint"
                                : participant.isInvitePlaceholder
                                  ? "none"
                                  : "violet"
                            }
                          />
                        )}

                        <span className="max-w-[96px] truncate text-[12px] font-bold text-[var(--text-primary)]">
                          {participant.name}
                        </span>

                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                          <AppIcon
                            name="flame"
                            filled={participant.currentStreak > 0}
                            size={11}
                            className={
                              isFirst
                                ? "text-[var(--accent-mint-text)]"
                                : "text-[var(--accent-peach)]"
                            }
                          />
                          <span>{participant.currentStreak} dias</span>
                        </span>
                      </div>

                      <motion.div
                        initial={
                          prefersReducedMotion
                            ? false
                            : { opacity: 0, y: 20, scaleY: 0.72 }
                        }
                        animate={{ opacity: 1, y: 0, scaleY: 1 }}
                        transition={
                          prefersReducedMotion
                            ? { duration: 0 }
                            : {
                                type: "spring",
                                stiffness: 320,
                                damping: 26,
                                delay: idx * 0.06,
                              }
                        }
                        style={{ transformOrigin: "bottom" }}
                        className={`glass-surface flex w-full flex-col items-center justify-between rounded-t-[20px] rounded-b-xl border p-2.5 ${pedestalHeightClass} ${pedestalGlassClass}`}
                      >
                        <span
                          className={`font-lcd rounded-full px-2 py-0.5 text-[11px] font-bold ${
                            isFirst
                              ? "bg-[var(--accent-solid-bg)] text-[var(--accent-solid-fg)]"
                              : "bg-[var(--surface-3)] text-[var(--text-primary)]"
                          }`}
                        >
                          {rank}º
                        </span>

                        {participant.isInvitePlaceholder ? (
                          <Link
                            href="/perfil"
                            onClick={() => triggerHaptic("light")}
                            className="inline-flex min-h-[44px] items-center text-center text-[11px] font-semibold text-[var(--accent-mint-text)] underline-offset-2 hover:underline"
                          >
                            Convidar
                          </Link>
                        ) : (
                          <div className="text-center">
                            <span className="font-lcd block text-[15px] font-bold text-[var(--text-primary)]">
                              <AnimatedNumber value={participant.score} />
                            </span>
                            <span className="block text-[10px] font-medium text-[var(--text-muted)]">
                              pts
                            </span>
                          </div>
                        )}
                      </motion.div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Ranked Breakdown List with Circular SVG Progress Rings */}
            <GroupedSection title="Comparativo de consistência">
              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                    <AppIcon name="utensils" size={18} />
                  </span>
                  <div className="min-w-0">
                    <span className="block truncate text-[15px] font-semibold text-[var(--text-primary)]">
                      Dieta hoje
                    </span>
                    <span className="font-lcd block text-[12px] text-[var(--text-secondary)]">
                      {leaderboardStats.totalSlots > 0
                        ? `${leaderboardStats.loggedSlots}/${leaderboardStats.totalSlots} refeições registradas`
                        : "Sem plano alimentar ativo"}
                    </span>
                  </div>
                </div>
                <CircularMetricRing
                  percent={leaderboardStats.dietPct}
                  tone="mint"
                  prefersReducedMotion={prefersReducedMotion}
                />
              </div>

              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-violet-soft)] text-[var(--accent-violet)]">
                    <AppIcon name="drop" filled size={18} />
                  </span>
                  <div className="min-w-0">
                    <span className="block truncate text-[15px] font-semibold text-[var(--text-primary)]">
                      Hidratação
                    </span>
                    <span className="font-lcd block text-[12px] text-[var(--text-secondary)]">
                      {leaderboardStats.waterTotal} /{" "}
                      {leaderboardStats.waterGoal} ml
                    </span>
                  </div>
                </div>
                <CircularMetricRing
                  percent={leaderboardStats.waterPct}
                  tone="violet"
                  prefersReducedMotion={prefersReducedMotion}
                />
              </div>

              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]">
                    <AppIcon name="calendar" size={18} />
                  </span>
                  <div className="min-w-0">
                    <span className="block truncate text-[15px] font-semibold text-[var(--text-primary)]">
                      Sequência da semana
                    </span>
                    <span className="font-lcd block text-[12px] text-[var(--text-secondary)]">
                      Você {leaderboardStats.myWeekCount}/7 dias
                      {partner
                        ? ` · ${partnerName?.split(" ")[0] ?? "Par"} ${leaderboardStats.partnerWeekCount}/7`
                        : ""}
                    </span>
                  </div>
                </div>
                <CircularMetricRing
                  percent={leaderboardStats.weekPct}
                  tone="peach"
                  prefersReducedMotion={prefersReducedMotion}
                />
              </div>

              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                    <AppIcon name="flame" filled size={18} />
                  </span>
                  <div className="min-w-0">
                    <span className="block truncate text-[15px] font-semibold text-[var(--text-primary)]">
                      Recorde pessoal
                    </span>
                    <span className="font-lcd block text-[12px] text-[var(--text-secondary)]">
                      Melhor marca: {leaderboardStats.myLongest} dias
                      {partner
                        ? ` · Par: ${leaderboardStats.partnerLongest} dias`
                        : ""}
                    </span>
                  </div>
                </div>
                <CircularMetricRing
                  percent={leaderboardStats.recordPct}
                  tone="mint"
                  prefersReducedMotion={prefersReducedMotion}
                />
              </div>
            </GroupedSection>
          </div>
        ) : unpaired ? (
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
                className="flex items-center justify-between gap-2.5 rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-3 overflow-x-auto px-2 py-2.5">
                  <div className="flex shrink-0 flex-col items-center gap-1">
                    <UserAvatar
                      src={me?.user?.avatarUrl}
                      name={me?.user?.displayName}
                      size={50}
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
                      size={50}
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
                    <span className="inline-flex h-[50px] w-[50px] items-center justify-center rounded-full bg-[var(--surface-3)]">
                      <ApolloMascot state="fire" size={50} decorative />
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
                  className="pressable-touch flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 text-[13px] font-semibold text-[var(--accent-mint-text)] disabled:opacity-60"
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
                    <span className="relative z-10 truncate">
                      {filter.label}
                    </span>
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
                onAddComment={handleAddComment}
                onDeletePost={handleDeletePost}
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
