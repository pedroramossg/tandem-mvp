"use client";

import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { ShareCardGallerySheet } from "@/components/share/ShareCardGallerySheet";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, type AppIconName } from "@/components/ui/AppIcon";
import { Skeleton } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { triggerHaptic } from "@/lib/haptics";
import type {
  ShareCardExerciseLine,
  ShareCardPayload,
} from "@/lib/share/story-card-renderer";
import { normalizeAvatarRingColor } from "@/lib/theme/appearance";
import {
  CARDIO_ACTIVITIES,
  JIUJITSU_SESSION_TYPES,
  formatPaceMinPerKm,
  formatWorkoutSessionSummary,
  getModalityLabel,
  normalizeWorkoutModality,
  parseSessionDetails,
} from "@/lib/workouts/modalities";
import type {
  CardioWorkoutDetails,
  FeedPostClientItem,
  FeedPostType,
  JiuJitsuWorkoutDetails,
  ReactionType,
  WorkoutModality,
} from "@/lib/types/app";

const MODALITY_ICONS: Record<WorkoutModality, AppIconName> = {
  strength: "dumbbell",
  cardio: "activity",
  jiujitsu: "kimono",
};

const REACTION_CHOICES: ReadonlyArray<{
  type: ReactionType;
  label: string;
  icon: AppIconName;
  accentClass: string;
}> = [
  {
    type: "heart",
    label: "Amei",
    icon: "heart",
    accentClass: "text-[var(--status-danger)]",
  },
  {
    type: "flame",
    label: "Fogo",
    icon: "flame",
    accentClass: "text-[var(--accent-peach)]",
  },
  {
    type: "clap",
    label: "Parabéns",
    icon: "clap",
    accentClass: "text-[var(--accent-mint-text)]",
  },
  {
    type: "flex",
    label: "Força",
    icon: "flex",
    accentClass: "text-[var(--accent-violet)]",
  },
];

const POST_TYPE_LABELS: Record<
  FeedPostType,
  { label: string; icon: AppIconName }
> = {
  meal: { label: "Refeição", icon: "utensils" },
  workout: { label: "Treino", icon: "dumbbell" },
  streak: { label: "Streak", icon: "flame" },
  chat: { label: "Recado", icon: "chat" },
};

interface NormalizedExerciseSummary {
  name: string;
  setsCount: number;
  bestWeightKg: number | null;
  totalReps: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function toNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function hasMacroMetadata(meta: Record<string, unknown>): boolean {
  return (
    toFiniteNumber(meta.calories) !== null ||
    toFiniteNumber(meta.proteinG) !== null ||
    toFiniteNumber(meta.carbsG) !== null ||
    toFiniteNumber(meta.fatG) !== null ||
    Array.isArray(meta.items) ||
    toNonEmptyString(meta.mealTitle) !== null
  );
}

function hasStrengthExercisesMetadata(meta: Record<string, unknown>): boolean {
  return (
    (Array.isArray(meta.exercises) && meta.exercises.length > 0) ||
    (Array.isArray(meta.sets) && meta.sets.length > 0)
  );
}

function extractPostDetailMetadata(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) return {};
  const postObj = isRecord(payload.post) ? payload.post : payload;
  const nestedMeta = isRecord(postObj.metadata)
    ? postObj.metadata
    : isRecord(payload.metadata)
      ? payload.metadata
      : {};

  const merged: Record<string, unknown> = { ...nestedMeta };
  const macrosObj = isRecord(postObj.macros)
    ? postObj.macros
    : isRecord(payload.macros)
      ? payload.macros
      : null;

  if (macrosObj) {
    for (const macroKey of ["calories", "proteinG", "carbsG", "fatG"] as const) {
      if (merged[macroKey] === undefined && macrosObj[macroKey] !== undefined) {
        merged[macroKey] = macrosObj[macroKey];
      }
    }
  }

  const passthroughKeys = [
    "calories",
    "proteinG",
    "carbsG",
    "fatG",
    "items",
    "mealTitle",
    "slotName",
    "isFreeMeal",
    "modality",
    "details",
    "durationSeconds",
    "totalVolumeKg",
    "setsCount",
    "exercises",
    "sets",
    "notes",
    "title",
    "streakDays",
    "currentStreak",
    "coupleStreak",
    "coupleDays",
    "weekActiveFlags",
  ] as const;

  for (const key of passthroughKeys) {
    if (merged[key] === undefined && postObj[key] !== undefined) {
      merged[key] = postObj[key];
    } else if (merged[key] === undefined && payload[key] !== undefined) {
      merged[key] = payload[key];
    }
  }

  return merged;
}

function parseWorkoutExercises(
  meta: Record<string, unknown>
): NormalizedExerciseSummary[] {
  if (Array.isArray(meta.exercises)) {
    const parsed: NormalizedExerciseSummary[] = [];
    for (const rawItem of meta.exercises) {
      if (!isRecord(rawItem)) continue;
      const name =
        toNonEmptyString(rawItem.name) ??
        toNonEmptyString(rawItem.exerciseName) ??
        toNonEmptyString(rawItem.title);
      if (!name) continue;

      if (Array.isArray(rawItem.sets)) {
        const setsArr = rawItem.sets.filter(isRecord);
        const completedSets = setsArr.filter((s) => s.completed !== false);
        const workingSets = completedSets.filter((s) => s.isWarmup !== true);
        const sourceSets =
          workingSets.length > 0 ? workingSets : completedSets;

        let bestWeightKg: number | null = null;
        let totalReps = 0;
        for (const s of sourceSets) {
          const w = toFiniteNumber(s.weightKg);
          const r = toFiniteNumber(s.reps);
          if (w !== null && (bestWeightKg === null || w > bestWeightKg)) {
            bestWeightKg = w;
          }
          if (r !== null && r > 0) {
            totalReps += Math.round(r);
          }
        }
        parsed.push({
          name,
          setsCount: sourceSets.length,
          bestWeightKg,
          totalReps,
        });
        continue;
      }

      const setsCount =
        toFiniteNumber(rawItem.setsCount) ??
        toFiniteNumber(rawItem.sets) ??
        0;
      const bestWeightKg =
        toFiniteNumber(rawItem.bestWeightKg) ??
        toFiniteNumber(rawItem.bestKg) ??
        toFiniteNumber(rawItem.maxWeightKg);
      const totalReps =
        toFiniteNumber(rawItem.totalReps) ?? toFiniteNumber(rawItem.reps) ?? 0;

      parsed.push({
        name,
        setsCount: Math.max(0, Math.round(setsCount)),
        bestWeightKg,
        totalReps: Math.max(0, Math.round(totalReps)),
      });
    }
    if (parsed.length > 0) {
      return parsed;
    }
  }

  if (Array.isArray(meta.sets)) {
    const grouped = new Map<
      string,
      { setsCount: number; bestWeightKg: number | null; totalReps: number }
    >();
    for (const rawSet of meta.sets) {
      if (!isRecord(rawSet)) continue;
      if (rawSet.completed === false) continue;
      const name =
        toNonEmptyString(rawSet.exerciseName) ?? toNonEmptyString(rawSet.name);
      if (!name) continue;

      const current = grouped.get(name) ?? {
        setsCount: 0,
        bestWeightKg: null,
        totalReps: 0,
      };
      const weight = toFiniteNumber(rawSet.weightKg);
      const reps = toFiniteNumber(rawSet.reps);
      current.setsCount += 1;
      if (
        weight !== null &&
        (current.bestWeightKg === null || weight > current.bestWeightKg)
      ) {
        current.bestWeightKg = weight;
      }
      if (reps !== null && reps > 0) {
        current.totalReps += Math.round(reps);
      }
      grouped.set(name, current);
    }

    return Array.from(grouped.entries()).map(([name, stats]) => ({
      name,
      setsCount: stats.setsCount,
      bestWeightKg: stats.bestWeightKg,
      totalReps: stats.totalReps,
    }));
  }

  return [];
}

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

