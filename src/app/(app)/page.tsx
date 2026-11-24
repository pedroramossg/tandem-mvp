"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { StreakDuelWidget } from "@/components/home/StreakDuelWidget";
import { emitStreakCelebration } from "@/components/streak/StreakCelebrationModal";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, type AppIconName } from "@/components/ui/AppIcon";
import { GroupedRow, GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { StickyHeader } from "@/components/ui/StickyHeader";
import { TandemLogo } from "@/components/ui/TandemLogo";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { ActiveWorkoutSheet } from "@/components/workout/ActiveWorkoutSheet";
import { DynamicIslandTimerPill } from "@/components/workout/LiveActivityTimerCard";
import { safeRandomUuid } from "@/lib/client-uuid";
import {
  formatHourDecimal,
  getLocalHourDecimal,
  inferSlotHour,
  resolveNextMealSlot,
} from "@/lib/diet/meal-helpers";
import {
  showApolloError,
  showApolloSuccess,
  showApolloThinking,
} from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import { normalizeAvatarRingColor } from "@/lib/theme/appearance";
import {
  ACTIVE_TIMER_SYNC_EVENT,
  computeTimerClockView,
  readPersistedActiveTimer,
  type PersistedActiveTimerState,
} from "@/lib/workouts/active-timer-storage";
import {
  CARDIO_ACTIVITIES,
  formatWorkoutSessionSummary,
  getModalityLabel,
  normalizeWorkoutModality,
} from "@/lib/workouts/modalities";
import type {
  MealLogItem,
  MealOptionItem,
  MealSlotItem,
  PreviousExerciseSet,
  TodaySummaryResponse,
  WorkoutModality,
  WorkoutRoutineDay,
} from "@/lib/types/app";

const MODALITY_ICONS: Record<WorkoutModality, AppIconName> = {
  strength: "dumbbell",
  cardio: "activity",
  jiujitsu: "kimono",
};

const MODALITY_BADGE_CLASSES: Record<WorkoutModality, string> = {
  strength: "bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]",
  cardio: "bg-[var(--accent-lime-soft)] text-[var(--accent-lime)]",
  jiujitsu: "bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]",
};

function formatPtBrDate(localDate: string): string {
  try {
    const parsed = new Date(`${localDate}T12:00:00Z`);
    return new Intl.DateTimeFormat("pt-BR", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    }).format(parsed);
  } catch {
    return localDate;
  }
}

function getTimerPillMeta(timer: PersistedActiveTimerState): {
  label: string;
  accent: "mint" | "amber";
} {
  if (timer.modality === "cardio") {
    const act = CARDIO_ACTIVITIES.find((a) => a.id === timer.cardioActivityId);
    const base = `Cardio · ${act?.label ?? "Sessão"}`;
    return {
      label: timer.running ? base : `${base} · Pausado`,
      accent: "mint",
    };
  }
  if (timer.modality === "jiujitsu") {
    const base = `Jiu-Jitsu · ${timer.bjjStyle === "nogi" ? "No-Gi" : "Gi"}`;
    return {
      label: timer.running ? base : `${base} · Pausado`,
      accent: "amber",
    };
  }
  const base = "Musculação";
  return {
    label: timer.running ? base : `${base} · Pausado`,
    accent: "mint",
  };
}

