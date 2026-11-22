"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useCallback, useEffect, useState, type MouseEvent } from "react";
import {
  ApolloMascot,
  type ApolloMoodGlow,
  type ApolloState,
} from "@/components/apollo/ApolloMascot";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, IconSwap, type AppIconName } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { UserAvatar } from "@/components/ui/UserAvatar";
import {
  showApolloError,
  showApolloSuccess,
  showApolloThinking,
} from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import type { StreakWeekDay } from "@/lib/types/app";

export interface StreakTodaySummary {
  loggedSlotsCount: number;
  totalSlots: number;
  workoutDone: boolean;
  workoutLabel: string | null;
  waterMl: number;
  waterGoalMl: number;
}

export interface StreakDuelWidgetProps {
  myName: string;
  myAvatarUrl?: string | null;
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

interface MoodPresentation {
  moodGlow: ApolloMoodGlow;
  chipLabel: string;
  chipIcon: AppIconName;
  chipClass: string;
}

function getMoodPresentation(apolloState: ApolloState): MoodPresentation {
  if (apolloState === "frozen") {
    return {
      moodGlow: "ice",
      chipLabel: "No gelo",
      chipIcon: "snowflake",
      chipClass:
        "bg-[var(--accent-violet-soft)] text-[var(--accent-violet)] border border-[var(--accent-violet)]/30",
    };
  }

  if (apolloState === "cry" || apolloState === "sad") {
    return {
      moodGlow: "danger",
      chipLabel: "Em risco",
      chipIcon: "timer",
      chipClass:
        "bg-[var(--status-danger-soft)] text-[var(--status-danger)] border border-[var(--status-danger-border)]",
    };
  }

  if (
    apolloState === "fire" ||
    apolloState === "laugh_wave" ||
    apolloState === "strong" ||
    apolloState === "flex"
  ) {
    return {
      moodGlow: "amber",
      chipLabel: "Em chamas",
      chipIcon: "flame",
      chipClass:
        "bg-[var(--accent-peach-soft)] text-[var(--accent-peach)] border border-[var(--accent-peach)]/30",
    };
  }

  return {
    moodGlow: "mint",
    chipLabel: "Duelo 1v1",
    chipIcon: "bolt",
    chipClass:
      "bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)] border border-[var(--accent-mint-border)]",
  };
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

export function StreakDuelWidget({
  myName,
  myAvatarUrl,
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

  const mood = getMoodPresentation(apolloState);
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
  const waterMl = todaySummary?.waterMl ?? 0;
  const workoutDone = todaySummary?.workoutDone ?? false;

  const openModal = useCallback(() => {
    triggerHaptic("light");
    setModalStage("splash");
    setModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    triggerHaptic("light");
    setModalOpen(false);
  }, []);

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

  const dailyMissionProgressPct = (() => {
    const dietRatio =
      totalSlots > 0 ? Math.min(1, loggedSlotsCount / Math.max(1, totalSlots * 0.8)) : 0;
    const workoutRatio = workoutDone ? 1 : 0;
    const combined = Math.round(((dietRatio * 0.65 + workoutRatio * 0.35) || milestoneFraction) * 100);
    return Math.min(100, Math.max(me.completedToday ? 100 : 8, combined));
  })();

  return (
    <>
      <section className="space-y-3" aria-label="Duelo de streak do casal">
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
            {/* Left Column (~60%): Status tag, big streak number, progress bar, 7-day strip */}
            <div className="flex min-w-0 flex-[1.45] flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.04em] uppercase ${mood.chipClass}`}
                >
                  <AppIcon name={mood.chipIcon} filled size={11} />
                  <span>{mood.chipLabel}</span>
                </span>
                <span className="font-lcd text-[11px] font-semibold text-[var(--text-secondary)]">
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
                  moodGlow={mood.moodGlow}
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
                  ring={me.completedToday ? "mint" : "none"}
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
                    ring={partner.completedToday ? "violet" : "none"}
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
                    Gere ou insira o código do casal para registrar refeições e treinos juntos.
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
                  className="relative z-10 mx-auto flex min-h-full w-full max-w-md flex-1 flex-col justify-between px-6 pb-[max(24px,env(safe-area-inset-bottom))] pt-[max(16px,env(safe-area-inset-top))]"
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
                        moodGlow={mood.moodGlow}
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
                  className="relative z-10 mx-auto flex min-h-full w-full max-w-md flex-1 flex-col gap-5 px-5 pb-[max(28px,env(safe-area-inset-bottom))] pt-[max(16px,env(safe-area-inset-top))]"
                >
                  {/* Top Row */}
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <UserAvatar
                        src={myAvatarUrl}
                        name={myName}
                        size={38}
                        ring={me.completedToday ? "mint" : "none"}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-bold text-[var(--text-primary)]">
                          Olá, {myName}
                        </p>
                        <p className="text-[11px] font-medium text-[var(--text-secondary)]">
                          Central do duelo 1v1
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

                  {/* Overlapping Giant Headline + Centered Apollo */}
                  <div className="relative flex flex-col items-center justify-center py-2">
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 -translate-y-1/2 text-center text-[64px] font-black leading-none tracking-[-0.04em] text-[var(--text-primary)] opacity-20 select-none"
                    >
                      DIA {coupleStreak}
                    </span>
                    <div className="relative z-10">
                      <ApolloMascot
                        state={apolloState}
                        size={160}
                        moodGlow={mood.moodGlow}
                        priority
                      />
                    </div>
                    <span
                      className={`mt-1 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.04em] ${mood.chipClass}`}
                    >
                      <AppIcon name={mood.chipIcon} filled size={12} />
                      <span>
                        {mood.chipLabel} · {coupleStreak}d juntos
                      </span>
                    </span>
                  </div>

                  {/* Overview 2x2 Bento Tiles Grid */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="opal-ambient-card flex flex-col justify-between gap-2 p-4">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                          Seu Streak
                        </span>
                        <AppIcon
                          name="flame"
                          filled
                          size={15}
                          className="text-[var(--accent-mint-text)]"
                        />
                      </div>
                      <div>
                        <p className="font-lcd text-[26px] font-bold leading-none text-[var(--text-primary)]">
                          {me.currentStreak}d
                        </p>
                        <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                          Recorde {me.longestStreak}d
                        </p>
                      </div>
                    </div>

                    <div className="opal-ambient-card flex flex-col justify-between gap-2 p-4">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                          Streak do Par
                        </span>
                        <AppIcon
                          name="heart"
                          filled
                          size={15}
                          className="text-[var(--accent-violet)]"
                        />
                      </div>
                      <div>
                        <p className="font-lcd text-[26px] font-bold leading-none text-[var(--text-primary)]">
                          {partner ? `${partner.currentStreak}d` : "Pendente"}
                        </p>
                        <p className="mt-1 truncate text-[11px] text-[var(--text-secondary)]">
                          {partner
                            ? `${partner.displayName} · Rec. ${partner.longestStreak}d`
                            : "Conecte no Perfil"}
                        </p>
                      </div>
                    </div>

                    <div className="opal-ambient-card flex flex-col justify-between gap-2 p-4">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                          Escudos Freeze
                        </span>
                        <AppIcon
                          name="snowflake"
                          filled
                          size={15}
                          className="text-[var(--accent-violet)]"
                        />
                      </div>
                      <div>
                        <p className="font-lcd text-[26px] font-bold leading-none text-[var(--text-primary)]">
                          {me.freezeTokens} ativos
                        </p>
                        <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                          Proteção automática
                        </p>
                      </div>
                    </div>

                    <div className="opal-ambient-card flex flex-col justify-between gap-2 p-4">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                          Meta Hoje
                        </span>
                        <AppIcon
                          name="utensils"
                          size={15}
                          className="text-[var(--accent-mint-text)]"
                        />
                      </div>
                      <div>
                        <p className="font-lcd text-[16px] font-bold leading-snug text-[var(--text-primary)]">
                          {loggedSlotsCount}/{totalSlots} refeições
                        </p>
                        <p className="font-lcd mt-1 text-[12px] text-[var(--text-secondary)]">
                          {waterMl}ml água
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Missão Diária Card */}
                  <div className="opal-ambient-card space-y-3 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-[15px] font-bold text-[var(--text-primary)]">
                          Missão Diária
                        </h3>
                        <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                          Feche 80% das refeições e o treino do dia
                        </p>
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
                      <div
                        className="h-full rounded-full transition-[width] duration-300 ease-[var(--ease-out)]"
                        style={{
                          width: `${dailyMissionProgressPct}%`,
                          backgroundImage: "var(--grad-progress)",
                        }}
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
                          setModalOpen(false);
                        }}
                        className="opal-bottom-lit-pill pressable-touch flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full px-5 text-[14px] font-semibold"
                      >
                        <AppIcon name="heart" size={16} />
                        <span>Conectar par</span>
                      </Link>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
