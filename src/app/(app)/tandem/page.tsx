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
import { ShareCardGallerySheet } from "@/components/share/ShareCardGallerySheet";
import { FeedList } from "@/components/social/FeedList";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, IconSwap } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { StickyHeader } from "@/components/ui/StickyHeader";
import { TandemLogo } from "@/components/ui/TandemLogo";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { uploadCouplePhoto } from "@/lib/client/upload-photo";
import {
  showApolloError,
  showApolloSuccess,
  showApolloThinking,
} from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import type { ShareCardPayload } from "@/lib/share/story-card-renderer";
import { normalizeAvatarRingColor } from "@/lib/theme/appearance";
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
  kind: "me" | "partner";
  name: string;
  avatarUrl: string | null;
  currentStreak: number;
  longestStreak: number;
  weeklyScore: number;
  weeklyWorkouts: number;
  weeklyMeals: number;
  weeklyWaterMl: number;
  weeklyWaterDays: number;
  weekActiveFlags: boolean[];
  isInvitePlaceholder?: boolean;
}

interface LeaderboardApiParticipant {
  id?: string;
  displayName?: string;
  name?: string;
  avatarUrl?: string | null;
  avatarRingColor?: string | null;
  weeklyScore?: number;
  score?: number;
  currentStreak?: number;
  longestStreak?: number;
  weeklyWorkouts?: number;
  workoutsThisWeek?: number;
  workoutsCount?: number;
  weeklyMeals?: number;
  mealsThisWeek?: number;
  mealsCount?: number;
  weeklyWaterMl?: number;
  waterMlThisWeek?: number;
  weeklyWaterDays?: number;
  waterDaysThisWeek?: number;
  weekActiveFlags?: boolean[];
}

interface LeaderboardApiResponse {
  paired?: boolean;
  coupleStreak?: number;
  apolloBenchmarkScore?: number;
  apolloGoalScore?: number;
  me?: LeaderboardApiParticipant | null;
  partner?: LeaderboardApiParticipant | null;
  participants?: LeaderboardApiParticipant[];
}