export default function HojePage() {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [data, setData] = useState<TodaySummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [waterPending, setWaterPending] = useState(false);

  // Diet time-of-day schedule modal state
  const [dietScheduleOpen, setDietScheduleOpen] = useState(false);
  const [quickLoggingKey, setQuickLoggingKey] = useState<string | null>(null);
  const quickLogLockRef = useRef<Set<string>>(new Set());

  // Active workout sheet state
  const [workoutOpen, setWorkoutOpen] = useState(false);
  const [selectedWorkoutDay, setSelectedWorkoutDay] =
    useState<WorkoutRoutineDay | null>(null);
  const [selectedModality, setSelectedModality] =
    useState<WorkoutModality>("strength");
  const [selectedCardioActivity, setSelectedCardioActivity] = useState<
    string | undefined
  >(undefined);
  const [selectedBjjStyle, setSelectedBjjStyle] = useState<
    "gi" | "nogi" | undefined
  >(undefined);
  const [workoutEntryMode, setWorkoutEntryMode] = useState<"live" | "quick">(
    "live"
  );
  const [workoutQuickMinutes, setWorkoutQuickMinutes] = useState<
    number | undefined
  >(undefined);
  const [previousByExercise, setPreviousByExercise] = useState<
    Record<string, PreviousExerciseSet[]>
  >({});

  // Persisted Dynamic Island timer pill state (Cardio / Jiu-Jitsu live clock)
  const [persistedTimer, setPersistedTimer] =
    useState<PersistedActiveTimerState | null>(null);
  const [timerNowMs, setTimerNowMs] = useState<number>(() => Date.now());

  const loadToday = useCallback(async () => {
    try {
      const res = await fetch("/api/today", { cache: "no-store" });
      if (res.status === 401) {
        const search = typeof window !== "undefined" ? window.location.search : "";
        router.replace(`/login${search}`);
        return;
      }
      if (!res.ok) {
        setErrorBanner("Não foi possível carregar o resumo de hoje.");
        return;
      }
      const json = (await res.json()) as TodaySummaryResponse;
      if (!json.user.onboardingCompleted) {
        router.replace("/onboarding");
        return;
      }
      setData(json);
      setErrorBanner(null);
    } catch {
      setErrorBanner("Sem conexão ao carregar o resumo diário.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadToday();
  }, [loadToday]);

  useEffect(() => {
    const syncTimer = () => {
      setPersistedTimer(readPersistedActiveTimer());
      setTimerNowMs(Date.now());
    };
    syncTimer();

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        syncTimer();
      }
    };

    window.addEventListener(ACTIVE_TIMER_SYNC_EVENT, syncTimer);
    window.addEventListener("storage", syncTimer);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener(ACTIVE_TIMER_SYNC_EVENT, syncTimer);
      window.removeEventListener("storage", syncTimer);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  useEffect(() => {
    if (workoutOpen) return;
    setPersistedTimer(readPersistedActiveTimer());
    setTimerNowMs(Date.now());
  }, [workoutOpen]);

  useEffect(() => {
    if (!persistedTimer?.running || workoutOpen) return;
    setTimerNowMs(Date.now());
    const id = window.setInterval(() => {
      setTimerNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [persistedTimer?.running, workoutOpen]);

  const activeIslandClock = useMemo(() => {
    if (!persistedTimer) return null;
    const view = computeTimerClockView(persistedTimer, timerNowMs);
    if (!persistedTimer.running && view.elapsedSeconds <= 0) return null;
    return view;
  }, [persistedTimer, timerNowMs]);

  const islandPillMeta = useMemo(
    () => (persistedTimer ? getTimerPillMeta(persistedTimer) : null),
    [persistedTimer]
  );

  const handleAddWater = async (amountMl: number) => {
    if (!data || waterPending) return;
    const previousTotal = data.water.totalMl;
    setErrorBanner(null);
    setWaterPending(true);
    triggerHaptic("confirm");

    // Optimistic update
    setData((prev) =>
      prev
        ? {
            ...prev,
            water: {
              ...prev.water,
              totalMl: prev.water.totalMl + amountMl,
            },
          }
        : prev
    );

    try {
      const res = await fetch("/api/water/logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountMl }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        totalMl?: number;
        goalMl?: number;
        error?: string;
      };

      if (!res.ok) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                water: { ...prev.water, totalMl: previousTotal },
              }
            : prev
        );
        triggerHaptic("error");
        const msg = body.error || "Não foi possível registrar a água.";
        setErrorBanner(msg);
        showApolloError(msg);
        return;
      }

      if (typeof body.totalMl === "number") {
        setData((prev) =>
          prev
            ? {
                ...prev,
                water: {
                  totalMl: body.totalMl!,
                  goalMl: body.goalMl ?? prev.water.goalMl,
                },
              }
            : prev
        );
      }

      showApolloSuccess(`Hidratação +${amountMl}ml!`, "laugh_wave");
    } catch {
      setData((prev) =>
        prev
          ? {
              ...prev,
              water: { ...prev.water, totalMl: previousTotal },
            }
          : prev
      );
      triggerHaptic("error");
      const msg = "Falha de rede ao registrar água.";
      setErrorBanner(msg);
      showApolloError(msg);
    } finally {
      setWaterPending(false);
    }
  };

  const handleQuickLogMeal = async (
    slot: MealSlotItem,
    option: MealOptionItem | null
  ) => {
    if (!data) return;
    const lockKey = `${slot.id}:${option?.id ?? "slot"}`;
    if (quickLogLockRef.current.has(lockKey)) return;

    if (!data.paired) {
      triggerHaptic("error");
      showApolloError("Conecte seu par no Perfil para registrar refeições.");
      return;
    }

    quickLogLockRef.current.add(lockKey);
    setQuickLoggingKey(lockKey);
    triggerHaptic("confirm");
    showApolloThinking("Registrando refeição...");

    const idempotencyKey = safeRandomUuid();
    const tempId = `temp-${idempotencyKey}`;
    const optimisticLog: MealLogItem = {
      id: tempId,
      slotId: slot.id,
      optionId: option?.id ?? null,
      customTitle: option?.title ?? slot.name,
      isFreeMeal: false,
      photoUrl: null,
      loggedDate: data.localDate,
      createdAt: new Date().toISOString(),
    };

    const previousSnapshot = data;
    const nextLogs = [...data.diet.logs, optimisticLog];
    const validSlotIds = new Set(data.diet.slots.map((s) => s.id));
    const nextLoggedCount = new Set(
      nextLogs
        .filter((l) => !l.isFreeMeal && l.slotId && validSlotIds.has(l.slotId))
        .map((l) => l.slotId as string)
    ).size;
    const nextMealCompleted =
      data.diet.requiredSlotsForCompletion > 0 &&
      nextLoggedCount >= data.diet.requiredSlotsForCompletion;

    setData({
      ...data,
      diet: {
        ...data.diet,
        logs: nextLogs,
        loggedSlotsCount: nextLoggedCount,
      },
      completion: {
        ...data.completion,
        mealCompleted: nextMealCompleted,
      },
    });

    try {
      const res = await fetch("/api/diet/logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: slot.id,
          optionId: option?.id ?? null,
          customTitle: option ? undefined : slot.name,
          caption: option ? `${slot.name}: ${option.title}` : slot.name,
          idempotencyKey,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        log?: MealLogItem;
        deduplicated?: boolean;
        streak?: {
          advanced?: boolean;
          currentStreak?: number;
          coupleStreak?: number;
          coupleAdvanced?: boolean;
          earnedFreezeToken?: boolean;
        } | null;
        error?: string;
      };

      if (!res.ok || !body.log) {
        setData(previousSnapshot);
        triggerHaptic("error");
        showApolloError(body.error || "Não foi possível registrar a refeição.");
        return;
      }

      showApolloSuccess(`${slot.name} registrado!`, "laugh_wave");
      if (body?.streak?.advanced === true) {
        emitStreakCelebration({
          currentStreak: body.streak.currentStreak ?? 1,
          coupleStreak: body.streak.coupleStreak ?? 0,
          coupleAdvanced: Boolean(body.streak.coupleAdvanced),
          earnedFreezeToken: Boolean(body.streak.earnedFreezeToken),
          sourceLabel: "Dieta registrada!",
        });
      }
      void loadToday();
    } catch {
      setData(previousSnapshot);
      triggerHaptic("error");
      showApolloError("Erro de rede ao registrar refeição.");
    } finally {
      quickLogLockRef.current.delete(lockKey);
      setQuickLoggingKey((curr) => (curr === lockKey ? null : curr));
    }
  };

  const handleOpenWorkout = async (
    day: WorkoutRoutineDay | null,
    modality: WorkoutModality = "strength",
    options?: {
      entryMode?: "live" | "quick";
      quickMinutes?: number;
      cardioActivityId?: string;
      bjjStyle?: "gi" | "nogi";
    }
  ) => {
    triggerHaptic("light");
    const entryMode = options?.entryMode ?? "live";
    setWorkoutEntryMode(entryMode);
    setWorkoutQuickMinutes(options?.quickMinutes);
    setSelectedCardioActivity(options?.cardioActivityId);
    setSelectedBjjStyle(options?.bjjStyle);
    setSelectedModality(modality);
    setSelectedWorkoutDay(modality === "strength" ? day : null);
    setWorkoutOpen(true);

    if (modality !== "strength") return;

    try {
      const res = await fetch("/api/workouts/sessions?limit=5", {
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json()) as {
          previousByExercise?: Record<string, PreviousExerciseSet[]>;
        };
        if (json.previousByExercise) {
          setPreviousByExercise(json.previousByExercise);
        }
      }
    } catch {
      // Non-fatal: workout sheet works without previous hints
    }
  };

  const loggedMacros = useMemo(() => {
    if (!data) return null;
    const optionsById = new Map<
      string,
      {
        estCalories: number | null;
        estProteinG: number | null;
        estCarbsG: number | null;
        estFatG: number | null;
      }
    >();
    for (const slot of data.diet.slots) {
      for (const opt of slot.options) {
        optionsById.set(opt.id, opt);
      }
    }

    let kcal = 0;
    let protein = 0;
    let carbs = 0;
    let fat = 0;
    let hasAnyCalories = false;

    for (const log of data.diet.logs) {
      if (!log.optionId) continue;
      const opt = optionsById.get(log.optionId);
      if (!opt || !opt.estCalories || opt.estCalories <= 0) continue;
      hasAnyCalories = true;
      kcal += opt.estCalories;
      protein += opt.estProteinG ?? 0;
      carbs += opt.estCarbsG ?? 0;
      fat += opt.estFatG ?? 0;
    }

    return hasAnyCalories ? { kcal, protein, carbs, fat } : null;
  }, [data]);

  const mealSchedule = useMemo(() => {
    if (!data) return null;
    return resolveNextMealSlot(
      data.diet.slots,
      data.diet.logs,
      getLocalHourDecimal(data.timezone)
    );
  }, [data]);

  const chronologicalSlots = useMemo(() => {
    if (!data) return [];
    const total = data.diet.slots.length;
    return data.diet.slots
      .map((slot, idx) => {
        const hour = inferSlotHour(slot, idx, total);
        return {
          slot,
          hour,
          hourLabel: slot.timeHint?.trim() || `~${formatHourDecimal(hour)}`,
        };
      })
      .sort((a, b) => a.hour - b.hour);
  }, [data]);

  const myRingColor = normalizeAvatarRingColor(
    (data?.user as { avatarRingColor?: unknown } | undefined)?.avatarRingColor,
    "mint"
  );
  const partnerRingColor = normalizeAvatarRingColor(
    (data?.streak.partner as { avatarRingColor?: unknown } | undefined)
      ?.avatarRingColor,
    "violet"
  );

  const brandLink = (
    <Link
      href="/tandem"
      aria-label="Tandem"
      onClick={() => triggerHaptic("light")}
      className="pressable-touch inline-flex min-h-[44px] items-center"
    >
      <TandemLogo height={18} animated />
    </Link>
  );

  const settingsLink = (
    <Link
      href="/perfil"
      aria-label="Perfil e configurações"
      onClick={() => triggerHaptic("light")}
      className="pressable-touch flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full"
    >
      {data ? (
        <UserAvatar
          src={data.user.avatarUrl}
          name={data.user.displayName}
          size={40}
          ring={myRingColor}
        />
      ) : (
        <span className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)]">
          <AppIcon name="settings" size={18} />
        </span>
      )}
    </Link>
  );

  if (loading) {
    return (
      <div>
        <StickyHeader
          title="Hoje"
          leftAction={brandLink}
          rightAction={settingsLink}
        />
        <div className="space-y-4 px-4 pt-2">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div>
        <StickyHeader
          title="Hoje"
          leftAction={brandLink}
          rightAction={settingsLink}
        />
        <div className="space-y-4 px-4 pt-4">
          {errorBanner && (
            <div
              role="alert"
              className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
            >
              {errorBanner}
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void loadToday();
            }}
            className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center rounded-full bg-[var(--accent-solid-bg)] px-5 text-[14px] font-semibold text-[var(--accent-solid-fg)]"
          >
            Tentar novamente
          </button>
        </div>
      </div>
    );
  }

  const totalSlots = data.diet.totalActiveSlots;
  const mealProgress =
    totalSlots > 0
      ? Math.min(1, data.diet.loggedSlotsCount / totalSlots)
      : 0;
  const mealRadius = 38;
  const mealCircumference = 2 * Math.PI * mealRadius;
  const mealOffset = mealCircumference * (1 - mealProgress);

  const waterPct =
    data.water.goalMl > 0
      ? Math.min(100, Math.round((data.water.totalMl / data.water.goalMl) * 100))
      : 0;

  const firstScheduledDay = data.workout.scheduledDays[0] ?? null;
  const finishedSessions = data.workout.finishedSessionsToday;
  const finishedCount = finishedSessions.length;
  const partnerWorkoutsToday = data.workout.partnerWorkoutsToday ?? 0;
  const partnerFirstName =
    data.streak.partner?.displayName.split(" ")[0] ?? null;

  const revealMotion = (index: number) =>
    prefersReducedMotion
      ? {}
      : {
          initial: { opacity: 0, y: 12 },
          animate: { opacity: 1, y: 0 },
          transition: {
            duration: 0.28,
            delay: index * 0.055,
            ease: [0.22, 1, 0.36, 1] as const,
          },
        };

  return (
    <div>
      <StickyHeader
        title="Hoje"
        subtitle={formatPtBrDate(data.localDate)}
        leftAction={brandLink}
        rightAction={settingsLink}
      />

      <div className="space-y-4 px-4 pt-2">
        <AnimatePresence initial={false}>
          {!workoutOpen &&
            persistedTimer &&
            activeIslandClock &&
            islandPillMeta && (
              <DynamicIslandTimerPill
                key="hoje-dynamic-island-timer"
                label={islandPillMeta.label}
                displaySeconds={activeIslandClock.displaySeconds}
                running={persistedTimer.running}
                accent={islandPillMeta.accent}
                onResume={() => {
                  void handleOpenWorkout(null, persistedTimer.modality, {
                    entryMode: "live",
                    cardioActivityId:
                      persistedTimer.modality === "cardio"
                        ? persistedTimer.cardioActivityId
                        : undefined,
                    bjjStyle:
                      persistedTimer.modality === "jiujitsu"
                        ? persistedTimer.bjjStyle
                        : undefined,
                  });
                }}
              />
            )}
        </AnimatePresence>

        {errorBanner && (
          <div
            role="alert"
            className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
          >
            {errorBanner}
          </div>
        )}

        <motion.div {...revealMotion(0)}>
          <StreakDuelWidget
            myName={data.user.displayName}
            myAvatarUrl={data.user.avatarUrl}
            myRingColor={myRingColor}
            partnerRingColor={partnerRingColor}
            apolloState={data.apolloState}
            me={data.streak.me}
            partner={data.streak.partner}
            coupleStreak={data.streak.coupleStreak}
            weekDays={data.streak.weekDays ?? []}
            todaySummary={{
              dayOfWeek: data.dayOfWeek,
              loggedSlotsCount: data.diet.loggedSlotsCount,
              totalSlots,
              requiredSlots: data.diet.requiredSlotsForCompletion,
              hasScheduledWorkoutToday: data.workout.hasScheduledWorkoutToday,
              workoutDone:
                finishedCount > 0 || data.completion.workoutCompleted,
              workoutLabel:
                finishedSessions[0]?.title ?? firstScheduledDay?.label ?? null,
              workoutsCountToday: finishedCount,
              partnerWorkoutsToday,
              waterMl: data.water.totalMl,
              waterGoalMl: data.water.goalMl,
            }}
          />
        </motion.div>

        {/* Cal AI Daily Rings: Diet Adherence & Water */}
        <motion.div {...revealMotion(1)}>
          <section
            aria-label="Metas diárias de dieta e água"
            className="opal-ambient-card space-y-4 p-5"
          >
            <div className="flex items-center justify-between gap-4">
              <div className="relative flex h-24 w-24 shrink-0 items-center justify-center">
                <svg
                  className="-rotate-90"
                  width="92"
                  height="92"
                  viewBox="0 0 92 92"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient
                      id="tandem-meal-ring-grad"
                      x1="0%"
                      y1="0%"
                      x2="100%"
                      y2="100%"
                    >
                      <stop offset="0%" stopColor="var(--accent-mint)" />
                      <stop offset="100%" stopColor="var(--accent-lime)" />
                    </linearGradient>
                  </defs>
                  <circle
                    cx="46"
                    cy="46"
                    r={mealRadius}
                    fill="none"
                    stroke="var(--surface-3)"
                    strokeWidth="8"
                  />
                  <circle
                    cx="46"
                    cy="46"
                    r={mealRadius}
                    fill="none"
                    stroke="url(#tandem-meal-ring-grad)"
                    strokeWidth="8"
                    strokeLinecap="round"
                    strokeDasharray={mealCircumference}
                    strokeDashoffset={mealOffset}
                    className="transition-[stroke-dashoffset] duration-500 ease-[var(--ease-out)]"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                  <span className="font-lcd text-[18px] font-bold text-[var(--text-primary)]">
                    <AnimatedNumber value={data.diet.loggedSlotsCount} />/
                    {totalSlots}
                  </span>
                  <span className="text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                    refeições
                  </span>
                </div>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[17px] font-bold text-[var(--text-primary)]">
                    Dieta de hoje
                  </h2>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      data.completion.mealCompleted
                        ? "bg-[var(--status-success-soft)] text-[var(--status-success)]"
                        : "bg-[var(--surface-3)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {data.completion.mealCompleted
                      ? "Meta 80% ok"
                      : `Meta: ${data.diet.requiredSlotsForCompletion}`}
                  </span>
                </div>

                <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
                  Refeições livres na semana:{" "}
                  <span className="font-lcd font-semibold text-[var(--text-primary)]">
                    {data.diet.freeMealsUsedThisWeek}/
                    {data.diet.weeklyFreeMealsLimit}
                  </span>
                </p>

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("light");
                      setDietScheduleOpen(true);
                    }}
                    className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3.5 text-[13px] font-semibold text-[var(--accent-mint-text)]"
                  >
                    <AppIcon name="utensils" size={14} />
                    <span>Ver dieta de hoje</span>
                  </button>

                  <Link
                    href="/dieta"
                    onClick={() => triggerHaptic("light")}
                    className="pressable-touch inline-flex min-h-[44px] items-center gap-1 rounded-full bg-[var(--surface-3)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)]"
                  >
                    <span>Registrar refeição</span>
                    <AppIcon name="chevronRight" size={14} />
                  </Link>
                </div>
              </div>
            </div>

            {/* Interactive Next Meal Pill / Row */}
            {totalSlots > 0 && mealSchedule && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  setDietScheduleOpen(true);
                }}
                className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)]/80 px-3.5 py-2.5 text-left transition-colors hover:border-[var(--accent-mint-border)]"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                      mealSchedule.allDone
                        ? "bg-[var(--status-success-soft)] text-[var(--status-success)]"
                        : "bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                    }`}
                  >
                    <AppIcon
                      name={mealSchedule.allDone ? "checkCircle" : "timer"}
                      filled={mealSchedule.allDone}
                      size={16}
                    />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                      {mealSchedule.allDone
                        ? "Todas as refeições de hoje concluídas!"
                        : `Agora: ${mealSchedule.currentOrNextSlot?.name ?? "Próxima refeição"} (${mealSchedule.scheduledHourLabel ?? ""})`}
                    </p>
                    <p className="truncate text-[11px] text-[var(--text-secondary)]">
                      {mealSchedule.allDone
                        ? "Toque para revisar o cardápio completo de hoje"
                        : "Toque para escolher ou registrar rápido"}
                    </p>
                  </div>
                </div>
                <AppIcon
                  name="chevronRight"
                  size={16}
                  className="shrink-0 text-[var(--text-secondary)]"
                />
              </button>
            )}

            {(loggedMacros || data.user.dailyKcalTarget) && (
              <div className="flex flex-wrap gap-2">
                {loggedMacros && (
                  <>
                    <span className="font-lcd rounded-full border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 py-1 text-[12px] font-semibold text-[var(--text-primary)]">
                      {loggedMacros.kcal} kcal
                    </span>
                    {loggedMacros.protein > 0 && (
                      <span className="font-lcd rounded-full border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 py-1 text-[12px] text-[var(--text-secondary)]">
                        P {loggedMacros.protein}g
                      </span>
                    )}
                    {loggedMacros.carbs > 0 && (
                      <span className="font-lcd rounded-full border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 py-1 text-[12px] text-[var(--text-secondary)]">
                        C {loggedMacros.carbs}g
                      </span>
                    )}
                    {loggedMacros.fat > 0 && (
                      <span className="font-lcd rounded-full border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 py-1 text-[12px] text-[var(--text-secondary)]">
                        G {loggedMacros.fat}g
                      </span>
                    )}
                  </>
                )}
                {data.user.dailyKcalTarget && (
                  <span className="font-lcd rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 py-1 text-[12px] text-[var(--text-secondary)]">
                    Alvo {data.user.dailyKcalTarget} kcal
                  </span>
                )}
              </div>
            )}

            {/* Water Progress Bar */}
            <div className="border-t border-[var(--border-hairline)] pt-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AppIcon
                    name="drop"
                    filled={waterPct >= 100}
                    size={18}
                    className="text-[var(--accent-mint-text)]"
                  />
                  <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Hidratação
                  </span>
                </div>
                <span className="font-lcd text-[13px] font-semibold text-[var(--text-secondary)]">
                  <AnimatedNumber value={data.water.totalMl} /> /{" "}
                  {data.water.goalMl} ml ({waterPct}%)
                </span>
              </div>

              <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                <div
                  className="h-full rounded-full transition-[width] duration-300 ease-[var(--ease-out)]"
                  style={{
                    width: `${waterPct}%`,
                    backgroundImage: "var(--grad-progress)",
                  }}
                />
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={waterPending}
                  onClick={() => void handleAddWater(250)}
                  className="pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)] disabled:opacity-60"
                >
                  <AppIcon name="plus" size={15} />
                  <span className="font-lcd">250ml</span>
                </button>
                <button
                  type="button"
                  disabled={waterPending}
                  onClick={() => void handleAddWater(500)}
                  className="pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)] disabled:opacity-60"
                >
                  <AppIcon name="plus" size={15} />
                  <span className="font-lcd">500ml</span>
                </button>
              </div>
            </div>
          </section>
        </motion.div>

        {/* Scheduled Workout Quick-Start Card */}
        <motion.div {...revealMotion(2)}>
          <section aria-label="Treino do dia">
            <GroupedSection
              title="Treino de hoje"
              rightLabel={
                finishedCount > 0 ? (
                  <span className="font-lcd inline-flex items-center gap-1 rounded-full bg-[var(--status-success-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--status-success)]">
                    {finishedCount === 1
                      ? "1 pago"
                      : `${finishedCount} treinos hoje`}
                  </span>
                ) : (
                  (data.workout.routineName ?? undefined)
                )
              }
            >
              {finishedCount > 0 ? (
                <div className="space-y-3 p-4">
                  {partnerWorkoutsToday > 0 && partnerFirstName && (
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                      <AppIcon
                        name="flame"
                        size={12}
                        className="text-[var(--accent-peach)]"
                      />
                      <span className="font-lcd">
                        {partnerFirstName}: {partnerWorkoutsToday} ·{" "}
                        {finishedCount + partnerWorkoutsToday} juntos hoje
                      </span>
                    </div>
                  )}

                  <div className="space-y-2.5">
                    {finishedSessions.map((session) => {
                      const mod = normalizeWorkoutModality(session.modality);
                      const summary = formatWorkoutSessionSummary(session);
                      return (
                        <div
                          key={session.id}
                          className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)]/65 px-3 py-2.5"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${MODALITY_BADGE_CLASSES[mod]}`}
                            >
                              <AppIcon name={MODALITY_ICONS[mod]} size={18} />
                            </span>
                            <div className="min-w-0">
                              <p className="truncate text-[14px] font-bold text-[var(--text-primary)]">
                                {session.title}
                              </p>
                              <p className="font-lcd truncate text-[12px] text-[var(--text-secondary)]">
                                {summary.primaryMetric} ·{" "}
                                {summary.secondaryMetric}
                              </p>
                            </div>
                          </div>
                          <span className="shrink-0 rounded-full bg-[var(--status-success-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--status-success)]">
                            Pago
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-0.5">
                    {(["strength", "cardio", "jiujitsu"] as const).map(
                      (mod) => (
                        <motion.button
                          key={mod}
                          type="button"
                          whileTap={
                            prefersReducedMotion ? undefined : { scale: 0.96 }
                          }
                          onClick={() => void handleOpenWorkout(null, mod)}
                          className="pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-2.5 text-[12px] font-semibold text-[var(--text-primary)]"
                        >
                          <AppIcon name={MODALITY_ICONS[mod]} size={14} />
                          <span className="truncate">
                            + {getModalityLabel(mod)}
                          </span>
                        </motion.button>
                      )
                    )}
                  </div>

                  <motion.button
                    type="button"
                    whileTap={
                      prefersReducedMotion ? undefined : { scale: 0.97 }
                    }
                    onClick={() =>
                      void handleOpenWorkout(null, "jiujitsu", {
                        entryMode: "quick",
                        quickMinutes: 60,
                      })
                    }
                    className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5 text-[12px] font-semibold text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                  >
                    <AppIcon name="timer" size={14} />
                    <span>Já treinei · Esqueci de ligar</span>
                  </motion.button>
                </div>
              ) : firstScheduledDay ? (
                <div className="space-y-3 p-4">
                  {partnerWorkoutsToday > 0 && partnerFirstName && (
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                      <AppIcon
                        name="flame"
                        size={12}
                        className="text-[var(--accent-peach)]"
                      />
                      <span className="font-lcd">
                        {partnerFirstName}: {partnerWorkoutsToday}{" "}
                        {partnerWorkoutsToday === 1
                          ? "treino hoje"
                          : "treinos hoje"}
                      </span>
                    </div>
                  )}

                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-[17px] font-bold text-[var(--text-primary)]">
                        {firstScheduledDay.label}
                      </h3>
                      <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                        {firstScheduledDay.exercises.length} exercícios
                        programados
                      </p>
                    </div>
                    <span className="rounded-full bg-[var(--accent-mint-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-mint-text)]">
                      Pendente
                    </span>
                  </div>

                  {firstScheduledDay.focusMuscles.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {firstScheduledDay.focusMuscles.map((m) => (
                        <span
                          key={m}
                          className="rounded-full bg-[var(--surface-3)] px-2.5 py-0.5 text-[11px] font-medium capitalize text-[var(--text-secondary)]"
                        >
                          {m}
                        </span>
                      ))}
                    </div>
                  )}

                  <motion.button
                    type="button"
                    whileTap={
                      prefersReducedMotion ? undefined : { scale: 0.97 }
                    }
                    onClick={() =>
                      void handleOpenWorkout(firstScheduledDay, "strength")
                    }
                    className="opal-bottom-lit-pill pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold"
                  >
                    <AppIcon name="dumbbell" size={17} />
                    <span>Iniciar treino de hoje</span>
                  </motion.button>

                  <div className="grid grid-cols-2 gap-2">
                    <motion.button
                      type="button"
                      whileTap={
                        prefersReducedMotion ? undefined : { scale: 0.96 }
                      }
                      onClick={() => void handleOpenWorkout(null, "cardio")}
                      className="pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-[13px] font-semibold text-[var(--text-primary)]"
                    >
                      <AppIcon name="activity" size={15} />
                      <span>Cardio</span>
                    </motion.button>
                    <motion.button
                      type="button"
                      whileTap={
                        prefersReducedMotion ? undefined : { scale: 0.96 }
                      }
                      onClick={() => void handleOpenWorkout(null, "jiujitsu")}
                      className="pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-[13px] font-semibold text-[var(--text-primary)]"
                    >
                      <AppIcon name="kimono" size={15} />
                      <span>Jiu-Jitsu</span>
                    </motion.button>
                  </div>

                  <motion.button
                    type="button"
                    whileTap={
                      prefersReducedMotion ? undefined : { scale: 0.97 }
                    }
                    onClick={() =>
                      void handleOpenWorkout(null, "jiujitsu", {
                        entryMode: "quick",
                        quickMinutes: 60,
                      })
                    }
                    className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5 text-[12px] font-semibold text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                  >
                    <AppIcon name="timer" size={14} />
                    <span>Já treinei · Esqueci de ligar</span>
                  </motion.button>
                </div>
              ) : (
                <div className="space-y-3 p-4">
                  {partnerWorkoutsToday > 0 && partnerFirstName && (
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                      <AppIcon
                        name="flame"
                        size={12}
                        className="text-[var(--accent-peach)]"
                      />
                      <span className="font-lcd">
                        {partnerFirstName}: {partnerWorkoutsToday}{" "}
                        {partnerWorkoutsToday === 1
                          ? "treino hoje"
                          : "treinos hoje"}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-3)] text-[var(--text-secondary)]">
                      <AppIcon name="calendar" size={18} />
                    </span>
                    <div>
                      <p className="text-[15px] font-semibold text-[var(--text-primary)]">
                        Dia de descanso programado
                      </p>
                      <p className="text-[12px] text-[var(--text-secondary)]">
                        Seu streak hoje depende apenas da meta de dieta.
                      </p>
                    </div>
                  </div>
                  <motion.button
                    type="button"
                    whileTap={
                      prefersReducedMotion ? undefined : { scale: 0.97 }
                    }
                    onClick={() => void handleOpenWorkout(null, "strength")}
                    className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)]"
                  >
                    <AppIcon name="dumbbell" size={15} />
                    <span>Iniciar Treino Livre</span>
                  </motion.button>

                  <div className="grid grid-cols-2 gap-2">
                    <motion.button
                      type="button"
                      whileTap={
                        prefersReducedMotion ? undefined : { scale: 0.96 }
                      }
                      onClick={() => void handleOpenWorkout(null, "cardio")}
                      className="pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-[13px] font-semibold text-[var(--text-primary)]"
                    >
                      <AppIcon name="activity" size={15} />
                      <span>Cardio</span>
                    </motion.button>
                    <motion.button
                      type="button"
                      whileTap={
                        prefersReducedMotion ? undefined : { scale: 0.96 }
                      }
                      onClick={() => void handleOpenWorkout(null, "jiujitsu")}
                      className="pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-[13px] font-semibold text-[var(--text-primary)]"
                    >
                      <AppIcon name="kimono" size={15} />
                      <span>Jiu-Jitsu</span>
                    </motion.button>
                  </div>

                  <motion.button
                    type="button"
                    whileTap={
                      prefersReducedMotion ? undefined : { scale: 0.97 }
                    }
                    onClick={() =>
                      void handleOpenWorkout(null, "jiujitsu", {
                        entryMode: "quick",
                        quickMinutes: 60,
                      })
                    }
                    className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5 text-[12px] font-semibold text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                  >
                    <AppIcon name="timer" size={14} />
                    <span>Já treinei · Esqueci de ligar</span>
                  </motion.button>
                </div>
              )}
            </GroupedSection>
          </section>
        </motion.div>
      </div>

      {/* Time-of-Day Smart Diet Schedule Modal */}
      <SpringSheet
        open={dietScheduleOpen}
        onClose={() => setDietScheduleOpen(false)}
        title="Dieta de hoje"
        subtitle={formatPtBrDate(data.localDate)}
        initialDetent="large"
      >
        <div className="space-y-4">
          {/* Compact Apollo + Progress Summary */}
          <div className="flex items-center gap-3 rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3.5">
            <ApolloMascot
              state={mealSchedule?.allDone ? "fire" : "blink"}
              size={72}
              moodGlow={mealSchedule?.allDone ? "amber" : "mint"}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-1.5">
                <span className="font-lcd text-[22px] font-bold text-[var(--text-primary)]">
                  <AnimatedNumber value={data.diet.loggedSlotsCount} />/
                  {totalSlots}
                </span>
                <span className="text-[13px] font-semibold text-[var(--text-secondary)]">
                  refeições
                </span>
              </div>
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                {mealSchedule?.allDone
                  ? "Dia fechado na dieta! Continue hidratado."
                  : `Meta diária: ${data.diet.requiredSlotsForCompletion} de ${totalSlots} refeições.`}
              </p>
            </div>
          </div>

          {/* Highlighted "Próxima refeição agora" Quick-Log Block */}
          {mealSchedule?.currentOrNextSlot && (
            <div className="space-y-2.5 rounded-[24px] border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)]/50 p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-1)]/90 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent-mint-text)]">
                  <AppIcon name="timer" size={12} />
                  <span>Próxima refeição agora</span>
                </span>
                {mealSchedule.scheduledHourLabel && (
                  <span className="font-lcd text-[12px] font-semibold text-[var(--text-secondary)]">
                    {mealSchedule.scheduledHourLabel}
                  </span>
                )}
              </div>

              <h3 className="text-[17px] font-bold text-[var(--text-primary)]">
                {mealSchedule.currentOrNextSlot.name}
              </h3>

              {mealSchedule.currentOrNextSlot.options.length > 0 ? (
                <div className="space-y-2">
                  {mealSchedule.currentOrNextSlot.options.map((opt) => {
                    const slot = mealSchedule.currentOrNextSlot!;
                    const lockKey = `${slot.id}:${opt.id}`;
                    const isLogging = quickLoggingKey === lockKey;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={Boolean(quickLoggingKey)}
                        onClick={() => void handleQuickLogMeal(slot, opt)}
                        className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3.5 py-2.5 text-left transition-colors hover:border-[var(--accent-mint-border)] disabled:opacity-60"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                            {opt.title}
                          </p>
                          {opt.items.length > 0 && (
                            <p className="mt-0.5 line-clamp-2 text-[12px] text-[var(--text-secondary)]">
                              {opt.items.join(" · ")}
                            </p>
                          )}
                          {opt.estCalories ? (
                            <p className="font-lcd mt-1 text-[11px] text-[var(--text-muted)]">
                              {opt.estCalories} kcal
                              {opt.estProteinG ? ` · P ${opt.estProteinG}g` : ""}
                            </p>
                          ) : null}
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--accent-mint-soft)] px-3 py-1.5 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                          <AppIcon
                            name={isLogging ? "timer" : "check"}
                            size={13}
                          />
                          <span>{isLogging ? "Salvando" : "Registrar"}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <button
                  type="button"
                  disabled={Boolean(quickLoggingKey)}
                  onClick={() =>
                    void handleQuickLogMeal(
                      mealSchedule.currentOrNextSlot!,
                      null
                    )
                  }
                  className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-4 text-[13px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-60"
                >
                  <AppIcon name="check" size={15} />
                  <span>Registrar {mealSchedule.currentOrNextSlot.name}</span>
                </button>
              )}
            </div>
          )}

          {/* Chronological Slot Schedule */}
          {chronologicalSlots.length > 0 ? (
            <GroupedSection title="Agenda de hoje">
              {chronologicalSlots.map(({ slot, hourLabel }) => {
                const isDone = mealSchedule?.completedSlotIds.has(slot.id);
                const isNext =
                  !isDone && mealSchedule?.currentOrNextSlot?.id === slot.id;

                return (
                  <GroupedRow
                    key={slot.id}
                    title={slot.name}
                    subtitle={
                      <span className="font-lcd text-[12px] text-[var(--text-secondary)]">
                        {hourLabel}
                        {slot.options.length > 0
                          ? ` · ${slot.options.length} ${slot.options.length === 1 ? "opção" : "opções"}`
                          : ""}
                      </span>
                    }
                    trailing={
                      isDone ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-success-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--status-success)]">
                          <AppIcon name="check" size={12} />
                          <span>Feita</span>
                        </span>
                      ) : isNext ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-mint-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-mint-text)]">
                          <span>Próxima agora</span>
                        </span>
                      ) : (
                        <span className="rounded-full bg-[var(--surface-3)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                          Mais tarde
                        </span>
                      )
                    }
                  />
                );
              })}
            </GroupedSection>
          ) : (
            <GroupedSection>
              <div className="p-4 text-center text-[13px] text-[var(--text-secondary)]">
                Nenhuma refeição estruturada no plano ativo.
              </div>
            </GroupedSection>
          )}

          <Link
            href="/dieta"
            onClick={() => {
              triggerHaptic("light");
              setDietScheduleOpen(false);
            }}
            className="opal-bottom-lit-pill pressable-touch flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full px-5 text-[14px] font-semibold"
          >
            <AppIcon name="utensils" size={16} />
            <span>Abrir plano completo e receitas</span>
          </Link>
        </div>
      </SpringSheet>

      <ActiveWorkoutSheet
        open={workoutOpen}
        onClose={() => setWorkoutOpen(false)}
        day={selectedWorkoutDay}
        paired={data.paired}
        initialModality={selectedModality}
        initialCardioActivity={selectedCardioActivity}
        initialJiuJitsuStyle={selectedBjjStyle}
        initialEntryMode={workoutEntryMode}
        initialQuickMinutes={workoutQuickMinutes}
        previousByExercise={previousByExercise}
        onSaved={() => {
          void loadToday();
        }}
      />
    </div>
  );
}
