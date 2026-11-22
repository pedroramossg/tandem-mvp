"use client";

import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useState } from "react";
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
}

const DEFAULT_WEEK_LABELS = ["S", "T", "Q", "Q", "S", "S", "D"] as const;

interface MoodPresentation {
  moodGlow: ApolloMoodGlow;
  chipLabel: string;
  chipIcon: AppIconName;
  pedestalClass: string;
  chipClass: string;
}

function getMoodPresentation(
  apolloState: ApolloState,
  freezeTokens: number,
  bothDone: boolean
): MoodPresentation {
  if (apolloState === "frozen") {
    return {
      moodGlow: "ice",
      chipLabel: `No gelo · ${freezeTokens} escudo(s)`,
      chipIcon: "snowflake",
      pedestalClass:
        "border-[var(--accent-violet)]/30 bg-[var(--accent-violet-soft)]/70 backdrop-blur-md",
      chipClass:
        "bg-[var(--surface-1)]/85 text-[var(--accent-violet)] border border-[var(--accent-violet)]/30",
    };
  }

  if (apolloState === "cry" || apolloState === "sad") {
    return {
      moodGlow: "danger",
      chipLabel: "Em risco",
      chipIcon: "timer",
      pedestalClass:
        "border-[var(--status-danger-border)] bg-[var(--status-danger-soft)]/70",
      chipClass:
        "bg-[var(--surface-1)]/85 text-[var(--status-danger)] border border-[var(--status-danger-border)]",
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
      chipLabel: bothDone ? "Dia fechado" : "Fogo ativo",
      chipIcon: "flame",
      pedestalClass:
        "border-[var(--accent-peach)]/30 bg-[var(--accent-peach-soft)]/80",
      chipClass:
        "bg-[var(--surface-1)]/85 text-[var(--accent-peach)] border border-[var(--accent-peach)]/30",
    };
  }

  return {
    moodGlow: "mint",
    chipLabel: "Duelo 1v1",
    chipIcon: "bolt",
    pedestalClass:
      "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)]/60",
    chipClass:
      "bg-[var(--surface-1)]/85 text-[var(--accent-mint-text)] border border-[var(--accent-mint-border)]",
  };
}

