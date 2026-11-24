"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import {
  ApolloMascot,
  type ApolloMoodGlow,
  type ApolloState,
} from "@/components/apollo/ApolloMascot";
import ThermalDial from "@/components/pinui/ThermalDial";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, IconSwap } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { UserAvatar } from "@/components/ui/UserAvatar";
import {
  showApolloError,
  showApolloSuccess,
  showApolloThinking,
} from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import type { UserAvatarRingProp } from "@/lib/theme/appearance";
import type { StreakWeekDay } from "@/lib/types/app";

export interface StreakTodaySummary {
  dayOfWeek?: number;
  loggedSlotsCount: number;
  totalSlots: number;
  requiredSlots?: number;
  hasScheduledWorkoutToday?: boolean;
  workoutDone: boolean;
  workoutLabel: string | null;
  workoutsCountToday?: number;
  partnerWorkoutsToday?: number;
  waterMl: number;
  waterGoalMl: number;
}

export interface StreakDuelWidgetProps {
  myName: string;
  myAvatarUrl?: string | null;
  myRingColor?: UserAvatarRingProp;
  partnerRingColor?: UserAvatarRingProp;
  apolloState: ApolloState;
  me: {
    currentStreak: number;
    longestStreak: number;
    freezeTokens: number;
    completedToday: boolean;
  };
  partner: {
    id: string;
    displayName: string;
    avatarUrl?: string | null;
    currentStreak: number;
    longestStreak: number;
    freezeTokens: number;
    completedToday: boolean;
  } | null;
  coupleStreak: number;
  weekDays: StreakWeekDay[];
  todaySummary?: StreakTodaySummary;
}

type ModalStage = "splash" | "hub";

const DEFAULT_WEEK_LABELS = ["S", "T", "Q", "Q", "S", "S", "D"] as const;
const SPLASH_AUTO_ADVANCE_MS = 2400;
const APOLLO_CHEER_DURATION_MS = 1600;

const HERO_HALO_BACKGROUNDS: Record<Exclude<ApolloMoodGlow, "none">, string> = {
  mint: "radial-gradient(circle, color-mix(in srgb, var(--accent-mint) 32%, transparent) 0%, color-mix(in srgb, var(--accent-violet) 12%, transparent) 48%, transparent 72%)",
  amber:
    "radial-gradient(circle, color-mix(in srgb, var(--accent-peach) 34%, transparent) 0%, color-mix(in srgb, var(--accent-mint) 12%, transparent) 48%, transparent 72%)",
  ice: "radial-gradient(circle, color-mix(in srgb, var(--accent-violet) 32%, transparent) 0%, color-mix(in srgb, var(--accent-mint) 10%, transparent) 48%, transparent 72%)",
  danger:
    "radial-gradient(circle, color-mix(in srgb, var(--status-danger) 28%, transparent) 0%, color-mix(in srgb, var(--accent-peach) 10%, transparent) 48%, transparent 72%)",
};

function getMoodGlow(apolloState: ApolloState): Exclude<ApolloMoodGlow, "none"> {
  if (apolloState === "frozen") return "ice";
  if (apolloState === "cry" || apolloState === "sad") return "danger";
  if (
    apolloState === "fire" ||
    apolloState === "laugh_wave" ||
    apolloState === "strong" ||
    apolloState === "flex"
  ) {
    return "amber";
  }
  return "mint";
}

function resolveModalApolloState(
  apolloState: ApolloState,
  coupleStreak: number,
  completedToday: boolean
): ApolloState {
  if (
    apolloState === "frozen" ||
    apolloState === "cry" ||
    apolloState === "sad"
  ) {
    return apolloState;
  }
  return coupleStreak > 0 || completedToday ? "fire" : "laugh_wave";
}

function getStreakThermalStage(days: number): string {
  if (days <= 0) return "Apagado";
  if (days <= 2) return "Faísca";
  if (days <= 6) return "Aquecendo";
  if (days <= 13) return "Em\u00A0Chamas";
  if (days <= 29) return "Imparável";
  return "Lenda";
}

