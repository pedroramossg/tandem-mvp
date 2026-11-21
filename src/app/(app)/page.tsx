"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { StreakDuelWidget } from "@/components/home/StreakDuelWidget";
import { AppIcon } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { StickyHeader } from "@/components/ui/StickyHeader";
import { ActiveWorkoutSheet } from "@/components/workout/ActiveWorkoutSheet";
import { triggerHaptic } from "@/lib/haptics";
import type {
  PreviousExerciseSet,
  TodaySummaryResponse,
  WorkoutRoutineDay,
} from "@/lib/types/app";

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

export default function HojePage() {
  const router = useRouter();
  const [data, setData] = useState<TodaySummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [waterPending, setWaterPending] = useState(false);

  // Active workout sheet state
  const [workoutOpen, setWorkoutOpen] = useState(false);
  const [selectedWorkoutDay, setSelectedWorkoutDay] =
    useState<WorkoutRoutineDay | null>(null);
  const [previousByExercise, setPreviousByExercise] = useState<
    Record<string, PreviousExerciseSet[]>
  >({});

  const loadToday = useCallback(async () => {
    try {
      const res = await fetch("/api/today", { cache: "no-store" });
      if (res.status === 401) {
        router.replace("/login");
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
        setErrorBanner(body.error || "Não foi possível registrar a água.");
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
      setErrorBanner("Falha de rede ao registrar água.");
    } finally {
      setWaterPending(false);
    }
  };

  const handleOpenWorkout = async (day: WorkoutRoutineDay | null) => {
    triggerHaptic("light");
    setSelectedWorkoutDay(day);
    setWorkoutOpen(true);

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

  const settingsLink = (
    <Link
      href="/perfil"
      aria-label="Perfil e configurações"
      onClick={() => triggerHaptic("light")}
      className="pressable-touch flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
    >
      <AppIcon name="settings" size={20} />
    </Link>
  );

  if (loading) {
    return (
      <div>
        <StickyHeader title="Hoje" rightAction={settingsLink} />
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
        <StickyHeader title="Hoje" rightAction={settingsLink} />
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
  const finishedToday = data.workout.finishedSessionsToday[0] ?? null;

  return (
    <div>
      <StickyHeader
        title="Hoje"
        subtitle={formatPtBrDate(data.localDate)}
        rightAction={settingsLink}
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

        <StreakDuelWidget
          myName={data.user.displayName}
          apolloState={data.apolloState}
          me={data.streak.me}
          partner={data.streak.partner}
          coupleStreak={data.streak.coupleStreak}
          weekDays={data.streak.weekDays ?? []}
        />

        {/* Cal AI Daily Rings: Diet Adherence & Water */}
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
                  {data.diet.loggedSlotsCount}/{totalSlots}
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
                  {data.diet.freeMealsUsedThisWeek}/{data.diet.weeklyFreeMealsLimit}
                </span>
              </p>

              <Link
                href="/dieta"
                onClick={() => triggerHaptic("light")}
                className="pressable-touch mt-2.5 inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
              >
                <AppIcon name="utensils" size={14} />
                <span>Registrar refeição</span>
                <AppIcon name="chevronRight" size={14} />
              </Link>
            </div>
          </div>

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
                {data.water.totalMl} / {data.water.goalMl} ml ({waterPct}%)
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

        {/* Scheduled Workout Quick-Start Card */}
        <section aria-label="Treino do dia">
          <GroupedSection
            title="Treino de hoje"
            rightLabel={data.workout.routineName ?? undefined}
          >
            {finishedToday ? (
              <div className="space-y-3 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--status-success-soft)] text-[var(--status-success)]">
                      <AppIcon name="checkCircle" filled size={20} />
                    </span>
                    <div>
                      <p className="text-[15px] font-bold text-[var(--text-primary)]">
                        {finishedToday.title}
                      </p>
                      <p className="font-lcd text-[12px] text-[var(--text-secondary)]">
                        {finishedToday.totalVolumeKg.toFixed(0)} kg ·{" "}
                        {finishedToday.durationSeconds
                          ? `${Math.max(1, Math.round(finishedToday.durationSeconds / 60))} min`
                          : "Concluído"}
                      </p>
                    </div>
                  </div>
                  <span className="rounded-full bg-[var(--status-success-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--status-success)]">
                    Pago
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleOpenWorkout(null)}
                  className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)]"
                >
                  <AppIcon name="dumbbell" size={15} />
                  <span>Iniciar Treino Livre extra</span>
                </button>
              </div>
            ) : firstScheduledDay ? (
              <div className="space-y-3 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-[17px] font-bold text-[var(--text-primary)]">
                      {firstScheduledDay.label}
                    </h3>
                    <p className="mt-0.5 text-[13px] text-[var(--text-secondary)]">
                      {firstScheduledDay.exercises.length} exercícios programados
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

                <button
                  type="button"
                  onClick={() => void handleOpenWorkout(firstScheduledDay)}
                  className="opal-bottom-lit-pill pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold"
                >
                  <AppIcon name="dumbbell" size={17} />
                  <span>Iniciar treino de hoje</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3 p-4">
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
                <button
                  type="button"
                  onClick={() => void handleOpenWorkout(null)}
                  className="pressable-touch flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)]"
                >
                  <AppIcon name="dumbbell" size={15} />
                  <span>Iniciar Treino Livre</span>
                </button>
              </div>
            )}
          </GroupedSection>
        </section>
      </div>

      <ActiveWorkoutSheet
        open={workoutOpen}
        onClose={() => setWorkoutOpen(false)}
        day={selectedWorkoutDay}
        paired={Boolean(data.streak.partner)}
        previousByExercise={previousByExercise}
        onSaved={() => {
          void loadToday();
        }}
      />
    </div>
  );
}