function formatWeightMetric(weightKg: number | null): string {
  if (weightKg === null || weightKg <= 0) return "Peso corporal";
  const rounded = Math.round(weightKg * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} kg`;
}

function parseWeekActiveFlags(value: unknown): boolean[] | undefined {
  if (!Array.isArray(value) || value.length !== 7) return undefined;
  return value.map(Boolean);
}

function buildSharePayloadFromPost(
  post: FeedPostClientItem,
  meta: Record<string, unknown>
): ShareCardPayload {
  const parsedDate = new Date(post.createdAt);
  const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
  const dateLabel = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(safeDate);
  const weekdayLabel = new Intl.DateTimeFormat("pt-BR", {
    weekday: "long",
  }).format(safeDate);

  const metaStreakRaw =
    toFiniteNumber(meta.streakDays) ?? toFiniteNumber(meta.currentStreak);
  const metaStreakDays =
    metaStreakRaw !== null && metaStreakRaw > 0
      ? Math.round(metaStreakRaw)
      : undefined;
  const metaCoupleRaw =
    toFiniteNumber(meta.coupleStreak) ?? toFiniteNumber(meta.coupleDays);
  const metaCoupleStreak =
    metaCoupleRaw !== null && metaCoupleRaw > 0
      ? Math.round(metaCoupleRaw)
      : undefined;
  const metaWeekActiveFlags = parseWeekActiveFlags(meta.weekActiveFlags);

  if (post.postType === "workout") {
    const modality = normalizeWorkoutModality(meta.modality);
    const details = parseSessionDetails(modality, meta.details);
    const durationSec = toFiniteNumber(meta.durationSeconds);
    const durationMin =
      durationSec !== null && durationSec > 0
        ? Math.max(1, Math.round(durationSec / 60))
        : null;
    const volumeKg = toFiniteNumber(meta.totalVolumeKg);
    const setsCount = toFiniteNumber(meta.setsCount);
    const parsedExercises =
      modality === "strength" ? parseWorkoutExercises(meta) : [];
    const exercises: ShareCardExerciseLine[] = parsedExercises.map((ex) => ({
      name: ex.name,
      setsCount: ex.setsCount,
      bestWeightKg: ex.bestWeightKg ?? 0,
      totalReps: ex.totalReps,
    }));

    const title =
      toNonEmptyString(meta.title) ??
      toNonEmptyString(post.caption) ??
      getModalityLabel(modality);
    const subtitle = `${post.authorName} · ${getModalityLabel(modality)}`;

    const cardio = details as CardioWorkoutDetails;
    const bjj = details as JiuJitsuWorkoutDetails;
    const distanceKm =
      modality === "cardio" ? toFiniteNumber(cardio.distanceKm) : null;
    const caloriesKcal =
      modality === "cardio" ? toFiniteNumber(cardio.caloriesKcal) : null;
    const rounds = modality === "jiujitsu" ? toFiniteNumber(bjj.rounds) : null;

    const totalSetsVal =
      setsCount !== null
        ? Math.round(setsCount)
        : exercises.reduce((sum, ex) => sum + ex.setsCount, 0);

    const metrics: Array<{ label: string; value: string }> = [];
    if (modality === "cardio") {
      if (durationMin !== null && durationMin > 0) {
        metrics.push({ label: "Duração", value: `${durationMin}m` });
      }
      if (distanceKm !== null && distanceKm > 0) {
        metrics.push({
          label: "Distância",
          value: `${distanceKm.toFixed(1).replace(/\.0$/, "")}km`,
        });
      }
      if (caloriesKcal !== null && caloriesKcal > 0) {
        metrics.push({ label: "Calorias", value: `${Math.round(caloriesKcal)}` });
      } else if (durationMin !== null && durationMin > 0) {
        metrics.push({
          label: "Calorias",
          value: `${Math.round(durationMin * 6.5)}`,
        });
      }
    } else if (modality === "jiujitsu") {
      if (durationMin !== null && durationMin > 0) {
        metrics.push({ label: "Duração", value: `${durationMin}m` });
      }
      if (rounds !== null && rounds > 0) {
        metrics.push({ label: "Rounds", value: `${Math.round(rounds)}` });
      }
      metrics.push({
        label: "Estilo",
        value: bjj.style === "nogi" ? "No-Gi" : "Gi",
      });
    } else {
      if (volumeKg !== null && volumeKg > 0) {
        metrics.push({ label: "Volume", value: `${Math.round(volumeKg)}kg` });
      }
      if (totalSetsVal > 0) {
        metrics.push({ label: "Séries", value: `${totalSetsVal}` });
      }
      if (durationMin !== null && durationMin > 0) {
        metrics.push({ label: "Duração", value: `${durationMin}m` });
      }
      if (metrics.length === 0 && exercises.length > 0) {
        metrics.push({ label: "Exercícios", value: `${exercises.length}` });
      }
    }

    if (metrics.length === 0) {
      metrics.push({ label: "Modalidade", value: getModalityLabel(modality) });
    }

    return {
      kind: "workout",
      title,
      subtitle,
      dateLabel,
      weekdayLabel,
      heroValue:
        durationMin !== null && durationMin > 0
          ? `${durationMin}`
          : totalSetsVal > 0
            ? `${totalSetsVal}`
            : exercises.length > 0
              ? `${exercises.length}`
              : "Treino",
      heroUnit:
        durationMin !== null && durationMin > 0
          ? "min de treino"
          : totalSetsVal > 0
            ? "séries"
            : exercises.length > 0
              ? "exercícios"
              : getModalityLabel(modality),
      metrics,
      exercises: exercises.length > 0 ? exercises : undefined,
      userName: post.authorName,
      streakDays: metaStreakDays,
      coupleStreak: metaCoupleStreak,
      weekActiveFlags: metaWeekActiveFlags,
    };
  }

  if (post.postType === "meal") {
    const title =
      toNonEmptyString(meta.mealTitle) ??
      toNonEmptyString(post.caption) ??
      "Refeição";
    const slotName = toNonEmptyString(meta.slotName);
    const subtitle = slotName
      ? `${post.authorName} · ${slotName}`
      : `${post.authorName} · Dieta`;
    const caloriesKcal = toFiniteNumber(meta.calories);
    const proteinG = toFiniteNumber(meta.proteinG);
    const carbsG = toFiniteNumber(meta.carbsG);
    const fatG = toFiniteNumber(meta.fatG);
    const mealItems = Array.isArray(meta.items)
      ? meta.items
          .map((item) => toNonEmptyString(item))
          .filter((item): item is string => item !== null)
      : [];

    const metrics: Array<{ label: string; value: string }> = [];
    if (caloriesKcal !== null && caloriesKcal > 0) {
      metrics.push({ label: "Calorias", value: `${Math.round(caloriesKcal)}` });
    }
    if (proteinG !== null && proteinG > 0) {
      metrics.push({ label: "Proteína", value: `${Math.round(proteinG)}g` });
    }
    if (carbsG !== null && carbsG > 0) {
      metrics.push({ label: "Carbo", value: `${Math.round(carbsG)}g` });
    }
    if (fatG !== null && fatG > 0) {
      metrics.push({ label: "Gordura", value: `${Math.round(fatG)}g` });
    }
    if (metrics.length === 0) {
      metrics.push({
        label: "Status",
        value: meta.isFreeMeal === true ? "Livre" : "Registrado",
      });
    }

    const hasCalories = caloriesKcal !== null && caloriesKcal > 0;

    return {
      kind: "diet",
      title,
      subtitle,
      dateLabel,
      weekdayLabel,
      heroValue: hasCalories
        ? `${Math.round(caloriesKcal)}`
        : `${Math.max(1, mealItems.length)}`,
      heroUnit: hasCalories
        ? "kcal"
        : mealItems.length === 1
          ? "item"
          : "itens",
      metrics,
      items: mealItems.length > 0 ? mealItems : undefined,
      userName: post.authorName,
      streakDays: metaStreakDays,
      coupleStreak: metaCoupleStreak,
      weekActiveFlags: metaWeekActiveFlags,
    };
  }

  const streakDays = metaStreakDays ?? 1;
  const coupleStreak = metaCoupleStreak;
  const title =
    toNonEmptyString(meta.title) ??
    toNonEmptyString(post.caption) ??
    (post.postType === "streak"
      ? `${coupleStreak ?? streakDays} dias de sequência`
      : `Momento de ${post.authorName}`);
  const subtitle =
    post.postType === "streak"
      ? `${post.authorName} · Operação Foguinho`
      : `${post.authorName} · Tandem`;

  const metrics: Array<{ label: string; value: string }> = [
    { label: "Sequência", value: `${streakDays}d` },
  ];
  if (coupleStreak !== undefined) {
    metrics.push({ label: "Dupla", value: `${coupleStreak}d` });
  }

  return {
    kind: "streak",
    title,
    subtitle,
    dateLabel,
    weekdayLabel,
    heroValue: `${Math.max(streakDays, coupleStreak ?? 0)}`,
    heroUnit: coupleStreak !== undefined ? "dias juntos" : "dias seguidos",
    metrics,
    userName: post.authorName,
    streakDays,
    coupleStreak,
    coupleDays: coupleStreak,
    weekActiveFlags: metaWeekActiveFlags,
  };
}

export interface FeedListProps {
  items: FeedPostClientItem[];
  currentUserId: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onToggleReaction: (postId: string, reaction: ReactionType) => void;
  onAddComment: (postId: string, body: string) => Promise<boolean>;
  onDeletePost?: (postId: string) => Promise<boolean>;
}

export function FeedList({
  items,
  currentUserId,
  hasMore,
  loadingMore,
  onLoadMore,
  onToggleReaction,
  onAddComment,
  onDeletePost,
}: FeedListProps) {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const listRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>(
    {}
  );
  const [submittingComments, setSubmittingComments] = useState<
    Record<string, boolean>
  >({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingPostId, setDeletingPostId] = useState<string | null>(null);
  const deleteConfirmRef = useRef<HTMLDivElement | null>(null);

  const [openReactionPickerPostId, setOpenReactionPickerPostId] = useState<
    string | null
  >(null);
  const reactionPickerRef = useRef<HTMLDivElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);

  const [lightboxPost, setLightboxPost] = useState<FeedPostClientItem | null>(
    null
  );
  const [detailSheet, setDetailSheet] = useState<{
    post: FeedPostClientItem;
    kind: "macros" | "workout";
  } | null>(null);
  const [detailMetadataByPostId, setDetailMetadataByPostId] = useState<
    Record<string, Record<string, unknown>>
  >({});
  const [detailLoadingPostId, setDetailLoadingPostId] = useState<string | null>(
    null
  );
  const detailAbortRef = useRef<AbortController | null>(null);

  const [sharePayload, setSharePayload] = useState<ShareCardPayload | null>(
    null
  );
  const [sharingPostId, setSharingPostId] = useState<string | null>(null);
  const [savingRoutine, setSavingRoutine] = useState(false);
  const [routineSavedMessage, setRoutineSavedMessage] = useState<string | null>(
    null
  );
  const [routineSaveError, setRoutineSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        deleteConfirmRef.current &&
        !deleteConfirmRef.current.contains(event.target as Node)
      ) {
        setConfirmDeleteId(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [confirmDeleteId]);

  useEffect(() => {
    if (!lightboxPost) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLightboxPost(null);
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [lightboxPost]);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      detailAbortRef.current?.abort();
      clearLongPressTimer();
    };
  }, [clearLongPressTimer]);

  useEffect(() => {
    if (!openReactionPickerPostId) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        reactionPickerRef.current &&
        !reactionPickerRef.current.contains(event.target as Node)
      ) {
        setOpenReactionPickerPostId(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenReactionPickerPostId(null);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openReactionPickerPostId]);

  useEffect(() => {
    const syncMargin = () => {
      if (listRef.current) {
        setScrollMargin(listRef.current.offsetTop);
      }
    };
    syncMargin();

    if (
      typeof ResizeObserver === "function" &&
      listRef.current?.parentElement
    ) {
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

  const measureRow = useCallback(
    (index: number) => {
      if (typeof window === "undefined") return;
      window.requestAnimationFrame(() => {
        const rowEl = listRef.current?.querySelector(
          `[data-index="${index}"]`
        );
        if (rowEl) {
          virtualizer.measureElement(rowEl);
        }
      });
    },
    [virtualizer]
  );

  const handleToggleComposer = (postId: string, rowIndex: number) => {
    triggerHaptic("light");
    setOpenComments((prev) => ({
      ...prev,
      [postId]: !prev[postId],
    }));
    measureRow(rowIndex);
  };

  const handleSubmitComment = async (postId: string, rowIndex: number) => {
    const draft = (commentDrafts[postId] ?? "").trim();
    if (!draft || submittingComments[postId]) return;

    setSubmittingComments((prev) => ({ ...prev, [postId]: true }));
    try {
      const ok = await onAddComment(postId, draft);
      if (ok) {
        setCommentDrafts((prev) => ({ ...prev, [postId]: "" }));
        measureRow(rowIndex);
      }
    } finally {
      setSubmittingComments((prev) => ({ ...prev, [postId]: false }));
    }
  };

  const handleConfirmDelete = async (postId: string) => {
    if (!onDeletePost || deletingPostId) return;
    setDeletingPostId(postId);
    try {
      const ok = await onDeletePost(postId);
      if (ok) {
        setConfirmDeleteId(null);
      }
    } finally {
      setDeletingPostId(null);
    }
  };

  const handleOpenDetailSheet = useCallback(
    async (post: FeedPostClientItem, kind: "macros" | "workout") => {
      triggerHaptic("light");
      setRoutineSavedMessage(null);
      setRoutineSaveError(null);
      setDetailSheet({ post, kind });

      const cachedMeta = detailMetadataByPostId[post.id];
      const mergedMeta: Record<string, unknown> = {
        ...(isRecord(post.metadata) ? post.metadata : {}),
        ...(cachedMeta ?? {}),
      };

      const needsFetch =
        kind === "macros"
          ? !cachedMeta && !hasMacroMetadata(mergedMeta)
          : !cachedMeta &&
            normalizeWorkoutModality(mergedMeta.modality) === "strength" &&
            !hasStrengthExercisesMetadata(mergedMeta);

      if (!needsFetch) {
        setDetailLoadingPostId(null);
        return;
      }

      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      setDetailLoadingPostId(post.id);

      try {
        const res = await fetch(`/api/social/posts/${post.id}`, {
          method: "GET",
          signal: controller.signal,
        });
        if (!res.ok) return;

        const payload: unknown = await res.json().catch(() => null);
        const fetchedMeta = extractPostDetailMetadata(payload);
        if (!controller.signal.aborted) {
          setDetailMetadataByPostId((prev) => ({
            ...prev,
            [post.id]: {
              ...(isRecord(post.metadata) ? post.metadata : {}),
              ...fetchedMeta,
            },
          }));
        }
      } catch {
        // Gracefully fall back to locally available metadata
      } finally {
        if (!controller.signal.aborted) {
          setDetailLoadingPostId((prev) => (prev === post.id ? null : prev));
        }
      }
    },
    [detailMetadataByPostId]
  );

  const handleCloseDetailSheet = useCallback(() => {
    detailAbortRef.current?.abort();
    setDetailLoadingPostId(null);
    setDetailSheet(null);
    setRoutineSavedMessage(null);
    setRoutineSaveError(null);
  }, []);

  const handleOpenShareStory = useCallback(
    async (post: FeedPostClientItem) => {
      triggerHaptic("light");
      const cachedMeta = detailMetadataByPostId[post.id];
      let resolvedMeta: Record<string, unknown> = {
        ...(isRecord(post.metadata) ? post.metadata : {}),
        ...(cachedMeta ?? {}),
      };

      const needsFetch =
        post.postType === "meal"
          ? !cachedMeta && !hasMacroMetadata(resolvedMeta)
          : post.postType === "workout"
            ? !cachedMeta &&
              normalizeWorkoutModality(resolvedMeta.modality) === "strength" &&
              !hasStrengthExercisesMetadata(resolvedMeta)
            : false;

      if (needsFetch) {
        setSharingPostId(post.id);
        try {
          const res = await fetch(`/api/social/posts/${post.id}`, {
            method: "GET",
            credentials: "include",
          });
          if (res.ok) {
            const payload: unknown = await res.json().catch(() => null);
            const fetchedMeta = extractPostDetailMetadata(payload);
            resolvedMeta = {
              ...(isRecord(post.metadata) ? post.metadata : {}),
              ...fetchedMeta,
            };
            setDetailMetadataByPostId((prev) => ({
              ...prev,
              [post.id]: resolvedMeta,
            }));
          }
        } catch {
          // Graceful fallback to post.metadata / caption
        } finally {
          setSharingPostId((prev) => (prev === post.id ? null : prev));
        }
      }

      setSharePayload(buildSharePayloadFromPost(post, resolvedMeta));
    },
    [detailMetadataByPostId]
  );

  const handleUseWorkout = useCallback(
    async (meta: Record<string, unknown>, title: string) => {
      const modality = normalizeWorkoutModality(meta.modality);
      if (modality === "cardio" || modality === "jiujitsu") {
        triggerHaptic("confirm");
        handleCloseDetailSheet();
        router.push(`/treino?modality=${modality}`);
        return;
      }

      const exercises = parseWorkoutExercises(meta);
      if (exercises.length === 0) {
        triggerHaptic("light");
        handleCloseDetailSheet();
        router.push("/treino");
        return;
      }

      if (savingRoutine) return;
      setSavingRoutine(true);
      setRoutineSaveError(null);
      setRoutineSavedMessage(null);
      triggerHaptic("light");

      const focusMuscles = Array.isArray(meta.focusMuscles)
        ? meta.focusMuscles
            .map((m) => toNonEmptyString(m))
            .filter((m): m is string => m !== null)
        : [];

      try {
        const res = await fetch("/api/workouts/routine", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            title,
            focusMuscles,
            exercises: exercises.map((ex) => ({
              name: ex.name,
              targetSets: Math.max(1, Math.min(20, ex.setsCount || 3)),
              targetReps:
                ex.setsCount > 0 && ex.totalReps > 0
                  ? String(Math.max(1, Math.round(ex.totalReps / ex.setsCount)))
                  : "8-12",
              restSeconds: 90,
            })),
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };

        if (!res.ok) {
          triggerHaptic("error");
          setRoutineSaveError(
            data.error || "Não foi possível adicionar o treino à sua rotina."
          );
          return;
        }

        triggerHaptic("confirm");
        setRoutineSavedMessage("Adicionado à sua rotina!");
      } catch {
        triggerHaptic("error");
        setRoutineSaveError("Erro de rede ao importar treino.");
      } finally {
        setSavingRoutine(false);
      }
    },
    [handleCloseDetailSheet, router, savingRoutine]
  );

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

  const activeDetailPost = detailSheet?.post ?? null;
  const activeDetailMeta: Record<string, unknown> = activeDetailPost
    ? {
        ...(isRecord(activeDetailPost.metadata)
          ? activeDetailPost.metadata
          : {}),
        ...(detailMetadataByPostId[activeDetailPost.id] ?? {}),
      }
    : {};
  const isDetailLoading =
    activeDetailPost !== null && detailLoadingPostId === activeDetailPost.id;

  const activeMealTitle =
    toNonEmptyString(activeDetailMeta.mealTitle) ??
    (detailSheet?.kind === "macros"
      ? toNonEmptyString(activeDetailPost?.caption)
      : null) ??
    "Detalhes da Refeição";
  const activeMealCalories = toFiniteNumber(activeDetailMeta.calories);
  const activeMealProtein = toFiniteNumber(activeDetailMeta.proteinG);
  const activeMealCarbs = toFiniteNumber(activeDetailMeta.carbsG);
  const activeMealFat = toFiniteNumber(activeDetailMeta.fatG);
  const activeMealIsFree = activeDetailMeta.isFreeMeal === true;
  const activeMealItems = Array.isArray(activeDetailMeta.items)
    ? activeDetailMeta.items
        .map((item) => toNonEmptyString(item))
        .filter((item): item is string => item !== null)
    : [];
  const hasAnyMealMacros =
    activeMealCalories !== null ||
    activeMealProtein !== null ||
    activeMealCarbs !== null ||
    activeMealFat !== null;

  const activeWorkoutModality = normalizeWorkoutModality(
    activeDetailMeta.modality
  );
  const activeWorkoutTitle =
    toNonEmptyString(activeDetailMeta.title) ??
    getModalityLabel(activeWorkoutModality);
  const activeWorkoutDurationSec = toFiniteNumber(
    activeDetailMeta.durationSeconds
  );
  const activeWorkoutDurationMin =
    activeWorkoutDurationSec !== null && activeWorkoutDurationSec > 0
      ? Math.max(1, Math.round(activeWorkoutDurationSec / 60))
      : null;
  const activeWorkoutVolumeKg = toFiniteNumber(activeDetailMeta.totalVolumeKg);
  const activeWorkoutSetsCount = toFiniteNumber(activeDetailMeta.setsCount);
  const activeWorkoutNotes = toNonEmptyString(activeDetailMeta.notes);
  const activeWorkoutDetails = parseSessionDetails(
    activeWorkoutModality,
    activeDetailMeta.details
  );
  const activeWorkoutExercises =
    activeWorkoutModality === "strength"
      ? parseWorkoutExercises(activeDetailMeta)
      : [];

  return (
    <div ref={listRef} className="space-y-4">
      <div
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((virtualRow) => {
          const post = items[virtualRow.index];
          if (!post) return null;

          const workoutModality: WorkoutModality =
            post.postType === "workout"
              ? normalizeWorkoutModality(post.metadata.modality)
              : "strength";
          const workoutIcon = MODALITY_ICONS[workoutModality];
          const typeMeta =
            post.postType === "workout"
              ? {
                  label: `Treino · ${getModalityLabel(workoutModality)}`,
                  icon: workoutIcon,
                }
              : POST_TYPE_LABELS[post.postType];
          const isMine =
            currentUserId !== null && post.authorId === currentUserId;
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
          const setsCount =
            typeof post.metadata.setsCount === "number"
              ? post.metadata.setsCount
              : undefined;
          const workoutDetails =
            post.postType === "workout"
              ? parseSessionDetails(workoutModality, post.metadata.details)
              : {};
          const workoutSummary =
            post.postType === "workout"
              ? formatWorkoutSessionSummary({
                  modality: workoutModality,
                  durationSeconds,
                  totalVolumeKg: volumeKg,
                  setsCount,
                  details: workoutDetails,
                })
              : null;
          const hasWorkoutStats =
            post.postType === "workout" &&
            (workoutModality === "strength"
              ? volumeKg !== null ||
                durationMin !== null ||
                setsCount !== undefined
              : durationMin !== null ||
                Object.keys(workoutDetails).length > 0);
          const workoutStatsLabel = workoutSummary
            ? workoutSummary.secondaryMetric &&
              workoutSummary.secondaryMetric !==
                getModalityLabel(workoutModality)
              ? `${workoutSummary.primaryMetric} · ${workoutSummary.secondaryMetric}`
              : workoutSummary.primaryMetric
            : "";

          const comments = post.comments ?? [];
          const commentsCount = comments.length;
          const isCommentOpen = Boolean(openComments[post.id]);
          const commentDraft = commentDrafts[post.id] ?? "";
          const isSubmittingComment = Boolean(submittingComments[post.id]);
          const isReactionPickerOpen = openReactionPickerPostId === post.id;
          const activeReactionChoices = REACTION_CHOICES.filter(
            (choice) =>
              (post.reactions.find((r) => r.reaction === choice.type)?.count ??
                0) > 0
          );
          const totalReactionsCount = post.reactions.reduce(
            (sum, r) => sum + (r.count > 0 ? r.count : 0),
            0
          );
          const myActiveChoice =
            REACTION_CHOICES.find((choice) =>
              post.reactions.some(
                (r) =>
                  r.reaction === choice.type && r.reactedByMe && r.count > 0
              )
            ) ?? null;
          const primaryReactionChoice = myActiveChoice ?? REACTION_CHOICES[0];
          const secondaryActiveChoices = activeReactionChoices.filter(
            (choice) => choice.type !== primaryReactionChoice.type
          );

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
                zIndex: isReactionPickerOpen ? 30 : 1,
                transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`,
              }}
              className="pb-3.5"
            >
              <article className="rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                {/* Fitfolio Author Header */}
                <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <UserAvatar
                      src={post.authorAvatarUrl}
                      name={post.authorName}
                      size={40}
                      ring={normalizeAvatarRingColor(
                        (
                          post as FeedPostClientItem & {
                            authorRingColor?: unknown;
                          }
                        ).authorRingColor,
                        isMine ? "mint" : "violet"
                      )}
                    />
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                          {post.authorName}
                        </span>
                        <AppIcon
                          name="checkCircle"
                          filled
                          size={14}
                          className="text-[var(--accent-mint-text)]"
                        />
                        <span className="font-lcd shrink-0 text-[12px] text-[var(--text-muted)]">
                          · {formatRelativePostTime(post.createdAt)}
                        </span>
                      </div>
                      <span className="mt-0.5 flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)]">
                        <AppIcon name={typeMeta.icon} size={12} />
                        <span className="truncate">{typeMeta.label}</span>
                      </span>
                    </div>
                  </div>

                  {isMine && onDeletePost && (
                    <div className="flex shrink-0 items-center">
                      {confirmDeleteId === post.id ? (
                        <div
                          ref={deleteConfirmRef}
                          className="flex items-center gap-1"
                        >
                          <motion.button
                            type="button"
                            disabled={deletingPostId === post.id}
                            aria-label="Confirmar apagar publicação"
                            whileTap={
                              prefersReducedMotion ? undefined : { scale: 0.96 }
                            }
                            onClick={() => void handleConfirmDelete(post.id)}
                            className="inline-flex min-h-[44px] cursor-pointer items-center gap-1 rounded-full border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-3 text-[12px] font-semibold text-[var(--status-danger)] disabled:opacity-60"
                          >
                            <AppIcon name="trash" size={13} />
                            <span>
                              {deletingPostId === post.id ? "..." : "Apagar?"}
                            </span>
                          </motion.button>
                          <button
                            type="button"
                            disabled={deletingPostId === post.id}
                            aria-label="Cancelar exclusão"
                            onClick={() => {
                              triggerHaptic("light");
                              setConfirmDeleteId(null);
                            }}
                            className="pressable-touch inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-secondary)]"
                          >
                            <AppIcon name="close" size={14} />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          aria-label="Apagar publicação"
                          onClick={() => {
                            triggerHaptic("light");
                            setConfirmDeleteId(post.id);
                          }}
                          className="pressable-touch inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--status-danger)]"
                        >
                          <AppIcon name="trash" size={15} />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {post.caption && (
                  <p className="px-4 pb-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[var(--text-primary)]">
                    {post.caption}
                  </p>
                )}

                {!post.mediaUrl &&
                  post.postType === "workout" &&
                  hasWorkoutStats && (
                    <div className="px-4 pb-3">
                      <span className="font-lcd inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-mint-soft)] px-3 py-1.5 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                        <AppIcon name={workoutIcon} size={13} />
                        <span>{workoutStatsLabel}</span>
                      </span>
                    </div>
                  )}

                {post.mediaUrl && (
                  <div className="px-4 pb-1">
                    <button
                      type="button"
                      aria-label="Ampliar foto"
                      onClick={() => {
                        triggerHaptic("light");
                        setLightboxPost(post);
                      }}
                      className="pressable-touch relative block w-full cursor-zoom-in overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)] text-left"
                    >
                      {virtualRow.index < 3 ? (
                        <img
                          src={post.mediaUrl}
                          alt={post.caption ?? `Foto de ${post.authorName}`}
                          loading="eager"
                          decoding="sync"
                          onLoad={() => measureRow(virtualRow.index)}
                          onError={() => measureRow(virtualRow.index)}
                          className="max-h-[420px] w-full object-cover"
                        />
                      ) : (
                        <img
                          src={post.mediaUrl}
                          alt={post.caption ?? `Foto de ${post.authorName}`}
                          loading="lazy"
                          decoding="async"
                          onLoad={() => measureRow(virtualRow.index)}
                          onError={() => measureRow(virtualRow.index)}
                          className="max-h-[420px] w-full object-cover"
                        />
                      )}

                      {hasWorkoutStats && (
                        <div className="glass-surface font-lcd pointer-events-none absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold text-[var(--text-primary)] shadow-[var(--shadow-glass)]">
                          <AppIcon
                            name={workoutIcon}
                            size={13}
                            className="text-[var(--accent-mint-text)]"
                          />
                          <span>{workoutStatsLabel}</span>
                        </div>
                      )}
                    </button>
                  </div>
                )}

                {/* Fitfolio Bottom Action Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                  <div className="flex items-center gap-1">
                    <div
                      ref={isReactionPickerOpen ? reactionPickerRef : undefined}
                      className="relative flex items-center"
                    >
                      <AnimatePresence>
                        {isReactionPickerOpen && (
                          <motion.div
                            role="toolbar"
                            aria-label="Selecionar reação"
                            initial={
                              prefersReducedMotion
                                ? { opacity: 0 }
                                : { opacity: 0, scale: 0.9, y: 6 }
                            }
                            animate={{ opacity: 1, scale: 1, y: 0 }}
                            exit={
                              prefersReducedMotion
                                ? { opacity: 0 }
                                : { opacity: 0, scale: 0.92, y: 4 }
                            }
                            transition={
                              prefersReducedMotion
                                ? { duration: 0.01 }
                                : {
                                    duration: 0.16,
                                    ease: [0.23, 1, 0.32, 1],
                                  }
                            }
                            className="absolute bottom-full left-0 z-40 mb-2 flex items-center gap-0.5 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-glass-strong)] px-2 py-1 shadow-[var(--shadow-glass)] backdrop-blur-xl"
                          >
                            {REACTION_CHOICES.map((choice) => {
                              const summary = post.reactions.find(
                                (r) => r.reaction === choice.type
                              );
                              const choiceReacted = Boolean(
                                summary?.reactedByMe && (summary?.count ?? 0) > 0
                              );

                              return (
                                <motion.button
                                  key={choice.type}
                                  type="button"
                                  title={choice.label}
                                  aria-label={choice.label}
                                  aria-pressed={choiceReacted}
                                  whileTap={
                                    prefersReducedMotion
                                      ? undefined
                                      : { scale: 0.88 }
                                  }
                                  onClick={() => {
                                    triggerHaptic("light");
                                    onToggleReaction(post.id, choice.type);
                                    setOpenReactionPickerPostId(null);
                                  }}
                                  className={`inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full transition-colors ${
                                    choiceReacted
                                      ? `bg-[var(--surface-3)] ${choice.accentClass}`
                                      : "text-[var(--text-secondary)] hover:bg-[var(--surface-3)] hover:text-[var(--text-primary)]"
                                  }`}
                                >
                                  <AppIcon
                                    name={choice.icon}
                                    filled={choiceReacted}
                                    size={20}
                                  />
                                </motion.button>
                              );
                            })}
                          </motion.div>
                        )}
                      </AnimatePresence>

                      <motion.button
                        type="button"
                        aria-label={`Reagir com ${primaryReactionChoice.label} (segure para mais reações)`}
                        aria-pressed={Boolean(myActiveChoice)}
                        whileTap={
                          prefersReducedMotion ? undefined : { scale: 0.92 }
                        }
                        onContextMenu={(e) => e.preventDefault()}
                        onPointerDown={(e) => {
                          if (e.pointerType === "mouse" && e.button !== 0) {
                            return;
                          }
                          clearLongPressTimer();
                          longPressTriggeredRef.current = false;
                          pointerStartRef.current = {
                            x: e.clientX,
                            y: e.clientY,
                          };
                          longPressTimerRef.current = window.setTimeout(() => {
                            longPressTriggeredRef.current = true;
                            triggerHaptic("light");
                            setOpenReactionPickerPostId(post.id);
                          }, 320);
                        }}
                        onPointerMove={(e) => {
                          if (
                            !pointerStartRef.current ||
                            longPressTimerRef.current === null
                          ) {
                            return;
                          }
                          if (
                            Math.hypot(
                              e.clientX - pointerStartRef.current.x,
                              e.clientY - pointerStartRef.current.y
                            ) > 10
                          ) {
                            clearLongPressTimer();
                          }
                        }}
                        onPointerUp={() => {
                          clearLongPressTimer();
                          pointerStartRef.current = null;
                        }}
                        onPointerCancel={() => {
                          clearLongPressTimer();
                          pointerStartRef.current = null;
                        }}
                        onPointerLeave={() => {
                          clearLongPressTimer();
                          pointerStartRef.current = null;
                        }}
                        onClick={() => {
                          if (longPressTriggeredRef.current) {
                            longPressTriggeredRef.current = false;
                            return;
                          }
                          if (isReactionPickerOpen) {
                            setOpenReactionPickerPostId(null);
                            return;
                          }
                          triggerHaptic("light");
                          onToggleReaction(
                            post.id,
                            myActiveChoice?.type ?? "heart"
                          );
                        }}
                        className={`inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 px-2 text-[13px] font-semibold transition-colors select-none ${
                          myActiveChoice
                            ? primaryReactionChoice.accentClass
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <motion.span
                          animate={
                            myActiveChoice && !prefersReducedMotion
                              ? { scale: [1, 1.24, 1] }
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
                            name={primaryReactionChoice.icon}
                            filled={Boolean(myActiveChoice)}
                            size={20}
                          />
                        </motion.span>

                        {secondaryActiveChoices.length > 0 && (
                          <span
                            aria-hidden="true"
                            className="inline-flex items-center -space-x-1"
                          >
                            {secondaryActiveChoices.slice(0, 3).map((extra) => (
                              <span
                                key={extra.type}
                                className={`inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--surface-2)] ${extra.accentClass}`}
                              >
                                <AppIcon name={extra.icon} filled size={11} />
                              </span>
                            ))}
                          </span>
                        )}

                        {totalReactionsCount > 0 && (
                          <AnimatedNumber
                            value={totalReactionsCount}
                            className="text-[13px]"
                          />
                        )}
                      </motion.button>

                      <button
                        type="button"
                        aria-label="Escolher reação"
                        aria-expanded={isReactionPickerOpen}
                        onClick={() => {
                          triggerHaptic("light");
                          setOpenReactionPickerPostId((curr) =>
                            curr === post.id ? null : post.id
                          );
                        }}
                        className="inline-flex min-h-[44px] cursor-pointer items-center justify-center px-1 text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                      >
                        <svg
                          width={10}
                          height={10}
                          viewBox="0 0 12 12"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={1.8}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                          className={`transition-transform duration-150 ${
                            isReactionPickerOpen ? "rotate-180" : ""
                          }`}
                        >
                          <path d="M3 7.5L6 4.5l3 3" />
                        </svg>
                      </button>
                    </div>

                    <motion.button
                      type="button"
                      aria-expanded={isCommentOpen}
                      aria-label={`Comentar no post de ${post.authorName}`}
                      whileTap={
                        prefersReducedMotion ? undefined : { scale: 0.94 }
                      }
                      onClick={() =>
                        handleToggleComposer(post.id, virtualRow.index)
                      }
                      className={`inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 px-2 text-[13px] font-semibold transition-colors ${
                        isCommentOpen
                          ? "text-[var(--accent-mint-text)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <AppIcon
                        name="chat"
                        filled={isCommentOpen}
                        size={18}
                      />
                      {commentsCount > 0 && (
                        <AnimatedNumber
                          value={commentsCount}
                          className="text-[13px]"
                        />
                      )}
                    </motion.button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {post.postType === "meal" && (
                      <motion.button
                        type="button"
                        aria-label={`Ver macros da refeição de ${post.authorName}`}
                        whileTap={
                          prefersReducedMotion ? undefined : { scale: 0.96 }
                        }
                        onClick={() => void handleOpenDetailSheet(post, "macros")}
                        className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3.5 text-[12px] font-semibold text-[var(--accent-mint-text)] transition-colors"
                      >
                        <AppIcon name="utensils" size={13} />
                        <span>Ver Macros</span>
                        <AppIcon name="chevronRight" size={13} />
                      </motion.button>
                    )}

                    {post.postType === "workout" && (
                      <motion.button
                        type="button"
                        aria-label={`Ver detalhes do treino de ${post.authorName}`}
                        whileTap={
                          prefersReducedMotion ? undefined : { scale: 0.96 }
                        }
                        onClick={() =>
                          void handleOpenDetailSheet(post, "workout")
                        }
                        className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3.5 text-[12px] font-semibold text-[var(--accent-mint-text)] transition-colors"
                      >
                        <AppIcon name={workoutIcon} size={13} />
                        <span>Ver Treino</span>
                        <AppIcon name="chevronRight" size={13} />
                      </motion.button>
                    )}

                    <motion.button
                      type="button"
                      disabled={sharingPostId === post.id}
                      aria-label={`Compartilhar Story de ${post.authorName}`}
                      whileTap={
                        prefersReducedMotion ? undefined : { scale: 0.96 }
                      }
                      onClick={() => void handleOpenShareStory(post)}
                      className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-[12px] font-semibold text-[var(--text-primary)] transition-colors disabled:opacity-60"
                    >
                      <AppIcon name="share" size={14} />
                      <span>
                        {sharingPostId === post.id ? "..." : "Story"}
                      </span>
                    </motion.button>
                  </div>
                </div>

                {/* Comments Thread + Expandable Inline Composer */}
                {(commentsCount > 0 || isCommentOpen) && (
                  <div className="space-y-2.5 rounded-b-[24px] border-t border-[var(--border-hairline)] bg-[var(--surface-1)]/45 px-4 py-3">
                    {commentsCount > 0 && (
                      <ul className="space-y-2">
                        {comments.map((comment) => (
                          <li
                            key={comment.id}
                            className="flex items-start gap-2.5 text-[13px]"
                          >
                            <UserAvatar
                              src={comment.authorAvatarUrl}
                              name={comment.authorName}
                              size={24}
                              className="mt-0.5"
                            />
                            <div className="min-w-0 flex-1 rounded-2xl bg-[var(--surface-2)] px-3 py-2">
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="truncate text-[12px] font-bold text-[var(--text-primary)]">
                                  {comment.authorName}
                                </span>
                                <span className="font-lcd shrink-0 text-[10px] text-[var(--text-muted)]">
                                  {formatRelativePostTime(comment.createdAt)}
                                </span>
                              </div>
                              <p className="mt-0.5 break-words text-[13px] leading-snug text-[var(--text-secondary)]">
                                {comment.body}
                              </p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}

                    <AnimatePresence initial={false}>
                      {isCommentOpen && (
                        <motion.form
                          initial={
                            prefersReducedMotion
                              ? false
                              : { opacity: 0, height: 0 }
                          }
                          animate={{ opacity: 1, height: "auto" }}
                          exit={
                            prefersReducedMotion
                              ? undefined
                              : { opacity: 0, height: 0 }
                          }
                          transition={
                            prefersReducedMotion
                              ? { duration: 0 }
                              : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }
                          }
                          onAnimationComplete={() =>
                            measureRow(virtualRow.index)
                          }
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleSubmitComment(
                              post.id,
                              virtualRow.index
                            );
                          }}
                          className="overflow-hidden pt-0.5"
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="text"
                              maxLength={500}
                              value={commentDraft}
                              onChange={(e) =>
                                setCommentDrafts((prev) => ({
                                  ...prev,
                                  [post.id]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && !e.shiftKey) {
                                  e.preventDefault();
                                  void handleSubmitComment(
                                    post.id,
                                    virtualRow.index
                                  );
                                }
                              }}
                              placeholder="Escreva um comentário..."
                              aria-label="Escreva um comentário"
                              className="min-h-[44px] flex-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-4 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus-visible:outline-none"
                            />
                            <motion.button
                              type="submit"
                              disabled={
                                isSubmittingComment || !commentDraft.trim()
                              }
                              whileTap={
                                prefersReducedMotion
                                  ? undefined
                                  : { scale: 0.96 }
                              }
                              aria-label="Enviar comentário"
                              className="opal-bottom-lit-pill pressable-touch inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-4 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <AppIcon name="send" size={14} />
                              <span>
                                {isSubmittingComment ? "..." : "Enviar"}
                              </span>
                            </motion.button>
                          </div>
                        </motion.form>
                      )}
                    </AnimatePresence>
                  </div>
                )}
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

      {/* Fullscreen Dark Glass Photo Lightbox */}
      <AnimatePresence>
        {lightboxPost && lightboxPost.mediaUrl && (
          <motion.div
            key="feed-photo-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={`Foto ampliada de ${lightboxPost.authorName}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }
            }
            onClick={() => {
              triggerHaptic("light");
              setLightboxPost(null);
            }}
            style={{
              backgroundColor:
                "color-mix(in srgb, var(--bottom-lit-bg) 90%, transparent)",
              paddingTop: "max(16px, env(safe-area-inset-top))",
              paddingBottom: "max(20px, env(safe-area-inset-bottom))",
            }}
            className="fixed inset-0 z-[80] flex flex-col justify-between px-4 backdrop-blur-sm sm:px-6"
          >
            {/* Lightbox Author Header + Close */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 pt-1"
            >
              <div className="flex min-w-0 items-center gap-3">
                <UserAvatar
                  src={lightboxPost.authorAvatarUrl}
                  name={lightboxPost.authorName}
                  size={38}
                  ring={normalizeAvatarRingColor(
                    (
                      lightboxPost as FeedPostClientItem & {
                        authorRingColor?: unknown;
                      }
                    ).authorRingColor,
                    currentUserId !== null &&
                      lightboxPost.authorId === currentUserId
                      ? "mint"
                      : "violet"
                  )}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[14px] font-semibold text-[var(--bottom-lit-fg)]">
                      {lightboxPost.authorName}
                    </span>
                    <AppIcon
                      name="checkCircle"
                      filled
                      size={14}
                      className="text-[var(--accent-mint)]"
                    />
                  </div>
                  <span className="font-lcd block text-[11px] text-[var(--bottom-lit-fg)]/70">
                    {formatRelativePostTime(lightboxPost.createdAt)}
                  </span>
                </div>
              </div>

              <motion.button
                type="button"
                aria-label="Fechar foto ampliada"
                whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                onClick={() => {
                  triggerHaptic("light");
                  setLightboxPost(null);
                }}
                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--bottom-lit-fg)]/20 bg-[var(--bottom-lit-fg)]/10 text-[var(--bottom-lit-fg)] transition-colors hover:bg-[var(--bottom-lit-fg)]/20"
              >
                <AppIcon name="close" size={20} />
              </motion.button>
            </div>

            {/* Full Uncropped Photo */}
            <motion.div
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.94 }
              }
              animate={{ opacity: 1, scale: 1 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.94 }
              }
              transition={
                prefersReducedMotion
                  ? { duration: 0.01 }
                  : { duration: 0.24, ease: [0.22, 1, 0.36, 1] }
              }
              className="my-auto flex flex-col items-center justify-center py-3"
            >
              <img
                src={lightboxPost.mediaUrl}
                alt={
                  lightboxPost.caption ??
                  `Foto de ${lightboxPost.authorName}`
                }
                loading="eager"
                decoding="sync"
                onClick={(e) => e.stopPropagation()}
                className="max-h-[82dvh] w-auto max-w-full rounded-2xl object-contain shadow-[var(--shadow-glass)]"
              />
            </motion.div>

            {/* Caption Below */}
            <div className="mx-auto w-full max-w-2xl pb-1 text-center">
              {lightboxPost.caption && (
                <p
                  onClick={(e) => e.stopPropagation()}
                  className="mx-auto inline-block max-w-full rounded-2xl bg-[var(--bottom-lit-fg)]/10 px-4 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap break-words text-[var(--bottom-lit-fg)]"
                >
                  {lightboxPost.caption}
                </p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Interactive Detail SpringSheet: Ver Macros / Ver Treino */}
      <SpringSheet
        open={detailSheet !== null}
        onClose={handleCloseDetailSheet}
        title={
          detailSheet?.kind === "macros"
            ? activeMealTitle
            : activeWorkoutTitle
        }
        subtitle={
          activeDetailPost
            ? detailSheet?.kind === "macros"
              ? `${activeDetailPost.authorName} · ${formatRelativePostTime(activeDetailPost.createdAt)}`
              : `${activeDetailPost.authorName} · ${getModalityLabel(activeWorkoutModality)} · ${formatRelativePostTime(activeDetailPost.createdAt)}`
            : undefined
        }
        headerAction={
          <div className="flex items-center gap-2">
            {detailSheet?.kind === "workout" && activeDetailPost && (
              <motion.button
                type="button"
                disabled={isDetailLoading || savingRoutine}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                onClick={() =>
                  void handleUseWorkout(activeDetailMeta, activeWorkoutTitle)
                }
                className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent-solid-bg)] px-4 text-[13px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-50"
              >
                <AppIcon name="plus" size={14} />
                <span>{savingRoutine ? "Salvando..." : "Usar"}</span>
              </motion.button>
            )}
            <button
              type="button"
              aria-label="Fechar detalhes"
              onClick={() => {
                triggerHaptic("light");
                handleCloseDetailSheet();
              }}
              className="pressable-touch inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-secondary)]"
            >
              <AppIcon name="close" size={18} />
            </button>
          </div>
        }
      >
        {detailSheet?.kind === "macros" && (
          <div className="space-y-4">
            {isDetailLoading ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <Skeleton className="h-20 rounded-2xl" />
                  <Skeleton className="h-20 rounded-2xl" />
                  <Skeleton className="h-20 rounded-2xl" />
                  <Skeleton className="h-20 rounded-2xl" />
                </div>
                <Skeleton className="h-28 rounded-2xl" />
              </div>
            ) : (
              <>
                {activeMealIsFree && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 py-1 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                    <AppIcon name="utensils" size={13} />
                    <span>Refeição Livre</span>
                  </span>
                )}

                {hasAnyMealMacros && (
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                      <span className="block text-[11px] font-medium text-[var(--text-secondary)]">
                        Calorias
                      </span>
                      <div className="font-lcd mt-1 flex items-baseline gap-1 text-[22px] font-bold tracking-tight text-[var(--text-primary)]">
                        <span>
                          {activeMealCalories !== null
                            ? Math.round(activeMealCalories)
                            : "—"}
                        </span>
                        {activeMealCalories !== null && (
                          <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                            kcal
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                      <span className="block text-[11px] font-medium text-[var(--text-secondary)]">
                        Proteína
                      </span>
                      <div className="font-lcd mt-1 flex items-baseline gap-0.5 text-[22px] font-bold tracking-tight text-[var(--accent-mint-text)]">
                        <span>
                          {activeMealProtein !== null
                            ? Math.round(activeMealProtein)
                            : "—"}
                        </span>
                        {activeMealProtein !== null && (
                          <span className="text-[12px] font-semibold">g</span>
                        )}
                      </div>
                    </div>

                    <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                      <span className="block text-[11px] font-medium text-[var(--text-secondary)]">
                        Carbo
                      </span>
                      <div className="font-lcd mt-1 flex items-baseline gap-0.5 text-[22px] font-bold tracking-tight text-[var(--accent-violet)]">
                        <span>
                          {activeMealCarbs !== null
                            ? Math.round(activeMealCarbs)
                            : "—"}
                        </span>
                        {activeMealCarbs !== null && (
                          <span className="text-[12px] font-semibold">g</span>
                        )}
                      </div>
                    </div>

                    <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                      <span className="block text-[11px] font-medium text-[var(--text-secondary)]">
                        Gordura
                      </span>
                      <div className="font-lcd mt-1 flex items-baseline gap-0.5 text-[22px] font-bold tracking-tight text-[var(--accent-peach)]">
                        <span>
                          {activeMealFat !== null
                            ? Math.round(activeMealFat)
                            : "—"}
                        </span>
                        {activeMealFat !== null && (
                          <span className="text-[12px] font-semibold">g</span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {activeMealItems.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="px-1 text-[12px] font-semibold tracking-wide text-[var(--text-secondary)] uppercase">
                      Itens da refeição
                    </h3>
                    <ul className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                      {activeMealItems.map((item, idx) => (
                        <li
                          key={`${item}-${idx}`}
                          className="flex items-start gap-2.5 px-4 py-3 text-[14px] text-[var(--text-primary)]"
                        >
                          <AppIcon
                            name="check"
                            size={15}
                            className="mt-0.5 text-[var(--accent-mint-text)]"
                          />
                          <span className="leading-snug">{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {!hasAnyMealMacros && activeMealItems.length === 0 && (
                  <div className="flex flex-col items-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-5 py-6 text-center">
                    <span className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                      <AppIcon name="utensils" size={20} />
                    </span>
                    <p className="mt-3 text-[15px] font-semibold text-[var(--text-primary)]">
                      {activeMealIsFree
                        ? "Refeição livre sem cálculo de macros"
                        : "Sem detalhamento nutricional"}
                    </p>
                    <p className="mt-1 max-w-xs text-[13px] leading-relaxed text-[var(--text-secondary)]">
                      {activeMealIsFree
                        ? "Este registro foi marcado como refeição livre, sem estimativa de calorias ou macronutrientes."
                        : "Esta publicação não possui tabela de macronutrientes ou lista de ingredientes associada."}
                    </p>
                  </div>
                )}

                {activeDetailPost && (
                  <motion.button
                    type="button"
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                    onClick={() => {
                      triggerHaptic("light");
                      setSharePayload(
                        buildSharePayloadFromPost(
                          activeDetailPost,
                          activeDetailMeta
                        )
                      );
                    }}
                    className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
                  >
                    <AppIcon name="share" size={15} />
                    <span>Compartilhar Story (.PNG)</span>
                  </motion.button>
                )}
              </>
            )}
          </div>
        )}

        {detailSheet?.kind === "workout" && (
          <div className="space-y-4">
            {isDetailLoading ? (
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-2.5">
                  <Skeleton className="h-20 rounded-2xl" />
                  <Skeleton className="h-20 rounded-2xl" />
                  <Skeleton className="h-20 rounded-2xl" />
                </div>
                <Skeleton className="h-32 rounded-2xl" />
              </div>
            ) : (
              <>
                {routineSavedMessage && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 py-3">
                    <span className="inline-flex items-center gap-2 text-[13px] font-semibold text-[var(--accent-mint-text)]">
                      <AppIcon name="checkCircle" filled size={16} />
                      <span>{routineSavedMessage}</span>
                    </span>
                    <Link
                      href="/treino"
                      onClick={() => {
                        triggerHaptic("light");
                        handleCloseDetailSheet();
                      }}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-[var(--accent-solid-bg)] px-3.5 text-[12px] font-semibold text-[var(--accent-solid-fg)]"
                    >
                      <span>Abrir Treino</span>
                      <AppIcon name="chevronRight" size={13} />
                    </Link>
                  </div>
                )}

                {routineSaveError && (
                  <div
                    role="alert"
                    className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
                  >
                    {routineSaveError}
                  </div>
                )}

                {activeWorkoutModality === "cardio" && (() => {
                  const cardio = activeWorkoutDetails as CardioWorkoutDetails;
                  const activityName =
                    CARDIO_ACTIVITIES.find(
                      (a) =>
                        a.id === cardio.activity ||
                        a.label.toLowerCase() ===
                          (cardio.activity ?? "").toLowerCase()
                    )?.label ??
                    cardio.activity ??
                    "Cardio";
                  const paceLabel = formatPaceMinPerKm(
                    activeWorkoutDurationSec,
                    cardio.distanceKm
                  );

                  return (
                    <>
                      {/* Primary 3-Metric Strip */}
                      <div className="grid grid-cols-3 gap-2.5">
                        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                            <AppIcon
                              name="timer"
                              size={12}
                              className="text-[var(--text-muted)]"
                            />
                            <span>Duração</span>
                          </div>
                          <span className="font-lcd mt-1.5 block text-[19px] font-bold text-[var(--text-primary)]">
                            {activeWorkoutDurationMin !== null
                              ? `${activeWorkoutDurationMin} min`
                              : "—"}
                          </span>
                        </div>

                        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                            <AppIcon
                              name="activity"
                              size={12}
                              className="text-[var(--accent-mint-text)]"
                            />
                            <span>Distância</span>
                          </div>
                          <span className="font-lcd mt-1.5 block text-[19px] font-bold text-[var(--accent-mint-text)]">
                            {typeof cardio.distanceKm === "number" &&
                            cardio.distanceKm > 0
                              ? `${cardio.distanceKm.toFixed(1).replace(/\.0$/, "")} km`
                              : "—"}
                          </span>
                        </div>

                        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                            <AppIcon
                              name="flame"
                              size={12}
                              className="text-[var(--accent-peach)]"
                            />
                            <span>Calorias</span>
                          </div>
                          <span className="font-lcd mt-1.5 block text-[19px] font-bold text-[var(--accent-peach)]">
                            {typeof cardio.caloriesKcal === "number" &&
                            cardio.caloriesKcal > 0
                              ? `${Math.round(cardio.caloriesKcal)}`
                              : "—"}
                          </span>
                        </div>
                      </div>

                      <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                        <div className="flex items-center justify-between gap-3 px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                              <AppIcon name="activity" size={15} />
                            </span>
                            <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                              Atividade
                            </span>
                          </div>
                          <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                            {activityName}
                          </span>
                        </div>

                        {paceLabel && (
                          <div className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-3)] text-[var(--text-secondary)]">
                                <AppIcon name="bolt" size={15} />
                              </span>
                              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                Pace médio
                              </span>
                            </div>
                            <span className="font-lcd text-[14px] font-bold text-[var(--text-primary)]">
                              {paceLabel}
                            </span>
                          </div>
                        )}

                        {cardio.avgHeartRateZone && (
                          <div className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent-violet-soft)] text-[var(--accent-violet)]">
                                <AppIcon name="heart" size={15} />
                              </span>
                              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                Zona FC
                              </span>
                            </div>
                            <span className="font-lcd text-[14px] font-bold text-[var(--accent-violet)]">
                              {cardio.avgHeartRateZone}
                            </span>
                          </div>
                        )}

                        {typeof cardio.rpe === "number" && cardio.rpe > 0 && (
                          <div className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-3)] text-[var(--text-secondary)]">
                                <AppIcon name="trendUp" size={15} />
                              </span>
                              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                Esforço (RPE)
                              </span>
                            </div>
                            <span className="font-lcd text-[14px] font-bold text-[var(--text-primary)]">
                              {cardio.rpe}/10
                            </span>
                          </div>
                        )}
                      </div>
                    </>
                  );
                })()}

                {activeWorkoutModality === "jiujitsu" && (() => {
                  const bjj = activeWorkoutDetails as JiuJitsuWorkoutDetails;
                  const sessionTypeLabel =
                    JIUJITSU_SESSION_TYPES.find(
                      (t) => t.id === bjj.sessionType
                    )?.label ?? null;

                  return (
                    <>
                      {/* Primary 3-Metric Strip */}
                      <div className="grid grid-cols-3 gap-2.5">
                        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                            <AppIcon
                              name="timer"
                              size={12}
                              className="text-[var(--text-muted)]"
                            />
                            <span>Duração</span>
                          </div>
                          <span className="font-lcd mt-1.5 block text-[19px] font-bold text-[var(--text-primary)]">
                            {activeWorkoutDurationMin !== null
                              ? `${activeWorkoutDurationMin} min`
                              : "—"}
                          </span>
                        </div>

                        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                            <AppIcon
                              name="kimono"
                              size={12}
                              className="text-[var(--accent-mint-text)]"
                            />
                            <span>Rounds</span>
                          </div>
                          <span className="font-lcd mt-1.5 block text-[19px] font-bold text-[var(--accent-mint-text)]">
                            {typeof bjj.rounds === "number" && bjj.rounds > 0
                              ? `${bjj.rounds}${
                                  typeof bjj.roundMinutes === "number" &&
                                  bjj.roundMinutes > 0
                                    ? `×${bjj.roundMinutes}m`
                                    : ""
                                }`
                              : "—"}
                          </span>
                        </div>

                        <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                            <AppIcon
                              name="bolt"
                              size={12}
                              className="text-[var(--accent-violet)]"
                            />
                            <span>Estilo</span>
                          </div>
                          <span className="mt-1.5 block text-[17px] font-bold text-[var(--text-primary)]">
                            {bjj.style === "nogi" ? "No-Gi" : "Gi"}
                          </span>
                        </div>
                      </div>

                      <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                        {sessionTypeLabel && (
                          <div className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                                <AppIcon name="kimono" size={15} />
                              </span>
                              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                Sessão
                              </span>
                            </div>
                            <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                              {sessionTypeLabel}
                            </span>
                          </div>
                        )}

                        {typeof bjj.submissions === "number" && (
                          <div className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--accent-violet-soft)] text-[var(--accent-violet)]">
                                <AppIcon name="checkCircle" size={15} />
                              </span>
                              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                Finalizações
                              </span>
                            </div>
                            <span className="font-lcd text-[14px] font-bold text-[var(--accent-violet)]">
                              {bjj.submissions}
                            </span>
                          </div>
                        )}

                        {bjj.focus && (
                          <div className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-3)] text-[var(--text-secondary)]">
                                <AppIcon name="bolt" size={15} />
                              </span>
                              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                Foco técnico
                              </span>
                            </div>
                            <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                              {bjj.focus}
                            </span>
                          </div>
                        )}

                        {typeof bjj.rpe === "number" && bjj.rpe > 0 && (
                          <div className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-3)] text-[var(--text-secondary)]">
                                <AppIcon name="trendUp" size={15} />
                              </span>
                              <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                Esforço (RPE)
                              </span>
                            </div>
                            <span className="font-lcd text-[14px] font-bold text-[var(--text-primary)]">
                              {bjj.rpe}/10
                            </span>
                          </div>
                        )}
                      </div>
                    </>
                  );
                })()}

                {activeWorkoutModality === "strength" && (
                  <>
                    <div className="grid grid-cols-3 gap-2.5">
                      <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                          <AppIcon
                            name="timer"
                            size={12}
                            className="text-[var(--text-muted)]"
                          />
                          <span>Duração</span>
                        </div>
                        <span className="font-lcd mt-1.5 block text-[19px] font-bold text-[var(--text-primary)]">
                          {activeWorkoutDurationMin !== null
                            ? `${activeWorkoutDurationMin} min`
                            : "—"}
                        </span>
                      </div>

                      <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                          <AppIcon
                            name="dumbbell"
                            size={12}
                            className="text-[var(--accent-mint-text)]"
                          />
                          <span>Volume</span>
                        </div>
                        <span className="font-lcd mt-1.5 block text-[19px] font-bold text-[var(--accent-mint-text)]">
                          {activeWorkoutVolumeKg !== null
                            ? `${Math.round(activeWorkoutVolumeKg)} kg`
                            : "—"}
                        </span>
                      </div>

                      <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
                        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                          <AppIcon
                            name="bolt"
                            size={12}
                            className="text-[var(--accent-peach)]"
                          />
                          <span>Séries</span>
                        </div>
                        <span className="font-lcd mt-1.5 block text-[19px] font-bold text-[var(--text-primary)]">
                          {activeWorkoutSetsCount !== null
                            ? Math.round(activeWorkoutSetsCount)
                            : activeWorkoutExercises.length > 0
                              ? activeWorkoutExercises.reduce(
                                  (sum, ex) => sum + ex.setsCount,
                                  0
                                )
                              : "—"}
                        </span>
                      </div>
                    </div>

                    {activeWorkoutExercises.length > 0 ? (
                      <div className="space-y-2">
                        <h3 className="px-1 text-[12px] font-semibold tracking-wide text-[var(--text-secondary)] uppercase">
                          Exercícios realizados
                        </h3>
                        <ul className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                          {activeWorkoutExercises.map((ex, idx) => (
                            <li
                              key={`${ex.name}-${idx}`}
                              className="flex items-center justify-between gap-3 px-4 py-3"
                            >
                              <div className="flex min-w-0 items-center gap-3">
                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                                  <AppIcon name="dumbbell" size={16} />
                                </span>
                                <div className="min-w-0">
                                  <p className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                    {ex.name}
                                  </p>
                                  <p className="font-lcd mt-0.5 text-[12px] text-[var(--text-secondary)]">
                                    {ex.setsCount}{" "}
                                    {ex.setsCount === 1 ? "série" : "séries"} ·{" "}
                                    {ex.totalReps} reps
                                  </p>
                                </div>
                              </div>

                              <span className="font-lcd shrink-0 rounded-full bg-[var(--accent-mint-soft)] px-2.5 py-1 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                                {formatWeightMetric(ex.bestWeightKg)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-4 py-4 text-center text-[13px] text-[var(--text-secondary)]">
                        Lista detalhada de exercícios não disponível para este treino.
                      </div>
                    )}
                  </>
                )}

                {activeWorkoutNotes && (
                  <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-4">
                    <span className="block text-[11px] font-semibold tracking-wide text-[var(--text-secondary)] uppercase">
                      Observações
                    </span>
                    <p className="mt-1.5 text-[13px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)]">
                      {activeWorkoutNotes}
                    </p>
                  </div>
                )}

                {activeDetailPost && (
                  <motion.button
                    type="button"
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                    onClick={() => {
                      triggerHaptic("light");
                      setSharePayload(
                        buildSharePayloadFromPost(
                          activeDetailPost,
                          activeDetailMeta
                        )
                      );
                    }}
                    className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
                  >
                    <AppIcon name="share" size={15} />
                    <span>Compartilhar Story (.PNG)</span>
                  </motion.button>
                )}
              </>
            )}
          </div>
        )}
      </SpringSheet>

      <ShareCardGallerySheet
        open={sharePayload !== null}
        onClose={() => setSharePayload(null)}
        payload={sharePayload}
      />
    </div>
  );
}
