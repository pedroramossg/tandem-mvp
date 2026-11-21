"use client";

import Link from "next/link";
import { useState } from "react";
import { ApolloMascot, type ApolloState } from "@/components/apollo/ApolloMascot";
import { AppIcon } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { triggerHaptic } from "@/lib/haptics";
import type { StreakWeekDay } from "@/lib/types/app";

export interface StreakDuelWidgetProps {
  myName: string;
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
    currentStreak: number;
    longestStreak: number;
    freezeTokens: number;
    completedToday: boolean;
  } | null;
  coupleStreak: number;
  weekDays: StreakWeekDay[];
}

const DEFAULT_WEEK_LABELS = ["S", "T", "Q", "Q", "S", "S", "D"] as const;

export function StreakDuelWidget({
  myName,
  apolloState,
  me,
  partner,
  coupleStreak,
  weekDays,
}: StreakDuelWidgetProps) {
  const [nudgeBusy, setNudgeBusy] = useState(false);
  const [nudgeSent, setNudgeSent] = useState(false);
  const [nudgeError, setNudgeError] = useState<string | null>(null);

  const ringProgress = Math.min(1, coupleStreak > 0 ? Math.max(0.18, (coupleStreak % 7 || 7) / 7) : 0.08);
  const ringRadius = 42;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - ringProgress);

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
    setNudgeError(null);
    setNudgeSent(true);
    setNudgeBusy(true);
    triggerHaptic("confirm");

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
          setNudgeError("Limite de cutucadas por hora atingido. Aguarde um pouco.");
        } else {
          setNudgeError(body.error || "Não foi possível cutucar agora.");
        }
        return;
      }
    } catch {
      setNudgeSent(false);
      triggerHaptic("error");
      setNudgeError("Erro de conexão ao enviar cutucada.");
    } finally {
      setNudgeBusy(false);
    }
  };

  return (
    <section className="space-y-3" aria-label="Duelo de streak do casal">
      {/* Apollo Hero + Couple Flame Ring */}
      <div className="opal-ambient-card relative overflow-hidden p-5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 flex-1 flex-col items-start">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
              <AppIcon
                name="flame"
                filled={coupleStreak > 0}
                size={13}
                className="text-[var(--accent-mint-text)]"
              />
              <span>Duelo 1v1</span>
            </span>

            <div className="mt-3 flex items-center gap-3.5">
              <div className="relative flex h-24 w-24 shrink-0 items-center justify-center">
                <svg
                  className="-rotate-90"
                  width="96"
                  height="96"
                  viewBox="0 0 96 96"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient
                      id="tandem-couple-flame-grad"
                      x1="0%"
                      y1="0%"
                      x2="100%"
                      y2="100%"
                    >
                      <stop offset="0%" stopColor="var(--accent-mint)" />
                      <stop offset="100%" stopColor="var(--accent-violet)" />
                    </linearGradient>
                  </defs>
                  <circle
                    cx="48"
                    cy="48"
                    r={ringRadius}
                    fill="none"
                    stroke="var(--surface-3)"
                    strokeWidth="7"
                  />
                  <circle
                    cx="48"
                    cy="48"
                    r={ringRadius}
                    fill="none"
                    stroke="url(#tandem-couple-flame-grad)"
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                    className="transition-[stroke-dashoffset] duration-500 ease-[var(--ease-out)]"
                  />
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="font-lcd text-2xl font-bold leading-none text-[var(--text-primary)]">
                    {coupleStreak}
                  </span>
                  <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--text-secondary)]">
                    {coupleStreak === 1 ? "dia" : "dias"}
                  </span>
                </div>
              </div>

              <div className="min-w-0">
                <h2 className="text-[18px] font-bold leading-tight tracking-[-0.02em] text-[var(--text-primary)]">
                  {coupleStreak > 0 ? "Streak do Casal" : "Comecem hoje"}
                </h2>
                <p className="mt-1 text-[13px] leading-snug text-[var(--text-secondary)]">
                  {me.completedToday && partner?.completedToday
                    ? "Vocês dois fecharam o dia!"
                    : me.completedToday
                      ? `Você fechou hoje. Falta ${partner?.displayName ?? "seu par"}.`
                      : "Feche 80% das refeições e o treino do dia."}
                </p>
              </div>
            </div>
          </div>

          <ApolloMascot state={apolloState} size={112} priority />
        </div>

        {/* Weekly S T Q Q S S D Check Dots */}
        <div
          className="mt-4 grid grid-cols-7 gap-1.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)]/70 px-2.5 py-2.5"
          aria-label="Consistência da semana"
        >
          {displayWeek.map((day) => (
            <div
              key={day.date}
              className={`flex flex-col items-center gap-1 rounded-xl py-1 ${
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
              <div className="flex items-center gap-1">
                <span
                  title={myName}
                  className={`h-2.5 w-2.5 rounded-full transition-colors ${
                    day.meCompleted
                      ? "bg-[var(--accent-mint)]"
                      : "bg-[var(--border-hairline-strong)]"
                  }`}
                />
                {partner && (
                  <span
                    title={partner.displayName}
                    className={`h-2.5 w-2.5 rounded-full transition-colors ${
                      day.partnerCompleted
                        ? "bg-[var(--accent-violet)]"
                        : "bg-[var(--border-hairline-strong)]"
                    }`}
                  />
                )}
              </div>
            </div>
          ))}
        </div>

        {/* 1v1 Scoreboard + Cutucar */}
        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)]/80 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                {myName}
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-mint-text)]">
                <AppIcon name="snowflake" size={12} />
                <span className="font-lcd">{me.freezeTokens}</span>
              </span>
            </div>
            <div className="mt-1.5 flex items-baseline justify-between">
              <span className="font-lcd text-xl font-bold text-[var(--text-primary)]">
                {me.currentStreak}d
              </span>
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                  me.completedToday
                    ? "text-[var(--status-success)]"
                    : "text-[var(--text-muted)]"
                }`}
              >
                <AppIcon
                  name={me.completedToday ? "checkCircle" : "timer"}
                  filled={me.completedToday}
                  size={13}
                />
                <span>{me.completedToday ? "Feito" : "Hoje"}</span>
              </span>
            </div>
          </div>

          {partner ? (
            <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)]/80 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                  {partner.displayName}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-violet)]">
                  <AppIcon name="snowflake" size={12} />
                  <span className="font-lcd">{partner.freezeTokens}</span>
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between">
                <span className="font-lcd text-xl font-bold text-[var(--text-primary)]">
                  {partner.currentStreak}d
                </span>
                <span
                  className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                    partner.completedToday
                      ? "text-[var(--status-success)]"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  <AppIcon
                    name={partner.completedToday ? "checkCircle" : "timer"}
                    filled={partner.completedToday}
                    size={13}
                  />
                  <span>{partner.completedToday ? "Feito" : "Pendente"}</span>
                </span>
              </div>
            </div>
          ) : (
            <Link
              href="/perfil"
              onClick={() => triggerHaptic("light")}
              className="pressable-touch flex min-h-[44px] flex-col justify-center rounded-2xl border border-dashed border-[var(--border-hairline-strong)] bg-[var(--surface-1)]/60 p-3 text-left"
            >
              <span className="text-[12px] font-semibold text-[var(--accent-mint-text)]">
                Conectar par
              </span>
              <span className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                Ative o duelo 1v1
              </span>
            </Link>
          )}
        </div>

        {partner && (
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              disabled={nudgeBusy || nudgeSent}
              onClick={handleNudge}
              className="pressable-touch flex min-h-[44px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-3)] px-4 text-[14px] font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-mint-border)] disabled:cursor-default disabled:opacity-75"
            >
              <AppIcon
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
            </button>
          </div>
        )}

        {nudgeError && (
          <div
            role="alert"
            className="mt-2.5 rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-[12px] font-medium text-[var(--status-danger)]"
          >
            {nudgeError}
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

