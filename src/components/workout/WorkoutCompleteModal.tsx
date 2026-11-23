"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useMemo, useState } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { ShareCardGallerySheet } from "@/components/share/ShareCardGallerySheet";
import { emitStreakCelebration } from "@/components/streak/StreakCelebrationModal";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, type AppIconName } from "@/components/ui/AppIcon";
import { TandemLogo } from "@/components/ui/TandemLogo";
import { showApolloError, showApolloSuccess } from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import type { ShareCardPayload } from "@/lib/share/story-card-renderer";
import { readStoredAppAccent } from "@/lib/theme/appearance";
import type {
  CardioWorkoutDetails,
  JiuJitsuWorkoutDetails,
  WorkoutSessionRecord,
} from "@/lib/types/app";
import {
  formatPaceMinPerKm,
  getModalityLabel,
  normalizeWorkoutModality,
  parseSessionDetails,
} from "@/lib/workouts/modalities";

export interface WorkoutCompleteData {
  session: WorkoutSessionRecord;
  previousSession?: WorkoutSessionRecord | null;
  sharedToFeed: boolean;
  streakAdvanced?: boolean;
  newStreak?: number;
  coupleStreak?: number;
  coupleAdvanced?: boolean;
  earnedFreezeToken?: boolean;
}

export interface WorkoutCompleteModalProps {
  open: boolean;
  data: WorkoutCompleteData | null;
  onClose: () => void;
  onSharedToFeed?: () => void;
}

