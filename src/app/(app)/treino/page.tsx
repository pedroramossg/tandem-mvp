"use client";

import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon } from "@/components/ui/AppIcon";
import { GroupedRow, GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { StickyHeader } from "@/components/ui/StickyHeader";
import { ActiveWorkoutSheet } from "@/components/workout/ActiveWorkoutSheet";
import { triggerHaptic } from "@/lib/haptics";
import type {
  PreviousExerciseSet,
  WorkoutRoutineDay,
  WorkoutRoutineResponse,
  WorkoutSessionRecord,
} from "@/lib/types/app";

const WEEKDAY_FULL_PT = [
  "Domingo",
  "Segunda",
  "Terça",
  "Quarta",
  "Quinta",
  "Sexta",
  "Sábado",
] as const;

function formatSessionDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default function TreinoPage() {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [routineData, setRoutineData] = useState<WorkoutRoutineResponse | null>(
    null
  );
  const [sessions, setSessions] = useState<WorkoutSessionRecord[]>([]);
  const [previousByExercise, setPreviousByExercise] = useState<
    Record<string, PreviousExerciseSet[]>
  >({});
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Active workout sheet
  const [activeSheetOpen, setActiveSheetOpen] = useState(false);
  const [activeDay, setActiveDay] = useState<WorkoutRoutineDay | null>(null);

  // Past session detail sheet
  const [detailSession, setDetailSession] =
    useState<WorkoutSessionRecord | null>(null);

  const loadWorkoutData = useCallback(async () => {
    try {
      const [routineRes, sessionsRes] = await Promise.all([
        fetch("/api/workouts/routine", { cache: "no-store" }),
        fetch("/api/workouts/sessions?limit=15", { cache: "no-store" }),
      ]);

      if (routineRes.status === 401 || sessionsRes.status === 401) {
        router.replace("/login");
        return;
      }

      if (!routineRes.ok || !sessionsRes.ok) {
        setErrorBanner("Não foi possível carregar seus treinos.");
        return;
      }

      const rJson = (await routineRes.json()) as WorkoutRoutineResponse;
      const sJson = (await sessionsRes.json()) as {
        sessions: WorkoutSessionRecord[];
        previousByExercise: Record<string, PreviousExerciseSet[]>;
      };

      setRoutineData(rJson);
      setSessions(sJson.sessions ?? []);
      setPreviousByExercise(sJson.previousByExercise ?? {});
      setErrorBanner(null);
    } catch {
      setErrorBanner("Falha de conexão ao carregar treinos.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadWorkoutData();
  }, [loadWorkoutData]);

  const lastVolumeByDayId = useMemo(() => {
    const map = new Map<string, number>();
    for (const session of sessions) {
      if (session.dayId && !map.has(session.dayId)) {
        map.set(session.dayId, session.totalVolumeKg);
      }
    }
    return map;
  }, [sessions]);

  const startWorkoutDay = (day: WorkoutRoutineDay | null) => {
    triggerHaptic("light");
    setActiveDay(day);
    setActiveSheetOpen(true);
  };

  const settingsLink = (
    <Link
      href="/perfil"
      aria-label="Perfil e plano de treino"
      onClick={() => triggerHaptic("light")}
      className="pressable-touch flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
    >
      <AppIcon name="settings" size={20} />
    </Link>
  );

  return (
    <div>
      <StickyHeader
        title="Treino"
        subtitle={routineData?.routine?.name ?? "Força e progressão de carga"}
        rightAction={settingsLink}
      />

      <div className="space-y-5 px-4 pt-2">
        {errorBanner && (
          <div
            role="alert"
            className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
          >
            {errorBanner}
          </div>
        )}

        {/* Weekly Apollo Banner + Free Workout CTA */}
        <section
          aria-label="Resumo semanal de treino"
          className="opal-ambient-card space-y-4 p-4"
        >
          <div className="flex items-center gap-3.5">
            <ApolloMascot state="flex" size={76} moodGlow="mint" />
            <div className="min-w-0 flex-1">
              <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-mint-text)]">
                Rotina ativa
              </span>
              <h2 className="mt-0.5 truncate text-[18px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                {routineData?.routine?.name ?? "Treino de força"}
              </h2>
              <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
                <AnimatedNumber
                  value={sessions.length}
                  className="font-bold text-[var(--text-primary)]"
                />{" "}
                {sessions.length === 1
                  ? "sessão registrada"
                  : "sessões registradas"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => startWorkoutDay(null)}
            className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold"
          >
            <AppIcon name="plus" size={18} />
            <span>Iniciar Treino Livre</span>
          </button>
        </section>

        {loading && !routineData ? (
          <div className="space-y-4">
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : (
          <>
            {/* Opal Ambient Rule Weekly Split Cards */}
            <section className="space-y-3" aria-label="Divisão semanal">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                  Rotina semanal
                </h2>
                {routineData?.routine && (
                  <span className="text-xs font-medium text-[var(--text-muted)]">
                    {routineData.routine.days.length} dias
                  </span>
                )}
              </div>

              {!routineData?.routine || routineData.routine.days.length === 0 ? (
                <GroupedSection>
                  <div className="space-y-3 p-5 text-center">
                    <p className="text-[14px] text-[var(--text-secondary)]">
                      Nenhuma rotina de treino cadastrada ainda.
                    </p>
                    <Link
                      href="/perfil"
                      className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--accent-solid-bg)] px-5 text-[14px] font-semibold text-[var(--accent-solid-fg)]"
                    >
                      Importar treino no Perfil
                    </Link>
                  </div>
                </GroupedSection>
              ) : (
                routineData.routine.days.map((day, index) => {
                  const isTodayDay =
                    day.dayOfWeek !== null &&
                    day.dayOfWeek === routineData.dayOfWeek;
                  const lastVolume = lastVolumeByDayId.get(day.id);

                  return (
                    <motion.article
                      key={day.id}
                      initial={
                        prefersReducedMotion ? false : { opacity: 0, y: 10 }
                      }
                      animate={{ opacity: 1, y: 0 }}
                      transition={
                        prefersReducedMotion
                          ? { duration: 0 }
                          : {
                              duration: 0.28,
                              delay: Math.min(index * 0.05, 0.25),
                              ease: [0.22, 1, 0.36, 1],
                            }
                      }
                      className={`opal-ambient-card p-5 transition-colors ${
                        isTodayDay
                          ? "border-[var(--accent-mint-border)]"
                          : ""
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-[var(--surface-3)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                              {day.dayOfWeek !== null
                                ? WEEKDAY_FULL_PT[day.dayOfWeek] ?? "Dia"
                                : "Flexível"}
                            </span>
                            {isTodayDay && (
                              <span className="rounded-full bg-[var(--accent-mint-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent-mint-text)]">
                                Hoje
                              </span>
                            )}
                            {day.mirrorsDayId && (
                              <span className="rounded-full bg-[var(--accent-violet-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent-violet)]">
                                Espelhado
                              </span>
                            )}
                          </div>

                          <h3 className="mt-2 text-[19px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                            {day.label}
                          </h3>
                        </div>

                        {lastVolume !== undefined && (
                          <span className="font-lcd shrink-0 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 py-1 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                            {lastVolume.toFixed(0)} kg
                          </span>
                        )}
                      </div>

                      {day.focusMuscles.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {day.focusMuscles.map((muscle) => (
                            <span
                              key={muscle}
                              className="rounded-full bg-[var(--surface-3)] px-2.5 py-0.5 text-[11px] font-medium capitalize text-[var(--text-secondary)]"
                            >
                              {muscle}
                            </span>
                          ))}
                        </div>
                      )}

                      {day.exercises.length > 0 && (
                        <ul className="mt-3 space-y-1">
                          {day.exercises.slice(0, 4).map((ex) => (
                            <li
                              key={ex.id}
                              className="flex items-center justify-between gap-2 text-[13px] text-[var(--text-secondary)]"
                            >
                              <span className="truncate">
                                {ex.name}
                                {ex.isOpenSlot ? " (Slot aberto)" : ""}
                              </span>
                              <span className="font-lcd shrink-0 text-[12px] text-[var(--text-muted)]">
                                {ex.targetSets}×{ex.targetReps}
                              </span>
                            </li>
                          ))}
                          {day.exercises.length > 4 && (
                            <li className="text-[12px] text-[var(--text-muted)]">
                              +{day.exercises.length - 4} exercícios
                            </li>
                          )}
                        </ul>
                      )}

                      <button
                        type="button"
                        onClick={() => startWorkoutDay(day)}
                        className="pressable-touch mt-4 flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-4 text-[14px] font-semibold text-[var(--accent-solid-fg)]"
                      >
                        <AppIcon name="dumbbell" size={16} />
                        <span>Iniciar Treino</span>
                      </button>
                    </motion.article>
                  );
                })
              )}
            </section>

            {/* Recent Sessions */}
            <GroupedSection title="Treinos recentes">
              {sessions.length === 0 ? (
                <div className="p-5 text-center text-[13px] text-[var(--text-secondary)]">
                  Nenhum treino registrado ainda. Conclua seu primeiro treino hoje!
                </div>
              ) : (
                sessions.map((session) => {
                  const completedSets = session.sets.filter(
                    (s) => s.completed
                  ).length;
                  return (
                    <GroupedRow
                      key={session.id}
                      onClick={() => setDetailSession(session)}
                      leading={
                        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                          <AppIcon name="dumbbell" size={18} />
                        </span>
                      }
                      title={session.title}
                      subtitle={
                        <span className="font-lcd">
                          {formatSessionDate(session.startedAt)} ·{" "}
                          {session.durationSeconds
                            ? `${Math.max(1, Math.round(session.durationSeconds / 60))} min`
                            : "—"}
                        </span>
                      }
                      trailing={
                        <div className="text-right">
                          <span className="font-lcd block text-[13px] font-bold text-[var(--text-primary)]">
                            {session.totalVolumeKg.toFixed(0)} kg
                          </span>
                          <span className="font-lcd block text-[11px] text-[var(--text-muted)]">
                            {completedSets} séries
                          </span>
                        </div>
                      }
                    />
                  );
                })
              )}
            </GroupedSection>
          </>
        )}
      </div>

      {/* Active Workout Sheet */}
      <ActiveWorkoutSheet
        open={activeSheetOpen}
        onClose={() => setActiveSheetOpen(false)}
        day={activeDay}
        paired={Boolean(routineData?.paired)}
        previousByExercise={previousByExercise}
        onSaved={(savedSession) => {
          setSessions((prev) => [savedSession, ...prev]);
          void loadWorkoutData();
        }}
      />

      {/* Past Workout Detail Sheet */}
      <SpringSheet
        open={Boolean(detailSession)}
        onClose={() => setDetailSession(null)}
        initialDetent="medium"
        detents={["medium", "large"]}
        title={detailSession?.title ?? "Resumo do treino"}
        subtitle={
          detailSession
            ? `${formatSessionDate(detailSession.startedAt)} · ${detailSession.totalVolumeKg.toFixed(0)} kg`
            : undefined
        }
      >
        {detailSession && (
          <div className="space-y-4">
            {detailSession.photoUrl && (
              <img
                src={detailSession.photoUrl}
                alt={detailSession.title}
                loading="lazy"
                decoding="async"
                className="max-h-64 w-full rounded-2xl object-cover"
              />
            )}

            {detailSession.notes && (
              <GroupedSection title="Notas">
                <p className="p-4 text-[14px] text-[var(--text-primary)]">
                  {detailSession.notes}
                </p>
              </GroupedSection>
            )}

            <GroupedSection title="Séries registradas">
              {detailSession.sets.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-2 px-4 py-3 text-[13px]"
                >
                  <div className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-[var(--text-primary)]">
                      {s.exerciseName}
                    </span>
                    <span className="font-lcd text-[11px] text-[var(--text-secondary)]">
                      {s.isWarmup ? "Aquecimento" : `Série ${s.setNumber}`}
                    </span>
                  </div>
                  <span className="font-lcd font-semibold text-[var(--accent-mint-text)]">
                    {s.weightKg} kg × {s.reps}
                  </span>
                </div>
              ))}
            </GroupedSection>
          </div>
        )}
      </SpringSheet>
    </div>
  );
}