export function StreakDuelWidget({
  myName,
  myAvatarUrl,
  myRingColor = "mint",
  partnerRingColor = "violet",
  apolloState,
  me,
  partner,
  coupleStreak,
  weekDays,
  todaySummary,
}: StreakDuelWidgetProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [nudgeBusy, setNudgeBusy] = useState(false);
  const [nudgeSent, setNudgeSent] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalStage, setModalStage] = useState<ModalStage>("splash");
  const [apolloCheer, setApolloCheer] = useState(false);
  const [dialPreview, setDialPreview] = useState<{
    value: number;
    label: string;
  } | null>(null);
  const [dialResetKey, setDialResetKey] = useState(0);
  const cheerTimerRef = useRef<number | null>(null);

  const actualDialValue = Math.max(0, Math.min(30, coupleStreak));
  const isStreakFrozen = apolloState === "frozen";

  const moodGlow = getMoodGlow(apolloState);
  const modalApolloState = resolveModalApolloState(
    apolloState,
    coupleStreak,
    me.completedToday
  );

  const milestoneDays = coupleStreak % 7 || (coupleStreak > 0 ? 7 : 0);
  const milestoneFraction = milestoneDays / 7;
  const milestonePct = Math.round(milestoneFraction * 100);

  const displayWeek: StreakWeekDay[] =
    weekDays.length === 7
      ? weekDays
      : DEFAULT_WEEK_LABELS.map((label, idx) => ({
          date: `day-${idx}`,
          label,
          isToday: false,
          meCompleted: false,
          partnerCompleted: false,
        }));

  const loggedSlotsCount = todaySummary?.loggedSlotsCount ?? 0;
  const totalSlots = todaySummary?.totalSlots ?? 0;
  const requiredSlots = todaySummary?.requiredSlots ?? 0;
  const hasScheduledWorkoutToday =
    todaySummary?.hasScheduledWorkoutToday ?? false;
  const isFridayGrace = todaySummary?.dayOfWeek === 5;
  const workoutRequiredToday = hasScheduledWorkoutToday && !isFridayGrace;
  const waterMl = todaySummary?.waterMl ?? 0;
  const workoutDone = todaySummary?.workoutDone ?? false;
  const workoutsCountToday = todaySummary?.workoutsCountToday ?? 0;
  const partnerWorkoutsToday = todaySummary?.partnerWorkoutsToday ?? 0;

  const clearCheerTimer = useCallback(() => {
    if (cheerTimerRef.current !== null) {
      window.clearTimeout(cheerTimerRef.current);
      cheerTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearCheerTimer();
  }, [clearCheerTimer]);

  const openModal = useCallback(() => {
    triggerHaptic("light");
    clearCheerTimer();
    setApolloCheer(false);
    setDialPreview(null);
    setDialResetKey(0);
    setModalStage("splash");
    setModalOpen(true);
  }, [clearCheerTimer]);

  const closeModal = useCallback(() => {
    triggerHaptic("light");
    clearCheerTimer();
    setApolloCheer(false);
    setModalOpen(false);
  }, [clearCheerTimer]);

  const handleApolloTap = useCallback(() => {
    triggerHaptic("light");
    clearCheerTimer();
    setApolloCheer(true);
    cheerTimerRef.current = window.setTimeout(() => {
      setApolloCheer(false);
      cheerTimerRef.current = null;
    }, APOLLO_CHEER_DURATION_MS);
  }, [clearCheerTimer]);

  useEffect(() => {
    if (!modalOpen) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeModal();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [modalOpen, closeModal]);

  useEffect(() => {
    if (!modalOpen || modalStage !== "splash") return;
    const delay = prefersReducedMotion ? 900 : SPLASH_AUTO_ADVANCE_MS;
    const timer = window.setTimeout(() => {
      setModalStage("hub");
    }, delay);
    return () => window.clearTimeout(timer);
  }, [modalOpen, modalStage, prefersReducedMotion]);

  const handleNudge = async (event?: MouseEvent<HTMLButtonElement>) => {
    event?.stopPropagation();
    if (!partner || nudgeBusy) return;
    setNudgeSent(true);
    setNudgeBusy(true);
    triggerHaptic("confirm");
    showApolloThinking("Chamando...");

    try {
      const res = await fetch("/api/social/nudges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `${myName} e o Apollo estão chamando: bora fechar o streak hoje!`,
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setNudgeSent(false);
        triggerHaptic("error");
        if (res.status === 429) {
          showApolloError(
            "Limite de cutucadas por hora atingido. Aguarde um pouco."
          );
        } else {
          showApolloError(body.error || "Não foi possível cutucar agora.");
        }
        return;
      }

      showApolloSuccess(
        `Cutucada enviada para ${partner.displayName}!`,
        "laugh_wave"
      );
    } catch {
      setNudgeSent(false);
      triggerHaptic("error");
      showApolloError("Erro de conexão ao enviar cutucada.");
    } finally {
      setNudgeBusy(false);
    }
  };

  const mealTarget = Math.max(1, requiredSlots || Math.ceil(totalSlots * 0.8));
  const mealRatio =
    totalSlots > 0 ? Math.min(1, loggedSlotsCount / mealTarget) : 0;

  const dailyMissionProgressPct = Math.min(
    100,
    Math.max(
      0,
      workoutRequiredToday
        ? Math.round((mealRatio * 0.7 + (workoutDone ? 1 : 0) * 0.3) * 100)
        : Math.round(mealRatio * 100)
    )
  );

  const meRecordPct =
    me.longestStreak > 0
      ? Math.min(100, Math.round((me.currentStreak / me.longestStreak) * 100))
      : me.currentStreak > 0
        ? 100
        : 0;

  const mealTilePct =
    totalSlots > 0
      ? Math.min(100, Math.round((loggedSlotsCount / totalSlots) * 100))
      : 0;

  const activeHubApolloState: ApolloState = apolloCheer
    ? apolloState === "laugh_wave"
      ? "fire"
      : "laugh_wave"
    : apolloState;

  const bentoMotion = (index: number) =>
    prefersReducedMotion
      ? {}
      : {
          initial: { opacity: 0, y: 12, scale: 0.96 },
          animate: { opacity: 1, y: 0, scale: 1 },
          transition: {
            type: "spring" as const,
            stiffness: 320,
            damping: 26,
            delay: index * 0.045,
          },
        };

  return (
    <>
      <section className="space-y-3" aria-label="Sequência em dupla">
        <div
          role="button"
          tabIndex={0}
          aria-label={`Abrir detalhes do streak do casal (${coupleStreak} dias)`}
          onClick={openModal}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openModal();
            }
          }}
          className="opal-ambient-card pressable-touch relative cursor-pointer overflow-hidden p-4 transition-colors hover:border-[var(--border-hairline-strong)] focus-visible:outline-none"
        >
          {/* Compact 2-Column Horizontal Layout */}
          <div className="flex items-stretch justify-between gap-3">
            {/* Left Column (~60%): Eyebrow, big streak number, progress bar, 7-day strip */}
            <div className="flex min-w-0 flex-[1.45] flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold tracking-[0.01em] text-[var(--text-secondary)]">
                  Sequência em dupla
                </span>
                <span className="font-lcd text-[11px] font-semibold tabular-nums text-[var(--text-secondary)]">
                  {milestoneDays}/7
                </span>
              </div>

              <div className="flex items-baseline gap-1.5">
                <AnimatedNumber
                  value={coupleStreak}
                  className="text-[36px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]"
                />
                <span className="truncate text-[13px] font-semibold text-[var(--text-secondary)]">
                  dias de streak
                </span>
              </div>

              {/* Glowing progress bar */}
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-3)]"
                role="progressbar"
                aria-valuenow={milestoneDays}
                aria-valuemin={0}
                aria-valuemax={7}
                aria-label="Progresso semanal do streak"
              >
                <motion.div
                  className="h-full rounded-full"
                  style={{ backgroundImage: "var(--grad-progress)" }}
                  initial={prefersReducedMotion ? false : { width: "0%" }}
                  animate={{ width: `${milestonePct}%` }}
                  transition={
                    prefersReducedMotion
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 220, damping: 28 }
                  }
                />
              </div>

              {/* Compact 7-day S T Q Q S S D circle checkmarks strip */}
              <div
                className="grid grid-cols-7 gap-1 pt-0.5"
                aria-label="Consistência da semana"
              >
                {displayWeek.map((day) => {
                  const coupleDone = partner
                    ? day.meCompleted && day.partnerCompleted
                    : day.meCompleted;
                  const partialDone =
                    partner &&
                    !coupleDone &&
                    (day.meCompleted || day.partnerCompleted);

                  return (
                    <div
                      key={day.date}
                      className={`flex flex-col items-center gap-1 rounded-lg py-1 ${
                        day.isToday ? "bg-[var(--surface-3)]" : ""
                      }`}
                    >
                      <span
                        className={`text-[10px] font-semibold ${
                          day.isToday
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        {day.label}
                      </span>
                      <span
                        className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
                          coupleDone
                            ? "bg-[var(--accent-mint)] text-[var(--accent-solid-fg)]"
                            : partialDone
                              ? "border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                              : "border border-[var(--border-hairline-strong)] bg-transparent"
                        }`}
                      >
                        {(coupleDone || partialDone) && (
                          <AppIcon name="check" size={11} />
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Column (~40%): Peeking Apollo + footer hint */}
            <div className="flex w-[36%] max-w-[126px] shrink-0 flex-col items-center justify-between gap-1">
              <div className="flex flex-1 items-center justify-center">
                <ApolloMascot
                  state={apolloState}
                  size={108}
                  moodGlow={moodGlow}
                  priority
                />
              </div>
              <span className="text-center text-[10px] font-semibold tracking-[0.01em] text-[var(--text-muted)]">
                Toque para abrir →
              </span>
            </div>
          </div>

          {/* Ultra-compact 1v1 hairline bottom strip */}
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <UserAvatar
                  src={myAvatarUrl}
                  name={myName}
                  size={24}
                  ring={me.completedToday ? myRingColor : "none"}
                />
                <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                  {myName.split(" ")[0]}
                </span>
                <span className="font-lcd text-[12px] font-bold text-[var(--accent-mint-text)]">
                  {me.currentStreak}d
                </span>
              </div>

              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                vs
              </span>

              {partner ? (
                <div className="flex min-w-0 items-center gap-1.5">
                  <UserAvatar
                    src={partner.avatarUrl}
                    name={partner.displayName}
                    size={24}
                    ring={partner.completedToday ? partnerRingColor : "none"}
                  />
                  <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                    {partner.displayName.split(" ")[0]}
                  </span>
                  <span className="font-lcd text-[12px] font-bold text-[var(--accent-violet)]">
                    {partner.currentStreak}d
                  </span>
                </div>
              ) : (
                <span className="truncate text-[12px] font-medium text-[var(--text-secondary)]">
                  Par pendente
                </span>
              )}
            </div>

            {partner ? (
              <motion.button
                type="button"
                disabled={nudgeBusy || nudgeSent}
                onClick={(e) => void handleNudge(e)}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                className="pressable-touch inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-3)] px-3.5 text-[12px] font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-mint-border)] disabled:cursor-default disabled:opacity-75"
              >
                <IconSwap
                  name={nudgeSent ? "check" : "bell"}
                  filled={nudgeSent}
                  size={13}
                  className={
                    nudgeSent
                      ? "text-[var(--status-success)]"
                      : "text-[var(--accent-mint-text)]"
                  }
                />
                <span>{nudgeSent ? "Cutucado" : "Cutucar"}</span>
              </motion.button>
            ) : (
              <Link
                href="/perfil"
                onClick={(e) => {
                  e.stopPropagation();
                  triggerHaptic("light");
                }}
                className="pressable-touch inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 text-[12px] font-semibold text-[var(--accent-mint-text)]"
              >
                <span>Conectar</span>
                <AppIcon name="chevronRight" size={13} />
              </Link>
            )}
          </div>

          {(workoutsCountToday > 0 || (partner && partnerWorkoutsToday > 0)) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-hairline)] pt-2 text-[11px] font-medium text-[var(--text-secondary)]">
              <AppIcon
                name="dumbbell"
                size={12}
                className="text-[var(--accent-mint-text)]"
              />
              {workoutsCountToday > 0 && (
                <span className="font-lcd font-semibold text-[var(--text-primary)]">
                  {workoutsCountToday}{" "}
                  {workoutsCountToday === 1 ? "treino hoje" : "treinos hoje"}
                </span>
              )}
              {partner && partnerWorkoutsToday > 0 && (
                <span>
                  {workoutsCountToday > 0 ? "· " : ""}
                  {partner.displayName.split(" ")[0]}: {partnerWorkoutsToday}{" "}
                  {partnerWorkoutsToday === 1 ? "treino" : "treinos"}
                </span>
              )}
            </div>
          )}
        </div>

        {!partner && (
          <GroupedSection>
            <Link
              href="/perfil"
              onClick={() => triggerHaptic("light")}
              className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-[var(--surface-3)]"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                  <AppIcon name="heart" size={18} />
                </span>
                <div>
                  <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                    Conta ainda não pareada
                  </p>
                  <p className="text-[12px] text-[var(--text-secondary)]">
                    Gere ou insira o código do casal para registrar refeições e
                    treinos juntos.
                  </p>
                </div>
              </div>
              <AppIcon
                name="chevronRight"
                size={18}
                className="shrink-0 text-[var(--text-secondary)]"
              />
            </Link>
          </GroupedSection>
        )}
      </section>

      {/* 2-Stage Fullscreen Streak Modal */}
      <AnimatePresence>
        {modalOpen && (
          <motion.div
            key="streak-fullscreen-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Central de streak do casal"
            initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="fixed inset-0 z-[55] flex flex-col overflow-y-auto bg-[var(--bg-canvas)] text-[var(--text-primary)]"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none fixed inset-0"
              style={{ backgroundImage: "var(--halo-ambient)" }}
            />

            <AnimatePresence mode="wait">
              {modalStage === "splash" ? (
                <motion.div
                  key="streak-stage-splash"
                  initial={
                    prefersReducedMotion
                      ? { opacity: 1 }
                      : { opacity: 0, scale: 0.96, filter: "blur(6px)" }
                  }
                  animate={{
                    opacity: 1,
                    scale: 1,
                    filter: "blur(0px)",
                  }}
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, scale: 1.03, filter: "blur(8px)" }
                  }
                  transition={{ duration: 0.34, ease: [0.22, 1, 0.36, 1] }}
                  className="relative z-10 mx-auto flex min-h-full w-full max-w-md flex-1 flex-col justify-between px-6 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(44px,calc(env(safe-area-inset-top)+20px))]"
                >
                  <div className="flex justify-end">
                    <button
                      type="button"
                      aria-label="Fechar"
                      onClick={closeModal}
                      className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
                    >
                      <AppIcon name="close" size={18} />
                    </button>
                  </div>

                  <div className="flex flex-1 flex-col items-center justify-center text-center">
                    <AnimatedNumber
                      value={coupleStreak}
                      className="text-[76px] font-black leading-none tracking-[-0.04em] text-[var(--text-primary)]"
                    />
                    <p className="mt-2 text-[17px] font-semibold tracking-[-0.01em] text-[var(--text-secondary)]">
                      dias de sequência juntos
                    </p>

                    <div
                      className="mt-7 grid w-full max-w-[320px] grid-cols-7 gap-1.5 rounded-3xl border border-[var(--border-hairline)] bg-[var(--surface-2)]/85 px-3 py-3"
                      aria-label="Consistência semanal do casal"
                    >
                      {displayWeek.map((day) => {
                        const completed = partner
                          ? day.meCompleted && day.partnerCompleted
                          : day.meCompleted;
                        const partial =
                          partner &&
                          !completed &&
                          (day.meCompleted || day.partnerCompleted);

                        return (
                          <div
                            key={day.date}
                            className="flex flex-col items-center gap-1.5"
                          >
                            <span
                              className={`text-[11px] font-semibold ${
                                day.isToday
                                  ? "text-[var(--text-primary)]"
                                  : "text-[var(--text-muted)]"
                              }`}
                            >
                              {day.label}
                            </span>
                            <span
                              className={`flex h-7 w-7 items-center justify-center rounded-full ${
                                completed
                                  ? "bg-[var(--accent-mint)] text-[var(--accent-solid-fg)] shadow-sm"
                                  : partial
                                    ? "border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                    : "border border-[var(--border-hairline-strong)] bg-[var(--surface-3)]"
                              }`}
                            >
                              {(completed || partial) && (
                                <AppIcon name="check" size={13} />
                              )}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    <motion.div
                      initial={
                        prefersReducedMotion
                          ? false
                          : { opacity: 0, y: 28, scale: 0.92 }
                      }
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : {
                              delay: 0.12,
                              type: "spring",
                              stiffness: 220,
                              damping: 22,
                            }
                      }
                      className="mt-6 flex items-center justify-center"
                    >
                      <ApolloMascot
                        state={modalApolloState}
                        size={210}
                        moodGlow={moodGlow}
                        priority
                      />
                    </motion.div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("light");
                      setModalStage("hub");
                    }}
                    className="opal-bottom-lit-pill pressable-touch flex min-h-[54px] w-full cursor-pointer items-center justify-center rounded-full px-6 text-[16px] font-semibold"
                  >
                    Continuar
                  </button>
                </motion.div>
              ) : (
                <motion.div
                  key="streak-stage-hub"
                  initial={
                    prefersReducedMotion
                      ? { opacity: 1 }
                      : { opacity: 0, scale: 0.97, filter: "blur(6px)" }
                  }
                  animate={{
                    opacity: 1,
                    scale: 1,
                    filter: "blur(0px)",
                  }}
                  exit={
                    prefersReducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, filter: "blur(6px)" }
                  }
                  transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
                  className="relative z-10 mx-auto flex min-h-full w-full max-w-md flex-1 flex-col gap-5 px-5 pb-[max(28px,env(safe-area-inset-bottom))] pt-[max(44px,calc(env(safe-area-inset-top)+20px))]"
                >
                  {/* Top Row */}
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <UserAvatar
                        src={myAvatarUrl}
                        name={myName}
                        size={38}
                        ring={myRingColor}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-bold text-[var(--text-primary)]">
                          Olá, {myName}
                        </p>
                        <p className="text-[11px] font-medium text-[var(--text-secondary)]">
                          Sequência em dupla
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        aria-label="Rever abertura do streak"
                        onClick={() => {
                          triggerHaptic("light");
                          setModalStage("splash");
                        }}
                        className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)]"
                      >
                        <AppIcon name="flame" size={18} />
                      </button>
                      <button
                        type="button"
                        aria-label="Fechar"
                        onClick={closeModal}
                        className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
                      >
                        <AppIcon name="close" size={18} />
                      </button>
                    </div>
                  </div>

                  {/* Premium Hero Centerpiece: Ambient Halo + Chrome DIA Headline + Levitating Apollo + 7-Day Pill Strip */}
                  <div className="relative flex flex-col items-center justify-center pb-1 pt-1">
                    <motion.div
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 h-64 w-64 -translate-y-1/2 rounded-full blur-2xl"
                      style={{ background: HERO_HALO_BACKGROUNDS[moodGlow] }}
                      animate={
                        prefersReducedMotion
                          ? undefined
                          : {
                              scale: apolloCheer
                                ? [1, 1.18, 1.06]
                                : [0.96, 1.08, 0.96],
                              opacity: apolloCheer
                                ? [0.75, 1, 0.85]
                                : [0.55, 0.82, 0.55],
                            }
                      }
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : apolloCheer
                            ? { duration: 0.6, ease: "easeOut" }
                            : {
                                duration: 3.8,
                                repeat: Infinity,
                                ease: "easeInOut",
                              }
                      }
                    />

                    <motion.span
                      aria-hidden="true"
                      initial={
                        prefersReducedMotion ? false : { opacity: 0, y: 8 }
                      }
                      animate={{ opacity: 1, y: 0 }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : { duration: 0.35, ease: [0.22, 1, 0.36, 1] }
                      }
                      className="relative z-0 -mb-9 select-none bg-gradient-to-b from-[var(--text-primary)] via-[var(--text-primary)]/90 to-[var(--text-primary)]/20 bg-clip-text text-center text-[76px] font-black leading-none tracking-[-0.05em] text-transparent sm:text-[86px]"
                    >
                      DIA {coupleStreak}
                    </motion.span>

                    <motion.div
                      className="relative z-10"
                      animate={
                        prefersReducedMotion ? undefined : { y: [0, -7, 0] }
                      }
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : {
                              duration: 3.2,
                              repeat: Infinity,
                              ease: "easeInOut",
                            }
                      }
                    >
                      <motion.button
                        type="button"
                        onClick={handleApolloTap}
                        aria-label="Interagir com Apollo"
                        whileTap={
                          prefersReducedMotion ? undefined : { scale: 0.92 }
                        }
                        animate={
                          prefersReducedMotion
                            ? undefined
                            : { scale: apolloCheer ? [1, 1.12, 1.04] : 1 }
                        }
                        transition={
                          prefersReducedMotion
                            ? { duration: 0 }
                            : { type: "spring", stiffness: 360, damping: 18 }
                        }
                        className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full focus-visible:outline-none"
                      >
                        <ApolloMascot
                          state={activeHubApolloState}
                          size={172}
                          moodGlow={moodGlow}
                          priority
                        />
                      </motion.button>
                    </motion.div>

                    <motion.div
                      initial={
                        prefersReducedMotion ? false : { opacity: 0, y: 8 }
                      }
                      animate={{ opacity: 1, y: 0 }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : {
                              delay: 0.08,
                              duration: 0.28,
                              ease: [0.22, 1, 0.36, 1],
                            }
                      }
                      className="relative z-10 mt-1 grid w-full max-w-[312px] grid-cols-7 gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)]/85 px-3.5 py-2 backdrop-blur-md"
                      aria-label="Consistência semanal da dupla"
                    >
                      {displayWeek.map((day) => {
                        const coupleDone = partner
                          ? day.meCompleted && day.partnerCompleted
                          : day.meCompleted;
                        const partialDone =
                          partner &&
                          !coupleDone &&
                          (day.meCompleted || day.partnerCompleted);

                        return (
                          <div
                            key={day.date}
                            className="flex flex-col items-center gap-1"
                          >
                            <span
                              className={`text-[10px] font-semibold leading-none ${
                                day.isToday
                                  ? "text-[var(--text-primary)]"
                                  : "text-[var(--text-muted)]"
                              }`}
                            >
                              {day.label}
                            </span>
                            <span
                              className={`flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
                                coupleDone
                                  ? "bg-[var(--accent-mint)] text-[var(--accent-solid-fg)]"
                                  : partialDone
                                    ? "border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                    : day.isToday
                                      ? "border border-[var(--border-hairline-strong)] bg-[var(--surface-3)]"
                                      : "border border-[var(--border-hairline)] bg-transparent"
                              }`}
                            >
                              {(coupleDone || partialDone) && (
                                <AppIcon name="check" size={11} />
                              )}
                            </span>
                          </div>
                        );
                      })}
                    </motion.div>
                  </div>

                  {/* Termômetro da chama (PinUI ThermalDial) */}
                  <motion.div
                    {...bentoMotion(0)}
                    className="opal-ambient-card flex flex-col items-center gap-3 p-4"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-[13px] font-bold text-[var(--text-primary)]">
                        Termômetro da chama
                      </span>
                      {dialPreview && dialPreview.value !== actualDialValue ? (
                        <button
                          type="button"
                          onClick={() => {
                            triggerHaptic("light");
                            setDialPreview(null);
                            setDialResetKey((prev) => prev + 1);
                          }}
                          className="pressable-touch inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-3)] px-3 text-[11px] font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-mint-border)]"
                        >
                          Atual: {actualDialValue}d
                        </button>
                      ) : (
                        <span className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 text-[11px] font-semibold text-[var(--text-secondary)]">
                          {isStreakFrozen
                            ? "Protegido"
                            : getStreakThermalStage(actualDialValue)}
                        </span>
                      )}
                    </div>

                    <div className="flex w-full justify-center">
                      <ThermalDial
                        key={dialResetKey}
                        size={252}
                        min={0}
                        max={30}
                        defaultValue={actualDialValue}
                        showDegree={false}
                        unitLabel="d"
                        isFrozen={isStreakFrozen}
                        getStageLabel={getStreakThermalStage}
                        hintText="Arraste o disco para ver como a chama esquenta"
                        ariaLabel="Termômetro da sequência do casal"
                        onChange={(value, label) =>
                          setDialPreview({ value, label })
                        }
                      />
                    </div>

                    <p className="text-center text-[11px] text-[var(--text-secondary)]">
                      0d Apagado · 3d Aquecendo · 7d Em Chamas · 14d+ Lenda
                    </p>
                  </motion.div>

                  {/* Staggered Overview 2x2 Bento Tiles Grid */}
                  <div className="grid grid-cols-2 gap-3">
                    <motion.div
                      {...bentoMotion(1)}
                      className="opal-ambient-card flex flex-col justify-between gap-2.5 p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                          Seu Streak
                        </span>
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]">
                          <AppIcon name="flame" filled size={17} />
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        <p className="font-lcd text-[26px] font-bold leading-none text-[var(--text-primary)]">
                          <AnimatedNumber value={me.currentStreak} />d
                        </p>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                          <div
                            className="h-full rounded-full bg-[var(--accent-peach)] transition-[width] duration-300 ease-[var(--ease-out)]"
                            style={{ width: `${meRecordPct}%` }}
                          />
                        </div>
                        <p className="text-[11px] text-[var(--text-secondary)]">
                          Recorde {me.longestStreak}d
                        </p>
                      </div>
                    </motion.div>

                    <motion.div
                      {...bentoMotion(2)}
                      className="opal-ambient-card flex flex-col justify-between gap-2.5 p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                          Streak do Par
                        </span>
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-violet-soft)] text-[var(--accent-violet)]">
                          <AppIcon name="heart" filled size={17} />
                        </span>
                      </div>
                      <div>
                        <p className="font-lcd text-[26px] font-bold leading-none text-[var(--text-primary)]">
                          {partner ? (
                            <>
                              <AnimatedNumber value={partner.currentStreak} />d
                            </>
                          ) : (
                            "Pendente"
                          )}
                        </p>
                        <p className="mt-1.5 truncate text-[11px] text-[var(--text-secondary)]">
                          {partner
                            ? `${partner.displayName} · Rec. ${partner.longestStreak}d`
                            : "Conecte no Perfil"}
                        </p>
                      </div>
                    </motion.div>

                    <motion.div
                      {...bentoMotion(3)}
                      className="opal-ambient-card flex flex-col justify-between gap-2.5 p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                          Escudos Freeze
                        </span>
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-violet-soft)] text-[var(--accent-violet)]">
                          <AppIcon name="snowflake" filled size={17} />
                        </span>
                      </div>
                      <div>
                        <p className="font-lcd text-[26px] font-bold leading-none text-[var(--text-primary)]">
                          <AnimatedNumber value={me.freezeTokens} />{" "}
                          <span className="text-[14px] font-semibold text-[var(--text-secondary)]">
                            {me.freezeTokens === 1 ? "ativo" : "ativos"}
                          </span>
                        </p>
                        <p className="mt-1.5 text-[11px] text-[var(--text-secondary)]">
                          Proteção automática
                        </p>
                      </div>
                    </motion.div>

                    <motion.div
                      {...bentoMotion(4)}
                      className="opal-ambient-card flex flex-col justify-between gap-2.5 p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                          Meta Hoje
                        </span>
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                          <AppIcon
                            name={
                              hasScheduledWorkoutToday || workoutsCountToday > 0
                                ? "dumbbell"
                                : "utensils"
                            }
                            size={17}
                          />
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        <p className="font-lcd text-[20px] font-bold leading-none text-[var(--text-primary)]">
                          <AnimatedNumber value={loggedSlotsCount} />/
                          {totalSlots}{" "}
                          <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                            refeições
                          </span>
                        </p>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]">
                          <div
                            className="h-full rounded-full transition-[width] duration-300 ease-[var(--ease-out)]"
                            style={{
                              width: `${mealTilePct}%`,
                              backgroundImage: "var(--grad-progress)",
                            }}
                          />
                        </div>
                        <p className="font-lcd truncate text-[11px] text-[var(--text-secondary)]">
                          {workoutsCountToday > 0
                            ? `${waterMl}ml · ${workoutsCountToday} ${workoutsCountToday === 1 ? "treino" : "treinos"}`
                            : `${waterMl}ml água`}
                        </p>
                      </div>
                    </motion.div>
                  </div>

                  {/* Missão Diária Card */}
                  <motion.div
                    {...bentoMotion(5)}
                    className="opal-ambient-card space-y-3 p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-[15px] font-bold text-[var(--text-primary)]">
                          Missão Diária
                        </h3>
                        <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                          {hasScheduledWorkoutToday && isFridayGrace
                            ? "Sexta flexível · feche 80% das refeições (treino opcional p/ foguinho)"
                            : hasScheduledWorkoutToday
                              ? "Feche 80% das refeições e o treino do dia"
                              : "Dia de descanso · feche 80% das refeições"}
                        </p>
                        {(workoutsCountToday > 0 ||
                          (partner && partnerWorkoutsToday > 0)) && (
                          <p className="font-lcd mt-1 text-[11px] font-medium text-[var(--accent-mint-text)]">
                            {workoutsCountToday > 0
                              ? `${workoutsCountToday} ${workoutsCountToday === 1 ? "treino hoje" : "treinos hoje"}`
                              : "0 treinos hoje"}
                            {partner && partnerWorkoutsToday > 0
                              ? ` · ${partner.displayName.split(" ")[0]}: ${partnerWorkoutsToday}`
                              : ""}
                          </p>
                        )}
                      </div>
                      <span className="font-lcd rounded-full bg-[var(--surface-3)] px-2.5 py-1 text-[12px] font-semibold text-[var(--text-primary)]">
                        {dailyMissionProgressPct}%
                      </span>
                    </div>

                    <div
                      className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]"
                      role="progressbar"
                      aria-valuenow={dailyMissionProgressPct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Progresso da missão diária"
                    >
                      <motion.div
                        className="h-full rounded-full"
                        style={{
                          backgroundImage: "var(--grad-progress)",
                          boxShadow:
                            dailyMissionProgressPct > 0
                              ? "0 0 12px color-mix(in srgb, var(--accent-mint) 45%, transparent)"
                              : undefined,
                        }}
                        initial={prefersReducedMotion ? false : { width: "0%" }}
                        animate={{ width: `${dailyMissionProgressPct}%` }}
                        transition={
                          prefersReducedMotion
                            ? { duration: 0 }
                            : { type: "spring", stiffness: 200, damping: 26 }
                        }
                      />
                    </div>

                    {partner ? (
                      <motion.button
                        type="button"
                        disabled={nudgeBusy || nudgeSent}
                        onClick={() => void handleNudge()}
                        whileTap={
                          prefersReducedMotion ? undefined : { scale: 0.97 }
                        }
                        className="opal-bottom-lit-pill pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[14px] font-semibold disabled:opacity-75"
                      >
                        <IconSwap
                          name={nudgeSent ? "check" : "bell"}
                          filled={nudgeSent}
                          size={16}
                        />
                        <span>
                          {nudgeSent
                            ? `Cutucada enviada para ${partner.displayName}`
                            : `Cutucar ${partner.displayName}`}
                        </span>
                      </motion.button>
                    ) : (
                      <Link
                        href="/perfil"
                        onClick={() => {
                          triggerHaptic("light");
                          closeModal();
                        }}
                        className="opal-bottom-lit-pill pressable-touch flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full px-5 text-[14px] font-semibold"
                      >
                        <AppIcon name="heart" size={16} />
                        <span>Conectar par</span>
                      </Link>
                    )}
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