interface OpenMetricItem {
  value: string;
  label: string;
  icon: AppIconName;
  iconClassName: string;
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/**
 * Post-workout editorial celebration modal:
 * open dark canvas, slim animated completion ring, depth-layered Apollo,
 * borderless metrics, open Workout Pulse comparison, hairline exercise highlights,
 * and sticky safe-area action footer.
 */
export function WorkoutCompleteModal({
  open,
  data,
  onClose,
  onSharedToFeed,
}: WorkoutCompleteModalProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [pulseMetric, setPulseMetric] = useState<"volume" | "sets">("volume");
  const [sharingToChat, setSharingToChat] = useState(false);
  const [sharedSessionId, setSharedSessionId] = useState<string | null>(null);
  const [storyGalleryOpen, setStoryGalleryOpen] = useState(false);

  const summary = useMemo(() => {
    if (!data) return null;
    const { session, previousSession } = data;
    const modality = normalizeWorkoutModality(session.modality);
    const details = parseSessionDetails(modality, session.details);
    const durationMin = Math.max(
      1,
      Math.round((session.durationSeconds ?? 60) / 60)
    );

    const completedSets = session.sets.filter((s) => s.completed);
    const totalReps = completedSets.reduce((acc, s) => acc + s.reps, 0);

    const byExercise = new Map<
      string,
      { name: string; setsCount: number; bestWeightKg: number; totalReps: number }
    >();
    for (const s of completedSets) {
      const key = s.exerciseName.trim().toLowerCase();
      const curr = byExercise.get(key) ?? {
        name: s.exerciseName.trim(),
        setsCount: 0,
        bestWeightKg: 0,
        totalReps: 0,
      };
      curr.setsCount += 1;
      curr.totalReps += s.reps;
      if (s.weightKg > curr.bestWeightKg) {
        curr.bestWeightKg = s.weightKg;
      }
      byExercise.set(key, curr);
    }

    const exercises = Array.from(byExercise.values());

    const cardioKcal =
      modality === "cardio"
        ? (details as CardioWorkoutDetails).caloriesKcal
        : null;
    const estCalories =
      typeof cardioKcal === "number" && cardioKcal > 0
        ? Math.round(cardioKcal)
        : Math.max(
            12,
            Math.round(
              durationMin * (modality === "jiujitsu" ? 9.5 : 6.2)
            )
          );

    const prevVol = previousSession?.totalVolumeKg ?? 0;
    const prevSets =
      previousSession?.sets?.filter((s) => s.completed).length ?? 0;
    const prevDurationMin = previousSession?.durationSeconds
      ? Math.max(1, Math.round(previousSession.durationSeconds / 60))
      : 0;

    const startedDate = new Date(session.startedAt);
    const dateLabel = new Intl.DateTimeFormat("pt-BR", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(startedDate);
    const shortDateLabel = new Intl.DateTimeFormat("pt-BR", {
      day: "2-digit",
      month: "short",
    }).format(startedDate);
    const weekdayLabel = new Intl.DateTimeFormat("pt-BR", {
      weekday: "long",
    }).format(startedDate);

    return {
      modality,
      details,
      durationMin,
      completedSetsCount: completedSets.length,
      totalReps,
      exercises,
      estCalories,
      prevVol,
      prevSets,
      prevDurationMin,
      dateLabel,
      shortDateLabel,
      weekdayLabel,
    };
  }, [data]);

  const isAlreadyShared =
    Boolean(data?.sharedToFeed) ||
    (Boolean(data?.session.id) && sharedSessionId === data?.session.id);

  const handleCloseFlow = () => {
    const streakAdv = data?.streakAdvanced;
    const streakNum = data?.newStreak ?? 1;
    const coupleNum = data?.coupleStreak ?? 0;
    const coupleAdv = data?.coupleAdvanced;
    const earnedFreeze = data?.earnedFreezeToken;
    onClose();
    if (streakAdv) {
      window.setTimeout(() => {
        emitStreakCelebration({
          currentStreak: streakNum,
          coupleStreak: coupleNum,
          coupleAdvanced: coupleAdv,
          earnedFreezeToken: earnedFreeze,
          sourceLabel: data?.session.title ?? "Treino pago!",
        });
      }, 180);
    }
  };

  const handlePostToFeed = async () => {
    if (!data || sharingToChat || isAlreadyShared) {
      return;
    }

    setSharingToChat(true);
    triggerHaptic("light");
    try {
      const res = await fetch("/api/social/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          postType: "workout",
          refId: data.session.id,
          caption: `${data.session.title} concluído (${summary?.durationMin ?? 1} min)`,
          photoUrl: data.session.photoUrl ?? null,
          metadata: {
            title: data.session.title,
            modality: summary?.modality ?? "strength",
            details: summary?.details ?? {},
            durationSeconds: data.session.durationSeconds,
            totalVolumeKg: data.session.totalVolumeKg,
            setsCount: summary?.completedSetsCount ?? 0,
            exercises: summary?.exercises ?? [],
          },
        }),
      });
      if (!res.ok) {
        throw new Error("Erro ao publicar no feed");
      }
      setSharedSessionId(data.session.id);
      triggerHaptic("confirm");
      showApolloSuccess("Publicado no feed do Tandem!", "flex");
      onSharedToFeed?.();
    } catch {
      triggerHaptic("error");
      showApolloError("Não foi possível publicar no feed agora.");
    } finally {
      setSharingToChat(false);
    }
  };

  const sharePayload: ShareCardPayload | null =
    data && summary
      ? {
          kind: "workout",
          title: data.session.title,
          subtitle: getModalityLabel(summary.modality),
          dateLabel: summary.dateLabel,
          weekdayLabel: summary.weekdayLabel,
          heroValue: `${summary.durationMin}`,
          heroUnit: "min de treino",
          accentColor: readStoredAppAccent(),
          streakDays: data.newStreak,
          coupleStreak: data.coupleStreak,
          metrics:
            summary.modality === "cardio"
              ? [
                  { label: "Duração", value: `${summary.durationMin}m` },
                  {
                    label: "Distância",
                    value: (summary.details as CardioWorkoutDetails).distanceKm
                      ? `${(summary.details as CardioWorkoutDetails).distanceKm}km`
                      : "Livre",
                  },
                  { label: "Calorias", value: `${summary.estCalories}` },
                ]
              : summary.modality === "jiujitsu"
                ? [
                    { label: "Duração", value: `${summary.durationMin}m` },
                    {
                      label: "Rounds",
                      value: `${(summary.details as JiuJitsuWorkoutDetails).rounds ?? 0}`,
                    },
                    {
                      label: "Estilo",
                      value:
                        (summary.details as JiuJitsuWorkoutDetails).style === "nogi"
                          ? "No-Gi"
                          : "Gi",
                    },
                  ]
                : [
                    ...(Math.round(data.session.totalVolumeKg) > 0
                      ? [
                          {
                            label: "Volume",
                            value: `${Math.round(data.session.totalVolumeKg)}kg`,
                          },
                        ]
                      : []),
                    { label: "Calorias", value: `${summary.estCalories}` },
                    { label: "Duração", value: `${summary.durationMin}m` },
                    { label: "Séries", value: `${summary.completedSetsCount}` },
                  ],
          exercises: summary.exercises,
        }
      : null;

  const openMetrics: OpenMetricItem[] = useMemo(() => {
    if (!data || !summary) return [];

    const slot1: OpenMetricItem = {
      value: `${summary.estCalories} kcal`,
      label: "Calorias",
      icon: "flame",
      iconClassName: "text-[var(--accent-peach)]",
    };

    if (summary.modality === "cardio") {
      const cardio = summary.details as CardioWorkoutDetails;
      const hasDistance =
        typeof cardio.distanceKm === "number" && cardio.distanceKm > 0;
      const pace = formatPaceMinPerKm(
        data.session.durationSeconds,
        cardio.distanceKm
      );

      return [
        slot1,
        {
          value: hasDistance
            ? `${cardio.distanceKm} km`
            : `${summary.durationMin} min`,
          label: hasDistance ? "Distância" : "Duração",
          icon: "activity",
          iconClassName: "text-[var(--accent-mint-text)]",
        },
        {
          value: pace ?? cardio.avgHeartRateZone ?? "Livre",
          label: pace ? "Pace" : "Zona",
          icon: "trendUp",
          iconClassName: "text-[var(--accent-peach)]",
        },
      ];
    }

    if (summary.modality === "jiujitsu") {
      const bjj = summary.details as JiuJitsuWorkoutDetails;
      const hasRounds = typeof bjj.rounds === "number" && bjj.rounds > 0;
      return [
        slot1,
        {
          value: hasRounds ? `${bjj.rounds} rds` : `${summary.durationMin} min`,
          label: hasRounds ? "Rounds" : "Duração",
          icon: "timer",
          iconClassName: "text-[var(--accent-mint-text)]",
        },
        {
          value: bjj.style === "nogi" ? "No-Gi" : "Gi",
          label: "Tatame",
          icon: "kimono",
          iconClassName: "text-[var(--accent-peach)]",
        },
      ];
    }

    const totalVolume = Math.round(data.session.totalVolumeKg);
    const slot2HasSets = summary.completedSetsCount > 0;
    const slot3Value =
      totalVolume > 0
        ? `${totalVolume} kg`
        : summary.totalReps > 0
          ? `${summary.totalReps}`
          : `${summary.durationMin} min`;
    const slot3Label =
      totalVolume > 0
        ? "Volume"
        : summary.totalReps > 0
          ? "Repetições"
          : "Tempo";

    return [
      slot1,
      {
        value: `${slot2HasSets ? summary.completedSetsCount : summary.exercises.length}`,
        label: slot2HasSets ? "Séries" : "Exercícios",
        icon: "dumbbell",
        iconClassName: "text-[var(--accent-mint-text)]",
      },
      {
        value: slot3Value,
        label: slot3Label,
        icon: "bolt",
        iconClassName: "text-[var(--accent-peach)]",
      },
    ];
  }, [data, summary]);

  const currentBarValue =
    summary?.modality === "strength"
      ? pulseMetric === "volume"
        ? Math.round(data?.session.totalVolumeKg ?? 0)
        : summary.completedSetsCount
      : summary?.durationMin ?? 0;
  const prevBarValue =
    summary?.modality === "strength"
      ? pulseMetric === "volume"
        ? Math.round(summary.prevVol)
        : summary.prevSets
      : summary?.prevDurationMin ?? 0;
  const maxPulse = Math.max(1, currentBarValue, prevBarValue);
  const pulseUnit =
    summary?.modality === "strength"
      ? pulseMetric === "volume"
        ? " kg"
        : " séries"
      : " min";
  const prevPct =
    prevBarValue > 0
      ? Math.max(6, Math.round((prevBarValue / maxPulse) * 100))
      : 0;
  const todayPct = Math.max(10, Math.round((currentBarValue / maxPulse) * 100));

  return (
    <>
      <AnimatePresence>
        {open && data && summary && (
          <motion.div
            key="workout-complete-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Treino concluído"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, y: 18 }
            }
            animate={{ opacity: 1, y: 0 }}
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, y: 12 }
            }
            transition={{ duration: 0.24, ease: EASE_OUT }}
            className="fixed inset-0 z-[70] flex flex-col overflow-y-auto overscroll-contain bg-[var(--bg-canvas)] text-[var(--text-primary)]"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none fixed inset-0"
              style={{ backgroundImage: "var(--halo-ambient)" }}
            />

            <div className="relative z-10 mx-auto flex min-h-full w-full max-w-md flex-1 flex-col gap-7 px-5 pt-[max(40px,calc(env(safe-area-inset-top)+12px))]">
              {/* Header */}
              <header className="flex items-center justify-between gap-2">
                <motion.button
                  type="button"
                  aria-label="Fechar resumo"
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                  onClick={handleCloseFlow}
                  className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--text-primary)] transition-[transform,opacity] duration-150 ease-out [-webkit-tap-highlight-color:transparent]"
                >
                  <AppIcon name="close" size={18} />
                </motion.button>

                <div className="flex flex-col items-center justify-center">
                  <TandemLogo height={14} animated={false} className="opacity-85" />
                  <span className="mt-0.5 text-[14px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                    Treino concluído
                  </span>
                </div>

                <motion.button
                  type="button"
                  aria-label="Gerar Card PNG para Story"
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                  onClick={() => {
                    triggerHaptic("light");
                    setStoryGalleryOpen(true);
                  }}
                  className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--accent-mint-text)] transition-[transform,opacity] duration-150 ease-out [-webkit-tap-highlight-color:transparent]"
                >
                  <AppIcon name="share" size={17} />
                </motion.button>
              </header>

              {/* Editorial Hero Title + Slim Ring + Depth-Layered Apollo */}
              <section className="flex flex-col items-center pt-1 text-center">
                <h1 className="text-[26px] font-bold leading-tight tracking-[-0.03em] text-[var(--text-primary)]">
                  {data.session.title}
                </h1>
                <p className="font-lcd mt-1.5 text-[12px] text-[var(--text-secondary)]">
                  {getModalityLabel(summary.modality)} · {summary.shortDateLabel}
                </p>

                <motion.div
                  initial={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : { scale: 0.92, opacity: 0 }
                  }
                  animate={{ scale: 1, opacity: 1 }}
                  transition={
                    prefersReducedMotion
                      ? { duration: 0.18 }
                      : { type: "spring", duration: 0.48, bounce: 0, delay: 0.04 }
                  }
                  className="relative mt-6 flex h-[172px] w-[172px] items-center justify-center"
                >
                  <svg
                    viewBox="0 0 172 172"
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full -rotate-90 drop-shadow-[0_0_16px_color-mix(in_srgb,var(--accent-mint)_28%,transparent)]"
                  >
                    <defs>
                      <linearGradient
                        id="workout-complete-ring-grad"
                        x1="0%"
                        y1="0%"
                        x2="100%"
                        y2="100%"
                      >
                        <stop offset="0%" stopColor="var(--accent-peach)" />
                        <stop offset="100%" stopColor="var(--accent-mint)" />
                      </linearGradient>
                    </defs>
                    <circle
                      cx="86"
                      cy="86"
                      r="81"
                      fill="none"
                      stroke="var(--surface-2)"
                      strokeWidth="4"
                    />
                    <motion.circle
                      cx="86"
                      cy="86"
                      r="81"
                      fill="none"
                      stroke="url(#workout-complete-ring-grad)"
                      strokeWidth="5"
                      strokeLinecap="round"
                      initial={
                        prefersReducedMotion
                          ? { pathLength: 1, opacity: 1 }
                          : { pathLength: 0.12, opacity: 0.4 }
                      }
                      animate={{ pathLength: 1, opacity: 1 }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : { duration: 0.72, ease: EASE_OUT, delay: 0.08 }
                      }
                    />
                  </svg>

                  <div className="relative z-10 flex flex-col items-center justify-center">
                    <span className="font-lcd text-[36px] font-black leading-none tracking-tight text-[var(--text-primary)]">
                      <AnimatedNumber value={summary.durationMin} /> min
                    </span>
                    <span className="mt-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                      de treino pago
                    </span>
                  </div>

                  {/* Foreground Depth-Layered Apollo */}
                  <motion.div
                    initial={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, scale: 0.9, y: 8 }
                    }
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0.18 }
                        : {
                            type: "spring",
                            duration: 0.5,
                            bounce: 0,
                            delay: 0.14,
                          }
                    }
                    className="pointer-events-none absolute -bottom-3 -right-5 z-20 rotate-[-5deg] drop-shadow-[0_14px_24px_rgba(0,0,0,0.75)]"
                  >
                    <ApolloMascot
                      state="flex"
                      size={86}
                      moodGlow="mint"
                      priority
                      decorative
                    />
                  </motion.div>
                </motion.div>
              </section>

              {/* 3 Borderless Open Metrics */}
              <section
                aria-label="Métricas principais do treino"
                className="grid grid-cols-3 gap-3 pt-1 text-center"
              >
                {openMetrics.map((metric) => (
                  <div key={metric.label} className="min-w-0 px-1 py-1">
                    <span className="font-lcd block truncate text-[20px] font-bold tracking-tight text-[var(--text-primary)]">
                      {metric.value}
                    </span>
                    <span className="mt-1 inline-flex items-center justify-center gap-1 text-[11px] text-[var(--text-secondary)]">
                      <AppIcon
                        name={metric.icon}
                        size={12}
                        className={metric.iconClassName}
                      />
                      <span>{metric.label}</span>
                    </span>
                  </div>
                ))}
              </section>

              {/* Pulso do Treino — Open on Canvas */}
              <section aria-label="Pulso do Treino" className="space-y-4 pt-1">
                <div>
                  <h2 className="text-[17px] font-bold tracking-tight text-[var(--text-primary)]">
                    Pulso do Treino
                  </h2>
                  <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                    Sessão de hoje vs sua anterior na mesma escala
                  </p>
                </div>

                {summary.modality === "strength" && (
                  <div className="flex justify-start">
                    <div
                      role="tablist"
                      aria-label="Métrica do pulso"
                      className="inline-flex gap-1 rounded-full bg-[var(--surface-2)] p-1"
                    >
                      {(["volume", "sets"] as const).map((k) => {
                        const active = pulseMetric === k;
                        return (
                          <button
                            key={k}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            onClick={() => {
                              triggerHaptic("light");
                              setPulseMetric(k);
                            }}
                            className={`min-h-[34px] cursor-pointer rounded-full px-3.5 text-[12px] font-semibold transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.96] [-webkit-tap-highlight-color:transparent] ${
                              active
                                ? "bg-[var(--accent-solid-bg)] text-[var(--accent-solid-fg)]"
                                : "text-[var(--text-secondary)]"
                            }`}
                          >
                            {k === "volume" ? "Volume" : "Séries"}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex items-baseline gap-1.5">
                  <AnimatedNumber
                    value={currentBarValue}
                    className="text-[34px] font-bold leading-none tracking-tight text-[var(--text-primary)]"
                  />
                  <span className="font-lcd text-[15px] font-semibold text-[var(--text-secondary)]">
                    {pulseUnit.trim()}
                  </span>
                </div>

                <div className="space-y-3">
                  <div>
                    <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
                      <span>Anterior</span>
                      <span className="font-lcd">
                        {prevBarValue > 0
                          ? `${prevBarValue}${pulseUnit}`
                          : "Sem registro"}
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
                      <div
                        className="h-full rounded-full bg-[var(--text-muted)] transition-[width] duration-300 ease-out"
                        style={{ width: `${prevPct}%` }}
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[12px] font-semibold text-[var(--text-primary)]">
                      <span>Hoje</span>
                      <span className="font-lcd text-[var(--accent-mint-text)]">
                        {currentBarValue}
                        {pulseUnit}
                      </span>
                    </div>
                    <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
                      <motion.div
                        initial={
                          prefersReducedMotion ? false : { width: "0%", opacity: 0.7 }
                        }
                        animate={{
                          width: `${todayPct}%`,
                          opacity: 1,
                        }}
                        transition={
                          prefersReducedMotion
                            ? { duration: 0 }
                            : { duration: 0.45, ease: EASE_OUT }
                        }
                        className="h-full rounded-full"
                        style={{ backgroundImage: "var(--grad-progress)" }}
                      />
                    </div>
                  </div>
                </div>
              </section>

              {/* Destaques do treino — Open Hairline List */}
              {summary.exercises.length > 0 && (
                <section aria-label="Destaques do treino" className="space-y-2 pt-1">
                  <h2 className="text-[17px] font-bold tracking-tight text-[var(--text-primary)]">
                    Destaques do treino
                  </h2>
                  <div className="divide-y divide-[var(--border-hairline)]">
                    {summary.exercises.slice(0, 6).map((ex) => (
                      <div
                        key={ex.name}
                        className="flex items-center justify-between gap-3 py-3.5 text-[13px]"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="block truncate font-semibold text-[var(--text-primary)]">
                            {ex.name}
                          </span>
                          <span className="font-lcd mt-0.5 block text-[11px] text-[var(--text-secondary)]">
                            {ex.setsCount} {ex.setsCount === 1 ? "série" : "séries"} ·{" "}
                            {ex.totalReps} reps
                          </span>
                        </div>
                        <span className="font-lcd shrink-0 text-[13px] font-bold text-[var(--accent-mint-text)]">
                          {ex.bestWeightKg > 0
                            ? `${ex.bestWeightKg} kg`
                            : `${ex.totalReps} reps`}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Sticky Safe-Area Footer */}
              <div className="sticky bottom-0 z-20 -mx-5 mt-auto space-y-2.5 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]/92 px-5 pb-[max(24px,env(safe-area-inset-bottom))] pt-3.5 backdrop-blur-xl">
                <div className="grid grid-cols-2 gap-2.5">
                  <motion.button
                    type="button"
                    disabled={sharingToChat || isAlreadyShared}
                    whileTap={
                      prefersReducedMotion || sharingToChat || isAlreadyShared
                        ? undefined
                        : { scale: 0.96 }
                    }
                    onClick={() => void handlePostToFeed()}
                    className="flex min-h-[46px] cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-2)] px-3 text-[13px] font-semibold text-[var(--text-primary)] transition-[transform,opacity,background-color] duration-150 ease-out disabled:cursor-default disabled:opacity-60 [-webkit-tap-highlight-color:transparent]"
                  >
                    <AppIcon
                      name={isAlreadyShared ? "checkCircle" : "chat"}
                      size={15}
                      className={
                        isAlreadyShared ? "text-[var(--accent-mint-text)]" : ""
                      }
                    />
                    <span>
                      {isAlreadyShared
                        ? "Já no Feed"
                        : sharingToChat
                          ? "Enviando..."
                          : "Postar no Feed"}
                    </span>
                  </motion.button>

                  <motion.button
                    type="button"
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                    onClick={() => {
                      triggerHaptic("light");
                      setStoryGalleryOpen(true);
                    }}
                    className="flex min-h-[46px] cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 text-[13px] font-semibold text-[var(--accent-mint-text)] transition-[transform,opacity,background-color] duration-150 ease-out [-webkit-tap-highlight-color:transparent]"
                  >
                    <AppIcon name="share" size={15} />
                    <span>Story .PNG</span>
                  </motion.button>
                </div>

                <motion.button
                  type="button"
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                  onClick={handleCloseFlow}
                  className="opal-bottom-lit-pill flex min-h-[50px] w-full cursor-pointer items-center justify-center rounded-full px-5 text-[15px] font-semibold transition-[transform,opacity] duration-150 ease-out [-webkit-tap-highlight-color:transparent]"
                >
                  Continuar
                </motion.button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <ShareCardGallerySheet
        open={storyGalleryOpen}
        onClose={() => setStoryGalleryOpen(false)}
        payload={sharePayload}
      />
    </>
  );
}