function toSafeNum(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export default function TandemPage() {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [me, setMe] = useState<MeProfileResponse | null>(null);
  const [today, setToday] = useState<TodaySummaryResponse | null>(null);
  const [leaderboardData, setLeaderboardData] =
    useState<LeaderboardApiResponse | null>(null);
  const [duelShareOpen, setDuelShareOpen] = useState(false);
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

  const loadData = useCallback(async () => {
    try {
      const [meRes, todayRes, leaderboardRes] = await Promise.all([
        fetch("/api/auth/me", { cache: "no-store", credentials: "include" }),
        fetch("/api/today", { cache: "no-store", credentials: "include" }),
        fetch("/api/social/leaderboard", {
          cache: "no-store",
          credentials: "include",
        }).catch(() => null),
      ]);

      if (meRes.status === 401 || todayRes.status === 401) {
        router.replace("/login");
        return;
      }

      if (meRes.ok) {
        const meJson = (await meRes.json()) as MeProfileResponse;
        setMe(meJson);
      }
      if (todayRes.ok) {
        const todayJson = (await todayRes.json()) as TodaySummaryResponse;
        setToday(todayJson);
      }
      if (leaderboardRes && leaderboardRes.ok) {
        const lbJson = (await leaderboardRes.json().catch(() => null)) as
          | LeaderboardApiResponse
          | null;
        if (lbJson) {
          setLeaderboardData(lbJson);
        }
      }
    } catch {
      // Ignore transient profile check failure; feed request handles auth
    }
  }, [router]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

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
  const meRingColor = normalizeAvatarRingColor(
    (me?.user as { avatarRingColor?: unknown } | undefined)?.avatarRingColor ??
      leaderboardData?.me?.avatarRingColor ??
      (today?.user as { avatarRingColor?: unknown } | undefined)
        ?.avatarRingColor,
    "mint"
  );
  const partnerRingColor = normalizeAvatarRingColor(
    leaderboardData?.partner?.avatarRingColor ??
      (
        me?.couple?.partner as { avatarRingColor?: unknown } | undefined
      )?.avatarRingColor ??
      (
        today?.streak.partner as { avatarRingColor?: unknown } | undefined
      )?.avatarRingColor,
    "violet"
  );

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
    const weekDays = today?.streak.weekDays ?? [];
    const myWeekDaysCount = weekDays.filter((d) => d.meCompleted).length;
    const partnerWeekDaysCount = weekDays.filter(
      (d) => d.partnerCompleted
    ).length;

    const myFallbackFlags =
      weekDays.length === 7
        ? weekDays.map((d) => d.meCompleted)
        : [false, false, false, false, false, false, false];
    const partnerFallbackFlags =
      weekDays.length === 7
        ? weekDays.map((d) => d.partnerCompleted)
        : [false, false, false, false, false, false, false];

    const meId = me?.user?.id ?? today?.user.id ?? "me";
    const partnerId = partner?.id ?? today?.streak.partner?.id ?? null;

    const lbParticipants = Array.isArray(leaderboardData?.participants)
      ? leaderboardData.participants
      : [];
    const lbMe =
      leaderboardData?.me ??
      lbParticipants.find((p) => p.id && p.id === meId) ??
      lbParticipants[0] ??
      null;
    const lbPartner =
      leaderboardData?.partner ??
      (partnerId
        ? lbParticipants.find((p) => p.id && p.id === partnerId)
        : lbParticipants.find((p) => p.id && p.id !== meId)) ??
      null;

    const myStreak = toSafeNum(
      lbMe?.currentStreak,
      today?.streak.me.currentStreak ?? 0
    );
    const myLongest = toSafeNum(
      lbMe?.longestStreak,
      today?.streak.me.longestStreak ?? 0
    );
    const partnerStreak = toSafeNum(
      lbPartner?.currentStreak,
      today?.streak.partner?.currentStreak ?? 0
    );
    const partnerLongest = toSafeNum(
      lbPartner?.longestStreak,
      today?.streak.partner?.longestStreak ?? 0
    );
    const coupleStreak = toSafeNum(
      leaderboardData?.coupleStreak,
      today?.streak.coupleStreak ?? me?.couple?.coupleStreak ?? 0
    );

    const myWorkouts = toSafeNum(
      lbMe?.weeklyWorkouts ?? lbMe?.workoutsThisWeek ?? lbMe?.workoutsCount,
      (today?.completion.workoutCompleted ? 1 : 0) +
        Math.max(0, myWeekDaysCount - (today?.completion.workoutCompleted ? 1 : 0))
    );
    const partnerWorkouts = toSafeNum(
      lbPartner?.weeklyWorkouts ??
        lbPartner?.workoutsThisWeek ??
        lbPartner?.workoutsCount,
      (today?.workout.partnerWorkoutsToday ?? 0) +
        Math.max(0, partnerWeekDaysCount)
    );

    const myMeals = toSafeNum(
      lbMe?.weeklyMeals ?? lbMe?.mealsThisWeek ?? lbMe?.mealsCount,
      today?.diet.loggedSlotsCount ?? 0
    );
    const partnerMeals = toSafeNum(
      lbPartner?.weeklyMeals ??
        lbPartner?.mealsThisWeek ??
        lbPartner?.mealsCount,
      0
    );

    const myWaterMl = toSafeNum(
      lbMe?.weeklyWaterMl ?? lbMe?.waterMlThisWeek,
      today?.water.totalMl ?? 0
    );
    const partnerWaterMl = toSafeNum(
      lbPartner?.weeklyWaterMl ?? lbPartner?.waterMlThisWeek,
      0
    );
    const myWaterDays = toSafeNum(
      lbMe?.weeklyWaterDays ?? lbMe?.waterDaysThisWeek,
      (today?.water.totalMl ?? 0) >=
        (today?.water.goalMl ?? me?.user?.dailyWaterGoalMl ?? 2000)
        ? 1
        : 0
    );
    const partnerWaterDays = toSafeNum(
      lbPartner?.weeklyWaterDays ?? lbPartner?.waterDaysThisWeek,
      0
    );

    const myScore = toSafeNum(
      lbMe?.weeklyScore ?? lbMe?.score,
      myStreak * 15 + myWorkouts * 20 + myWeekDaysCount * 10
    );
    const partnerScore = toSafeNum(
      lbPartner?.weeklyScore ?? lbPartner?.score,
      partner || lbPartner
        ? partnerStreak * 15 + partnerWorkouts * 20 + partnerWeekDaysCount * 10
        : 0
    );

    const myFlags =
      Array.isArray(lbMe?.weekActiveFlags) && lbMe.weekActiveFlags.length === 7
        ? lbMe.weekActiveFlags
        : myFallbackFlags;
    const partnerFlags =
      Array.isArray(lbPartner?.weekActiveFlags) &&
      lbPartner.weekActiveFlags.length === 7
        ? lbPartner.weekActiveFlags
        : partnerFallbackFlags;

    const myFirstName =
      lbMe?.displayName?.split(" ")[0] ??
      lbMe?.name?.split(" ")[0] ??
      me?.user?.displayName?.split(" ")[0] ??
      today?.user.displayName?.split(" ")[0] ??
      "Você";
    const partnerFirstName =
      lbPartner?.displayName?.split(" ")[0] ??
      lbPartner?.name?.split(" ")[0] ??
      partner?.displayName?.split(" ")[0] ??
      "Seu Par";

    const meParticipant: PodiumParticipant = {
      id: lbMe?.id ?? meId,
      kind: "me",
      name: myFirstName,
      avatarUrl:
        lbMe?.avatarUrl ?? me?.user?.avatarUrl ?? today?.user.avatarUrl ?? null,
      currentStreak: myStreak,
      longestStreak: myLongest,
      weeklyScore: myScore,
      weeklyWorkouts: myWorkouts,
      weeklyMeals: myMeals,
      weeklyWaterMl: myWaterMl,
      weeklyWaterDays: myWaterDays,
      weekActiveFlags: myFlags,
    };

    const hasPartner = Boolean(
      (leaderboardData?.paired ?? isPairedCouple) && (partner || lbPartner)
    );

    const partnerParticipant: PodiumParticipant = hasPartner
      ? {
          id: lbPartner?.id ?? partnerId ?? "partner",
          kind: "partner",
          name: partnerFirstName,
          avatarUrl: lbPartner?.avatarUrl ?? partner?.avatarUrl ?? null,
          currentStreak: partnerStreak,
          longestStreak: partnerLongest,
          weeklyScore: partnerScore,
          weeklyWorkouts: partnerWorkouts,
          weeklyMeals: partnerMeals,
          weeklyWaterMl: partnerWaterMl,
          weeklyWaterDays: partnerWaterDays,
          weekActiveFlags: partnerFlags,
        }
      : {
          id: "partner-invite",
          kind: "partner",
          name: "Convidar par",
          avatarUrl: null,
          currentStreak: 0,
          longestStreak: 0,
          weeklyScore: 0,
          weeklyWorkouts: 0,
          weeklyMeals: 0,
          weeklyWaterMl: 0,
          weeklyWaterDays: 0,
          weekActiveFlags: [false, false, false, false, false, false, false],
          isInvitePlaceholder: true,
        };

    const ranked: PodiumParticipant[] = hasPartner
      ? [meParticipant, partnerParticipant].sort((a, b) => {
          if (b.weeklyScore !== a.weeklyScore) {
            return b.weeklyScore - a.weeklyScore;
          }
          if (b.currentStreak !== a.currentStreak) {
            return b.currentStreak - a.currentStreak;
          }
          if (b.weeklyWorkouts !== a.weeklyWorkouts) {
            return b.weeklyWorkouts - a.weeklyWorkouts;
          }
          return a.kind === "me" ? -1 : 1;
        })
      : [meParticipant, partnerParticipant];

    const apolloBenchmarkScore = toSafeNum(
      leaderboardData?.apolloBenchmarkScore ?? leaderboardData?.apolloGoalScore,
      100
    );

    return {
      ranked,
      hasPartner,
      me: meParticipant,
      partner: partnerParticipant,
      coupleStreak,
      apolloBenchmarkScore,
    };
  }, [isPairedCouple, leaderboardData, me, partner, today]);

  const duelSharePayload: ShareCardPayload = useMemo(() => {
    const now = new Date();
    const dateLabel = new Intl.DateTimeFormat("pt-BR", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(now);
    const weekdayLabel = new Intl.DateTimeFormat("pt-BR", {
      weekday: "long",
    }).format(now);

    const meStats = leaderboardStats.me;
    const partnerStats = leaderboardStats.partner;
    const hasPartner = leaderboardStats.hasPartner;

    return {
      kind: "streak",
      title: hasPartner
        ? `${meStats.name} ${meStats.weeklyScore} × ${partnerStats.weeklyScore} ${partnerStats.name}`
        : `${meStats.name} · ${meStats.weeklyScore} pts`,
      subtitle: hasPartner
        ? `${meStats.weeklyWorkouts} vs ${partnerStats.weeklyWorkouts} treinos · Duelo semanal`
        : `${meStats.weeklyWorkouts} treinos · Meta semanal Tandem`,
      dateLabel,
      weekdayLabel,
      heroValue: `${
        leaderboardStats.coupleStreak > 0
          ? leaderboardStats.coupleStreak
          : meStats.currentStreak
      }`,
      heroUnit:
        leaderboardStats.coupleStreak > 0
          ? "dias em dupla"
          : "dias de sequência",
      metrics: hasPartner
        ? [
            { label: meStats.name, value: `${meStats.weeklyScore} pts` },
            {
              label: partnerStats.name,
              value: `${partnerStats.weeklyScore} pts`,
            },
            {
              label: "Treinos",
              value: `${meStats.weeklyWorkouts}×${partnerStats.weeklyWorkouts}`,
            },
            { label: "Dupla", value: `${leaderboardStats.coupleStreak}d` },
          ]
        : [
            { label: "Pontos", value: `${meStats.weeklyScore}` },
            { label: "Treinos", value: `${meStats.weeklyWorkouts}` },
            { label: "Sequência", value: `${meStats.currentStreak}d` },
          ],
      streakDays: meStats.currentStreak,
      coupleStreak:
        leaderboardStats.coupleStreak > 0
          ? leaderboardStats.coupleStreak
          : undefined,
      weekActiveFlags: meStats.weekActiveFlags,
    };
  }, [leaderboardStats]);

  return (
    <div>
      <StickyHeader
        title="Tandem"
        titleNode={<TandemLogo height={26} animated />}
        condensedTitleNode={<TandemLogo height={18} animated />}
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
                ring={meRingColor}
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
            {/* Couple Ranking Cards + Real Weekly Scoring */}
            <section
              aria-label="Ranking semanal do casal"
              className="opal-ambient-card space-y-4 overflow-hidden px-4 pt-5 pb-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-mint-text)]">
                    Ritmo Tandem
                  </span>
                  <h2 className="text-[18px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                    Ranking da semana
                  </h2>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="font-lcd inline-flex items-center gap-1 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 py-1 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                    <AppIcon name="flame" filled size={13} />
                    <AnimatedNumber value={leaderboardStats.coupleStreak} />d
                    dupla
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {leaderboardStats.ranked.map((participant, idx) => {
                  const rank = idx + 1;
                  const isFirst = rank === 1;
                  return (
                    <motion.div
                      key={participant.id}
                      initial={
                        prefersReducedMotion
                          ? false
                          : { opacity: 0, y: 14, scale: 0.97 }
                      }
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : {
                              type: "spring",
                              stiffness: 340,
                              damping: 26,
                              delay: idx * 0.06,
                            }
                      }
                      className={`glass-surface relative flex min-w-0 flex-col items-center justify-between gap-2.5 rounded-[22px] border p-3.5 text-center ${
                        isFirst && !participant.isInvitePlaceholder
                          ? "border-[var(--accent-mint-border)] bg-gradient-to-b from-[var(--accent-mint-soft)] via-[var(--surface-2)] to-[var(--surface-1)]"
                          : "border-[var(--border-hairline)] bg-[var(--surface-2)]"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-1">
                        <span
                          className={`font-lcd rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            isFirst && !participant.isInvitePlaceholder
                              ? "bg-[var(--accent-solid-bg)] text-[var(--accent-solid-fg)]"
                              : "bg-[var(--surface-3)] text-[var(--text-primary)]"
                          }`}
                        >
                          {rank}º
                        </span>

                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">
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
                          <span className="font-lcd">
                            {participant.currentStreak}d
                          </span>
                        </span>
                      </div>

                      <UserAvatar
                        src={participant.avatarUrl}
                        name={participant.name}
                        size={52}
                        ring={
                          participant.isInvitePlaceholder
                            ? "none"
                            : participant.kind === "me"
                              ? meRingColor
                              : partnerRingColor
                        }
                      />

                      <div className="min-w-0 w-full">
                        <span className="block truncate text-[14px] font-bold text-[var(--text-primary)]">
                          {participant.name}
                        </span>

                        {participant.isInvitePlaceholder ? (
                          <Link
                            href="/perfil"
                            onClick={() => triggerHaptic("light")}
                            className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 text-[12px] font-semibold text-[var(--accent-mint-text)]"
                          >
                            Convidar par
                          </Link>
                        ) : (
                          <>
                            <div className="mt-1 flex items-baseline justify-center gap-1">
                              <span className="font-lcd text-[24px] font-extrabold tracking-tight text-[var(--text-primary)]">
                                <AnimatedNumber value={participant.weeklyScore} />
                              </span>
                              <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                                pts
                              </span>
                            </div>
                            <span className="font-lcd mt-1 inline-flex items-center gap-1 rounded-full bg-[var(--surface-3)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                              <AppIcon name="dumbbell" size={11} />
                              <span>
                                {participant.weeklyWorkouts}{" "}
                                {participant.weeklyWorkouts === 1
                                  ? "treino"
                                  : "treinos"}
                              </span>
                            </span>
                          </>
                        )}
                      </div>
                    </motion.div>
                  );
                })}
              </div>

              <motion.button
                type="button"
                whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                onClick={() => {
                  triggerHaptic("light");
                  setDuelShareOpen(true);
                }}
                className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
              >
                <AppIcon name="share" size={15} />
                <span>Compartilhar Duelo (.PNG)</span>
              </motion.button>
            </section>

            {/* Real Head-to-Head Consistency Comparison */}
            <GroupedSection title="Comparativo de Consistência">
              {(
                [
                  {
                    key: "workouts",
                    label: "Treinos na semana",
                    icon: "dumbbell" as const,
                    tone: "mint" as const,
                    meVal: leaderboardStats.me.weeklyWorkouts,
                    partnerVal: leaderboardStats.partner.weeklyWorkouts,
                    unit: "",
                    target: Math.max(
                      5,
                      leaderboardStats.me.weeklyWorkouts,
                      leaderboardStats.partner.weeklyWorkouts
                    ),
                  },
                  {
                    key: "meals",
                    label: "Refeições na semana",
                    icon: "utensils" as const,
                    tone: "mint" as const,
                    meVal: leaderboardStats.me.weeklyMeals,
                    partnerVal: leaderboardStats.partner.weeklyMeals,
                    unit: "",
                    target: Math.max(
                      14,
                      leaderboardStats.me.weeklyMeals,
                      leaderboardStats.partner.weeklyMeals
                    ),
                  },
                  {
                    key: "water",
                    label: "Água na semana",
                    icon: "drop" as const,
                    tone: "violet" as const,
                    meVal:
                      leaderboardStats.me.weeklyWaterMl > 0
                        ? Math.round((leaderboardStats.me.weeklyWaterMl / 1000) * 10) /
                          10
                        : leaderboardStats.me.weeklyWaterDays,
                    partnerVal:
                      leaderboardStats.partner.weeklyWaterMl > 0
                        ? Math.round(
                            (leaderboardStats.partner.weeklyWaterMl / 1000) * 10
                          ) / 10
                        : leaderboardStats.partner.weeklyWaterDays,
                    unit:
                      leaderboardStats.me.weeklyWaterMl > 0 ||
                      leaderboardStats.partner.weeklyWaterMl > 0
                        ? "L"
                        : "d",
                    target:
                      leaderboardStats.me.weeklyWaterMl > 0 ||
                      leaderboardStats.partner.weeklyWaterMl > 0
                        ? Math.max(
                            14,
                            leaderboardStats.me.weeklyWaterMl / 1000,
                            leaderboardStats.partner.weeklyWaterMl / 1000
                          )
                        : 7,
                  },
                  {
                    key: "streak",
                    label: "Sequência ativa",
                    icon: "flame" as const,
                    tone: "peach" as const,
                    meVal: leaderboardStats.me.currentStreak,
                    partnerVal: leaderboardStats.partner.currentStreak,
                    unit: "d",
                    target: Math.max(
                      7,
                      leaderboardStats.me.currentStreak,
                      leaderboardStats.partner.currentStreak
                    ),
                  },
                  {
                    key: "record",
                    label: "Recorde pessoal",
                    icon: "trendUp" as const,
                    tone: "mint" as const,
                    meVal: leaderboardStats.me.longestStreak,
                    partnerVal: leaderboardStats.partner.longestStreak,
                    unit: "d",
                    target: Math.max(
                      7,
                      leaderboardStats.me.longestStreak,
                      leaderboardStats.partner.longestStreak
                    ),
                  },
                ] as const
              ).map((row) => {
                const mePct = Math.min(
                  100,
                  Math.round((row.meVal / Math.max(1, row.target)) * 100)
                );
                const partnerPct = Math.min(
                  100,
                  Math.round((row.partnerVal / Math.max(1, row.target)) * 100)
                );
                const iconBg =
                  row.tone === "violet"
                    ? "bg-[var(--accent-violet-soft)] text-[var(--accent-violet)]"
                    : row.tone === "peach"
                      ? "bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]"
                      : "bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]";

                return (
                  <div
                    key={row.key}
                    className="flex items-center justify-between gap-3 px-4 py-3.5"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${iconBg}`}
                      >
                        <AppIcon
                          name={row.icon}
                          filled={row.icon === "flame" || row.icon === "drop"}
                          size={18}
                        />
                      </span>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                            {row.label}
                          </span>
                          <span className="font-lcd shrink-0 text-[12px] text-[var(--text-secondary)]">
                            {leaderboardStats.me.name}: {row.meVal}
                            {row.unit}
                            {leaderboardStats.hasPartner
                              ? ` · ${leaderboardStats.partner.name}: ${row.partnerVal}${row.unit}`
                              : ""}
                          </span>
                        </div>
                        <div className="space-y-1">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                            <div
                              className="h-full rounded-full bg-[var(--accent-mint)]"
                              style={{ width: `${mePct}%` }}
                            />
                          </div>
                          {leaderboardStats.hasPartner && (
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                              <div
                                className="h-full rounded-full bg-[var(--accent-violet)]"
                                style={{ width: `${partnerPct}%` }}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    <CircularMetricRing
                      percent={mePct}
                      tone={row.tone}
                      prefersReducedMotion={prefersReducedMotion}
                    />
                  </div>
                );
              })}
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
                      ring={meRingColor}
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
                      ring={partnerRingColor}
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
                ring={meRingColor}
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

      <ShareCardGallerySheet
        open={duelShareOpen}
        onClose={() => setDuelShareOpen(false)}
        payload={duelSharePayload}
      />
    </div>
  );
}
