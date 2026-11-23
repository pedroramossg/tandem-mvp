"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { ShareCardGallerySheet } from "@/components/share/ShareCardGallerySheet";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon } from "@/components/ui/AppIcon";
import { triggerHaptic } from "@/lib/haptics";
import type { ShareCardPayload } from "@/lib/share/story-card-renderer";

export const STREAK_CELEBRATE_EVENT = "tandem:streak-celebrate";

export interface StreakCelebrationDetail {
  currentStreak: number;
  coupleStreak: number;
  coupleAdvanced?: boolean;
  earnedFreezeToken?: boolean;
  sourceLabel?: string;
}

export function emitStreakCelebration(detail: StreakCelebrationDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<StreakCelebrationDetail>(STREAK_CELEBRATE_EVENT, { detail })
  );
}

const WEEK_DAYS_PT = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"] as const;

function getHeadline(streak: number): { title: string; subtitle: string } {
  if (streak <= 1) {
    return {
      title: "Parabéns!",
      subtitle: "Primeiro dia de sequência em chamas!",
    };
  }
  if (streak === 7) {
    return {
      title: "Semana Perfeita!",
      subtitle: "7 dias seguidos sem quebrar a corrente!",
    };
  }
  if (streak >= 14) {
    return {
      title: "Imparável!",
      subtitle: `${streak} dias seguidos mantendo o fogo aceso!`,
    };
  }
  return {
    title: "Fogo Aumentando!",
    subtitle: `${streak} dias seguidos de consistência!`,
  };
}

/**
 * Fullscreen "Operação Foguinho" streak celebration modal triggered whenever
 * a workout or diet check-in advances the user's daily streak.
 */