export function StreakDuelWidget({
  myName,
  myAvatarUrl,
  apolloState,
  me,
  partner,
  coupleStreak,
  weekDays,
}: StreakDuelWidgetProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [nudgeBusy, setNudgeBusy] = useState(false);
  const [nudgeSent, setNudgeSent] = useState(false);

  const bothCompletedToday = Boolean(me.completedToday && partner?.completedToday);
  const mood = getMoodPresentation(
    apolloState,
    me.freezeTokens,
    bothCompletedToday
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

  const handleNudge = async () => {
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

  return (
    <section className="space-y-3" aria-label="Duelo de streak do casal">
      <div className="opal-ambient-card relative overflow-hidden p-4 sm:p-5">
        {/* Top Row: Left Hero Pedestal + Right Streak Progress Column */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-stretch">
          {/* Hero Pedestal Card */}
          <div
            className={`relative flex shrink-0 flex-col items-center justify-between gap-2 overflow-hidden rounded-[22px] border px-3.5 py-3 sm:w-[144px] ${mood.pedestalClass}`}
          >
            <span
              className={`inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.04em] uppercase ${mood.chipClass}`}
            >
              <AppIcon name={mood.chipIcon} filled size={11} />
              <span className="truncate">{mood.chipLabel}</span>
            </span>

            <div className="flex items-center justify-center py-0.5">
              <ApolloMascot
                state={apolloState}
                size={104}
                priority
                moodGlow={mood.moodGlow}
              />
            </div>
          </div>

          {/* Right Streak Progress Column */}
          <div className="flex min-w-0 flex-1 flex-col justify-between gap-3">
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <AnimatedNumber
                    value={coupleStreak}
                    className="text-[40px] font-bold leading-none tracking-[-0.03em] text-[var(--text-primary)]"
                  />
                  <span className="text-[13px] font-semibold text-[var(--text-secondary)]">
                    dias de streak
                  </span>
                </div>

                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                  <span>Meta semanal</span>
                  <span className="font-lcd text-[var(--text-primary)]">
                    {milestoneDays}/7
                  </span>
                </span>
              </div>

              <p className="mt-1.5 text-[13px] leading-snug text-[var(--text-secondary)]">
                {bothCompletedToday
                  ? "Vocês dois fecharam o dia!"
                  : me.completedToday
                    ? `Você fechou hoje. Falta ${partner?.displayName ?? "seu par"}.`
                    : "Feche 80% das refeições e o treino do dia."}
              </p>

              {/* Luminous 7-day Milestone Progress Bar */}
              <div
                className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]"
                role="progressbar"
                aria-valuenow={milestoneDays}
                aria-valuemin={0}
                aria-valuemax={7}
                aria-label="Progresso para a meta semanal de 7 dias"
              >
                <motion.div
                  className="h-full rounded-full"
                  style={{ backgroundImage: "var(--grad-progress)" }}
                  initial={
                    prefersReducedMotion ? false : { width: "0%" }
                  }
                  animate={{ width: `${milestonePct}%` }}
                  transition={
                    prefersReducedMotion
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 220, damping: 28 }
                  }
                />
              </div>
            </div>

            {/* 7-day S T Q Q S S D Pill Bar */}
            <div
              className="grid grid-cols-7 gap-1 rounded-2xl bg-[var(--surface-1)]/65 px-2 py-2"
              aria-label="Consistência da semana"
            >
              {displayWeek.map((day) => (
                <div
                  key={day.date}
                  className={`flex flex-col items-center gap-1.5 rounded-xl py-1 ${
                    day.isToday ? "bg-[var(--surface-3)]" : ""
                  }`}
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
                  <div className="flex items-center gap-0.5">
                    <span
                      title={`${myName}: ${day.meCompleted ? "Concluído" : "Pendente"}`}
                      className={`flex h-4 w-4 items-center justify-center rounded-full transition-colors ${
                        day.meCompleted
                          ? "bg-[var(--accent-mint)] text-[var(--accent-solid-fg)]"
                          : "border border-[var(--border-hairline-strong)] bg-transparent"
                      }`}
                    >
                      {day.meCompleted && <AppIcon name="check" size={10} />}
                    </span>
                    {partner && (
                      <span
                        title={`${partner.displayName}: ${day.partnerCompleted ? "Concluído" : "Pendente"}`}
                        className={`flex h-4 w-4 items-center justify-center rounded-full transition-colors ${
                          day.partnerCompleted
                            ? "bg-[var(--accent-violet)] text-[var(--accent-solid-fg)]"
                            : "border border-[var(--border-hairline-strong)] bg-transparent"
                        }`}
                      >
                        {day.partnerCompleted && (
                          <AppIcon name="check" size={10} />
                        )}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Unified 1v1 Scoreboard in ONE hairline-divided row */}
        <div className="mt-4 grid grid-cols-2 divide-x divide-[var(--border-hairline)] border-t border-[var(--border-hairline)] pt-3.5">
          {/* Me */}
          <div className="flex items-center gap-2.5 pr-3">
            <UserAvatar
              src={myAvatarUrl}
              name={myName}
              size={36}
              ring={me.completedToday ? "mint" : "none"}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                  {myName}
                </span>
                <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-[var(--accent-mint-text)]">
                  <AppIcon name="snowflake" size={11} />
                  <span className="font-lcd">{me.freezeTokens}</span>
                </span>
              </div>
              <div className="mt-0.5 flex items-baseline justify-between gap-1">
                <AnimatedNumber
                  value={`${me.currentStreak}d`}
                  className="text-[17px] font-bold text-[var(--text-primary)]"
                />
                <span
                  className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                    me.completedToday
                      ? "text-[var(--status-success)]"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  <IconSwap
                    name={me.completedToday ? "checkCircle" : "timer"}
                    filled={me.completedToday}
                    size={12}
                  />
                  <span>{me.completedToday ? "Feito" : "Hoje"}</span>
                </span>
              </div>
            </div>
          </div>

          {/* Partner or Connect CTA */}
          {partner ? (
            <div className="flex items-center gap-2.5 pl-3">
              <UserAvatar
                src={partner.avatarUrl}
                name={partner.displayName}
                size={36}
                ring={partner.completedToday ? "violet" : "none"}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                    {partner.displayName}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-[var(--accent-violet)]">
                    <AppIcon name="snowflake" size={11} />
                    <span className="font-lcd">{partner.freezeTokens}</span>
                  </span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between gap-1">
                  <AnimatedNumber
                    value={`${partner.currentStreak}d`}
                    className="text-[17px] font-bold text-[var(--text-primary)]"
                  />
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                      partner.completedToday
                        ? "text-[var(--status-success)]"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    <IconSwap
                      name={partner.completedToday ? "checkCircle" : "timer"}
                      filled={partner.completedToday}
                      size={12}
                    />
                    <span>{partner.completedToday ? "Feito" : "Pendente"}</span>
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <Link
              href="/perfil"
              onClick={() => triggerHaptic("light")}
              className="pressable-touch flex min-h-[44px] items-center justify-between gap-2 pl-3 text-left"
            >
              <div className="min-w-0">
                <span className="block truncate text-[13px] font-semibold text-[var(--accent-mint-text)]">
                  Conectar par
                </span>
                <span className="block truncate text-[11px] text-[var(--text-secondary)]">
                  Ative o duelo 1v1
                </span>
              </div>
              <AppIcon
                name="chevronRight"
                size={16}
                className="shrink-0 text-[var(--text-secondary)]"
              />
            </Link>
          )}
        </div>

        {/* Cutucar CTA */}
        {partner && (
          <div className="mt-3.5">
            <motion.button
              type="button"
              disabled={nudgeBusy || nudgeSent}
              onClick={handleNudge}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
              className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-3)] px-4 text-[14px] font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-mint-border)] disabled:cursor-default disabled:opacity-75"
            >
              <IconSwap
                name={nudgeSent ? "check" : "bell"}
                filled={nudgeSent}
                size={16}
                className={
                  nudgeSent
                    ? "text-[var(--status-success)]"
                    : "text-[var(--accent-mint-text)]"
                }
              />
              <span>
                {nudgeSent
                  ? `Cutucada enviada para ${partner.displayName}`
                  : `Cutucar ${partner.displayName}`}
              </span>
            </motion.button>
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
  );
}