export function StreakCelebrationModal() {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [detail, setDetail] = useState<StreakCelebrationDetail | null>(null);
  const [shareOpen, setShareOpen] = useState(false);

  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<StreakCelebrationDetail>;
      if (!custom.detail) return;
      triggerHaptic("confirm");
      setDetail(custom.detail);
    };

    window.addEventListener(STREAK_CELEBRATE_EVENT, handler);
    return () => window.removeEventListener(STREAK_CELEBRATE_EVENT, handler);
  }, []);

  useEffect(() => {
    if (!detail) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDetail(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [detail]);

  const currentStreak = detail?.currentStreak ?? 1;
  const coupleStreak = detail?.coupleStreak ?? 0;
  const headline = getHeadline(currentStreak);

  // Compute today index in Mon..Sun (0..6)
  const jsDow = new Date().getDay();
  const todayMonIndex = jsDow === 0 ? 6 : jsDow - 1;
  const weekActiveFlags = WEEK_DAYS_PT.map((_, idx) => {
    const daysAgo = todayMonIndex - idx;
    if (daysAgo < 0) return false;
    return daysAgo < currentStreak;
  });

  const sharePayload: ShareCardPayload | null = detail
    ? {
        kind: "streak",
        title:
          coupleStreak > 0
            ? `${coupleStreak} dias em dupla`
            : `${currentStreak} dia${currentStreak === 1 ? "" : "s"} de sequência`,
        subtitle: detail.sourceLabel ?? "Operação Foguinho",
        dateLabel: new Intl.DateTimeFormat("pt-BR", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        }).format(new Date()),
        weekdayLabel: new Intl.DateTimeFormat("pt-BR", {
          weekday: "long",
        }).format(new Date()),
        heroValue: `${Math.max(currentStreak, coupleStreak)}`,
        heroUnit:
          coupleStreak > 0 ? "dias juntos" : currentStreak === 1 ? "dia em chamas" : "dias seguidos",
        metrics: [
          { label: "Meu Streak", value: `${currentStreak}d` },
          { label: "Em Dupla", value: `${coupleStreak}d` },
          {
            label: "Semana",
            value: `${weekActiveFlags.filter(Boolean).length}/7`,
          },
        ],
        streakDays: currentStreak,
        coupleStreak: coupleStreak > 0 ? coupleStreak : undefined,
        weekActiveFlags,
      }
    : null;

  return (
    <>
      <AnimatePresence>
        {detail && (
          <motion.div
            key="streak-celebration-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Celebração de sequência no Tandem"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.96 }
            }
            animate={{ opacity: 1, scale: 1 }}
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 0.97 }
            }
            transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
            className="fixed inset-0 z-[75] flex flex-col justify-between bg-[var(--bg-canvas)] px-6 pb-[max(28px,env(safe-area-inset-bottom))] pt-[max(44px,calc(env(safe-area-inset-top)+20px))] text-[var(--text-primary)]"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none fixed inset-0"
              style={{ backgroundImage: "var(--halo-ambient)" }}
            />

            <div className="relative z-10 flex items-center justify-end">
              <button
                type="button"
                aria-label="Fechar celebração"
                onClick={() => {
                  triggerHaptic("light");
                  setDetail(null);
                }}
                className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
              >
                <AppIcon name="close" size={18} />
              </button>
            </div>

            <div className="relative z-10 mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center text-center">
              <motion.div
                initial={
                  prefersReducedMotion
                    ? false
                    : { opacity: 0, scale: 0.85, y: 14 }
                }
                animate={{ opacity: 1, scale: 1, y: 0 }}
                transition={{
                  type: "spring",
                  stiffness: 260,
                  damping: 20,
                }}
              >
                <ApolloMascot
                  state="fire"
                  size={136}
                  moodGlow="amber"
                  priority
                />
              </motion.div>

              <motion.h2
                initial={
                  prefersReducedMotion ? false : { opacity: 0, y: 8 }
                }
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.08, duration: 0.28 }}
                className="mt-2 text-[32px] font-black tracking-[-0.03em] text-[var(--text-primary)]"
              >
                {headline.title}
              </motion.h2>
              <p className="mt-1 text-[15px] font-medium text-[var(--text-secondary)]">
                {headline.subtitle}
              </p>

              {/* Glowing Flame Ring Counter (Reference Image 5) */}
              <motion.div
                initial={
                  prefersReducedMotion ? false : { opacity: 0, scale: 0.8 }
                }
                animate={{ opacity: 1, scale: 1 }}
                transition={{
                  delay: 0.14,
                  type: "spring",
                  stiffness: 300,
                  damping: 22,
                }}
                className="relative mt-7 flex h-[142px] w-[142px] items-center justify-center rounded-full border-[5px] border-[var(--accent-peach)] bg-[var(--surface-2)] shadow-[var(--shadow-glass)]"
              >
                <div className="flex items-center gap-2">
                  <span className="font-lcd text-[46px] font-black leading-none text-[var(--text-primary)]">
                    <AnimatedNumber value={currentStreak} />
                  </span>
                  <AppIcon
                    name="flame"
                    filled
                    size={38}
                    className="text-[var(--accent-peach)]"
                  />
                </div>
              </motion.div>

              {detail.coupleAdvanced && coupleStreak > 0 && (
                <div className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3.5 py-1.5 text-[12px] font-bold text-[var(--accent-mint-text)]">
                  <AppIcon name="heart" filled size={14} />
                  <span>
                    Casal em sintonia · {coupleStreak}d em dupla!
                  </span>
                </div>
              )}

              {detail.earnedFreezeToken && (
                <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--accent-violet-soft)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-violet)]">
                  <AppIcon name="snowflake" filled size={13} />
                  <span>+1 Escudo Freeze conquistado!</span>
                </div>
              )}

              {/* Weekly Flame Calendar Strip */}
              <div
                className="mt-7 grid w-full max-w-[330px] grid-cols-7 gap-2"
                aria-label="Dias ativos na semana"
              >
                {WEEK_DAYS_PT.map((label, idx) => {
                  const active = weekActiveFlags[idx];
                  const isToday = idx === todayMonIndex;
                  return (
                    <div
                      key={label}
                      className="flex flex-col items-center gap-1.5"
                    >
                      <span
                        className={`text-[11px] font-semibold ${
                          isToday
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        {label}
                      </span>
                      <motion.span
                        initial={
                          isToday && !prefersReducedMotion
                            ? { scale: 0.5 }
                            : false
                        }
                        animate={{ scale: 1 }}
                        transition={{
                          delay: 0.24,
                          type: "spring",
                          stiffness: 380,
                          damping: 20,
                        }}
                        className={`flex h-9 w-9 items-center justify-center rounded-full border ${
                          active
                            ? "border-[var(--accent-peach)] bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]"
                            : "border-[var(--border-hairline-strong)] bg-[var(--surface-2)] text-[var(--text-muted)]"
                        }`}
                      >
                        {active ? (
                          <AppIcon name="flame" filled size={16} />
                        ) : null}
                      </motion.span>
                    </div>
                  );
                })}
              </div>

              <p className="mt-5 max-w-xs text-[13px] text-[var(--text-secondary)]">
                Não deixe o fogo apagar amanhã — cada refeição e treino mantém o desafio vivo!
              </p>
            </div>

            <div className="relative z-10 mx-auto flex w-full max-w-md flex-col gap-2.5">
              <motion.button
                type="button"
                whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                onClick={() => {
                  triggerHaptic("light");
                  setShareOpen(true);
                }}
                className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-2)] px-5 text-[14px] font-semibold text-[var(--text-primary)]"
              >
                <AppIcon name="share" size={16} />
                <span>Compartilhar Foguinho (.PNG)</span>
              </motion.button>

              <motion.button
                type="button"
                whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                onClick={() => {
                  triggerHaptic("light");
                  setDetail(null);
                }}
                className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center rounded-full px-6 text-[15px] font-semibold"
              >
                Continuar
              </motion.button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <ShareCardGallerySheet
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        payload={sharePayload}
      />
    </>
  );
}

