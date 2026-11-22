"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { AppIcon } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonRow } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import {
  MUSCLE_GROUPS,
  type ExerciseCatalogItem,
} from "@/lib/catalog/exercises";
import { uploadCouplePhoto } from "@/lib/client/upload-photo";
import { safeRandomUuid } from "@/lib/client-uuid";
import {
  showApolloError,
  showApolloSuccess,
  showApolloThinking,
} from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import type {
  PreviousExerciseSet,
  WorkoutRoutineDay,
  WorkoutSessionRecord,
} from "@/lib/types/app";
import { LcdRestTimer, formatMmSs } from "./LcdRestTimer";

interface ActiveSetState {
  localId: string;
  isWarmup: boolean;
  weightInput: string;
  repsInput: string;
  completed: boolean;
  previous?: PreviousExerciseSet;
}

interface ActiveExerciseBlock {
  localId: string;
  exerciseId: string | null;
  name: string;
  muscleGroup: string | null;
  targetReps: string;
  restSeconds: number;
  isOpenSlot: boolean;
  resolvedOpenSlot: boolean;
  sets: ActiveSetState[];
}

export interface ActiveWorkoutSheetProps {
  open: boolean;
  onClose: () => void;
  day: WorkoutRoutineDay | null;
  freeTitle?: string;
  paired: boolean;
  previousByExercise: Record<string, PreviousExerciseSet[]>;
  onSaved?: (session: WorkoutSessionRecord) => void;
}

function makeUid(): string {
  return safeRandomUuid();
}

function buildInitialExercises(
  day: WorkoutRoutineDay | null,
  previousByExercise: Record<string, PreviousExerciseSet[]>
): ActiveExerciseBlock[] {
  if (!day) return [];
  return day.exercises.map((ex) => {
    const prevList =
      previousByExercise[ex.name.trim().toLowerCase()] ?? [];
    const targetCount = Math.max(1, ex.targetSets || 3);
    const sets: ActiveSetState[] = Array.from({ length: targetCount }, (_, i) => {
      const prev = prevList[i];
      return {
        localId: makeUid(),
        isWarmup: false,
        weightInput: prev ? String(prev.weightKg) : "",
        repsInput: prev ? String(prev.reps) : "",
        completed: false,
        previous: prev,
      };
    });

    return {
      localId: makeUid(),
      exerciseId: ex.id,
      name: ex.name,
      muscleGroup: ex.muscleGroup,
      targetReps: ex.targetReps || "8-12",
      restSeconds: ex.restSeconds ?? 90,
      isOpenSlot: ex.isOpenSlot,
      resolvedOpenSlot: !ex.isOpenSlot,
      sets,
    };
  });
}

export function ActiveWorkoutSheet({
  open,
  onClose,
  day,
  freeTitle = "Treino Livre",
  paired,
  previousByExercise,
  onSaved,
}: ActiveWorkoutSheetProps) {
  const [title, setTitle] = useState(day?.label ?? freeTitle);
  const [blocks, setBlocks] = useState<ActiveExerciseBlock[]>([]);
  const [startedAtIso, setStartedAtIso] = useState(() => new Date().toISOString());
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // Rest timer state
  const [restRemaining, setRestRemaining] = useState(0);
  const [restTotal, setRestTotal] = useState(90);
  const [restActive, setRestActive] = useState(false);
  const [restExerciseLabel, setRestExerciseLabel] = useState<string | undefined>();

  // View modes inside sheet: active | picker | finish
  const [viewMode, setViewMode] = useState<"active" | "picker" | "finish">("active");
  const [pickerTargetBlockId, setPickerTargetBlockId] = useState<string | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [debouncedPickerQuery, setDebouncedPickerQuery] = useState("");
  const [pickerMuscle, setPickerMuscle] = useState<string>("");
  const [catalogItems, setCatalogItems] = useState<ExerciseCatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  // Finish review state
  const [notes, setNotes] = useState("");
  const [shareToFeed, setShareToFeed] = useState(true);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const savingRef = useRef(false);

  const pickerScrollRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);
  const previousByExerciseRef = useRef(previousByExercise);
  previousByExerciseRef.current = previousByExercise;

  // Initialize workout state only when the sheet opens (false -> true)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) {
      return;
    }
    wasOpenRef.current = true;

    const nowIso = new Date().toISOString();
    setTitle(day?.label ?? freeTitle);
    setBlocks(buildInitialExercises(day, previousByExerciseRef.current));
    setStartedAtIso(nowIso);
    setElapsedSeconds(0);
    setRestActive(false);
    setRestRemaining(0);
    setViewMode("active");
    setPickerTargetBlockId(null);
    setPickerQuery("");
    setDebouncedPickerQuery("");
    setPickerMuscle("");
    setNotes("");
    setShareToFeed(paired);
    setPhotoUrl(null);
    setErrorBanner(null);
  }, [open, day, freeTitle, paired]);

  // Update only the `previous` display hint when previousByExercise arrives asynchronously
  useEffect(() => {
    if (!open) return;
    setBlocks((prev) =>
      prev.map((block) => {
        const prevList =
          previousByExercise[block.name.trim().toLowerCase()] ?? [];
        let workingIdx = 0;
        return {
          ...block,
          sets: block.sets.map((s) => {
            if (s.isWarmup) {
              return s.previous === undefined ? s : { ...s, previous: undefined };
            }
            const nextPrev = prevList[workingIdx];
            workingIdx += 1;
            return {
              ...s,
              previous: nextPrev,
            };
          }),
        };
      })
    );
  }, [open, previousByExercise]);

  // Live workout elapsed timer
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  // Rest countdown timer
  useEffect(() => {
    if (!open || !restActive) return;
    const timer = window.setInterval(() => {
      setRestRemaining((prev) => {
        if (prev <= 1) {
          setRestActive(false);
          triggerHaptic("confirm");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, restActive]);

  // 250ms debounce on exercise picker search
  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedPickerQuery(pickerQuery.trim());
    }, 250);
    return () => window.clearTimeout(id);
  }, [pickerQuery]);

  // Fetch exercise catalog when picker is open
  useEffect(() => {
    if (!open || viewMode !== "picker") return;
    let active = true;
    const controller = new AbortController();

    async function loadCatalog() {
      setCatalogLoading(true);
      setCatalogError(null);
      try {
        const params = new URLSearchParams();
        if (debouncedPickerQuery) params.set("q", debouncedPickerQuery);
        if (pickerMuscle) params.set("muscleGroup", pickerMuscle);
        params.set("limit", "50");
        params.set("page", "1");

        const res = await fetch(`/api/workouts/catalog?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error("Não foi possível carregar o catálogo de exercícios.");
        }
        const firstPage = (await res.json()) as {
          items: ExerciseCatalogItem[];
          hasMore: boolean;
        };

        let combined = firstPage.items;
        if (firstPage.hasMore) {
          params.set("page", "2");
          const page2Res = await fetch(`/api/workouts/catalog?${params.toString()}`, {
            cache: "no-store",
            signal: controller.signal,
          });
          if (page2Res.ok) {
            const page2 = (await page2Res.json()) as { items: ExerciseCatalogItem[] };
            combined = [...combined, ...page2.items];
          }
        }

        if (active) {
          setCatalogItems(combined);
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError" && active) {
          setCatalogError(
            err instanceof Error ? err.message : "Erro ao buscar catálogo."
          );
        }
      } finally {
        if (active) setCatalogLoading(false);
      }
    }

    void loadCatalog();
    return () => {
      active = false;
      controller.abort();
    };
  }, [open, viewMode, debouncedPickerQuery, pickerMuscle]);

  const pickerVirtualizer = useVirtualizer({
    count: catalogItems.length,
    getScrollElement: () => pickerScrollRef.current,
    estimateSize: () => 68,
    overscan: 6,
  });

  const stats = useMemo(() => {
    let completedWorkingSets = 0;
    let totalCompletedSets = 0;
    let liveVolumeKg = 0;

    for (const block of blocks) {
      for (const s of block.sets) {
        if (!s.completed) continue;
        totalCompletedSets += 1;
        if (s.isWarmup) continue;
        completedWorkingSets += 1;
        const w = Number.parseFloat(s.weightInput.replace(",", "."));
        const r = Number.parseInt(s.repsInput, 10);
        if (Number.isFinite(w) && w > 0 && Number.isFinite(r) && r > 0) {
          liveVolumeKg += w * r;
        }
      }
    }

    return {
      completedWorkingSets,
      totalCompletedSets,
      liveVolumeKg: Math.round(liveVolumeKg * 10) / 10,
    };
  }, [blocks]);

  const openPickerForBlock = (blockId: string | null, initialMuscle?: string | null) => {
    triggerHaptic("light");
    setPickerTargetBlockId(blockId);
    setPickerQuery("");
    setDebouncedPickerQuery("");
    setPickerMuscle(initialMuscle?.trim() ?? "");
    setViewMode("picker");
  };

  const handleSelectCatalogExercise = (item: ExerciseCatalogItem) => {
    triggerHaptic("confirm");
    const prevList = previousByExercise[item.name.trim().toLowerCase()] ?? [];

    if (pickerTargetBlockId) {
      setBlocks((prev) =>
        prev.map((block) => {
          if (block.localId !== pickerTargetBlockId) return block;
          return {
            ...block,
            name: item.name,
            muscleGroup: item.muscleGroup,
            restSeconds: item.defaultRestSeconds,
            resolvedOpenSlot: true,
            sets: block.sets.map((s, idx) => {
              const hist = prevList[idx];
              return {
                ...s,
                weightInput: s.weightInput || (hist ? String(hist.weightKg) : ""),
                repsInput: s.repsInput || (hist ? String(hist.reps) : ""),
                previous: !s.isWarmup ? hist : undefined,
              };
            }),
          };
        })
      );
    } else {
      const sets: ActiveSetState[] = Array.from({ length: 3 }, (_, idx) => {
        const hist = prevList[idx];
        return {
          localId: makeUid(),
          isWarmup: false,
          weightInput: hist ? String(hist.weightKg) : "",
          repsInput: hist ? String(hist.reps) : "",
          completed: false,
          previous: hist,
        };
      });
      setBlocks((prev) => [
        ...prev,
        {
          localId: makeUid(),
          exerciseId: null,
          name: item.name,
          muscleGroup: item.muscleGroup,
          targetReps: "8-12",
          restSeconds: item.defaultRestSeconds,
          isOpenSlot: false,
          resolvedOpenSlot: true,
          sets,
        },
      ]);
    }

    setPickerTargetBlockId(null);
    setViewMode("active");
  };

  const handleToggleSetCompleted = (blockId: string, setId: string) => {
    let shouldStartRest: { seconds: number; label: string } | null = null;

    setBlocks((prev) =>
      prev.map((block) => {
        if (block.localId !== blockId) return block;
        return {
          ...block,
          sets: block.sets.map((s) => {
            if (s.localId !== setId) return s;
            const nextCompleted = !s.completed;
            if (nextCompleted && !s.isWarmup && block.restSeconds > 0) {
              shouldStartRest = {
                seconds: block.restSeconds,
                label: block.name,
              };
            }
            return { ...s, completed: nextCompleted };
          }),
        };
      })
    );

    if (shouldStartRest) {
      const timerInfo = shouldStartRest as { seconds: number; label: string };
      triggerHaptic("confirm");
      setRestTotal(timerInfo.seconds);
      setRestRemaining(timerInfo.seconds);
      setRestExerciseLabel(timerInfo.label);
      setRestActive(true);
    } else {
      triggerHaptic("light");
    }
  };

  const handlePhotoSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setErrorBanner(null);
    setPhotoUploading(true);
    try {
      const uploaded = await uploadCouplePhoto(file);
      setPhotoUrl(uploaded.url);
      triggerHaptic("confirm");
    } catch (err) {
      triggerHaptic("error");
      setErrorBanner(err instanceof Error ? err.message : "Erro ao enviar foto.");
    } finally {
      setPhotoUploading(false);
    }
  };

  const handleFinishSubmit = async () => {
    if (saving || savingRef.current) return;
    setErrorBanner(null);

    const payloadSets: Array<{
      exerciseId: string | null;
      exerciseName: string;
      setNumber: number;
      isWarmup: boolean;
      weightKg: number;
      reps: number;
      completed: boolean;
    }> = [];

    for (const block of blocks) {
      block.sets.forEach((s, idx) => {
        const parsedWeight = Number.parseFloat(s.weightInput.replace(",", "."));
        const parsedReps = Number.parseInt(s.repsInput, 10);
        const weightKg = Number.isFinite(parsedWeight)
          ? Math.max(0, Math.min(1500, Math.round(parsedWeight * 100) / 100))
          : 0;
        const reps = Number.isFinite(parsedReps)
          ? Math.max(0, Math.min(500, parsedReps))
          : 0;

        payloadSets.push({
          exerciseId: block.exerciseId,
          exerciseName: block.name.trim() || "Exercício",
          setNumber: idx + 1,
          isWarmup: s.isWarmup,
          weightKg,
          reps,
          completed: s.completed,
        });
      });
    }

    if (payloadSets.length === 0) {
      triggerHaptic("error");
      setErrorBanner("Adicione ao menos 1 exercício e 1 série antes de salvar.");
      return;
    }

    const invalidCompletedSet = payloadSets.find(
      (set) => set.completed && set.reps < 1
    );
    if (invalidCompletedSet) {
      triggerHaptic("error");
      setErrorBanner(
        `Informe ao menos 1 repetição na série ${invalidCompletedSet.setNumber} de ${invalidCompletedSet.exerciseName} antes de salvar.`
      );
      return;
    }

    if (!paired) {
      triggerHaptic("error");
      setErrorBanner("Conecte seu par no Perfil para salvar treinos.");
      return;
    }

    savingRef.current = true;
    setSaving(true);
    triggerHaptic("light");
    showApolloThinking("Salvando treino...");

    try {
      const res = await fetch("/api/workouts/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dayId: day?.id ?? null,
          title: title.trim() || "Treino",
          startedAt: startedAtIso,
          finishedAt: new Date().toISOString(),
          durationSeconds: elapsedSeconds,
          photoUrl,
          notes: notes.trim() || null,
          shareToFeed,
          sets: payloadSets,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        session?: WorkoutSessionRecord;
        sets?: WorkoutSessionRecord["sets"];
      };

      if (!res.ok || !body.session) {
        triggerHaptic("error");
        const msg = body.error || "Não foi possível salvar o treino.";
        setErrorBanner(msg);
        showApolloError(msg);
        return;
      }

      triggerHaptic("confirm");
      showApolloSuccess("Treino pago! +Streak!", "flex");
      onSaved?.({
        ...body.session,
        sets: body.sets ?? [],
      });
      onClose();
    } catch {
      triggerHaptic("error");
      const msg = "Falha de conexão ao salvar treino.";
      setErrorBanner(msg);
      showApolloError(msg);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <SpringSheet
      open={open}
      onClose={onClose}
      initialDetent="large"
      detents={["medium", "large"]}
      title={viewMode === "picker" ? "Catálogo de Exercícios" : title}
      subtitle={
        viewMode === "picker"
          ? "Toque para selecionar o exercício"
          : `Tempo ${formatMmSs(elapsedSeconds)} · ${stats.liveVolumeKg.toFixed(0)} kg`
      }
      headerAction={
        viewMode === "active" ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              triggerHaptic("light");
              setErrorBanner(null);
              setViewMode("finish");
            }}
            className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent-solid-bg)] px-4 text-[13px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-50"
          >
            <AppIcon name="check" size={15} />
            <span>Finalizar</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              setViewMode("active");
            }}
            className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)]"
          >
            <AppIcon name="chevronLeft" size={15} />
            <span>Treino</span>
          </button>
        )
      }
    >
      <div className="space-y-4">
        {errorBanner && (
          <div
            role="alert"
            className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
          >
            {errorBanner}
          </div>
        )}

        {viewMode === "active" && (
          <>
            {/* Top Telemetry Bar */}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-2.5 text-center">
                <span className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Duração
                </span>
                <span className="font-lcd mt-0.5 block text-[16px] font-bold text-[var(--text-primary)]">
                  {formatMmSs(elapsedSeconds)}
                </span>
              </div>
              <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-2.5 text-center">
                <span className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Volume
                </span>
                <span className="font-lcd mt-0.5 block text-[16px] font-bold text-[var(--accent-mint-text)]">
                  {stats.liveVolumeKg.toFixed(0)} kg
                </span>
              </div>
              <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-2.5 text-center">
                <span className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  Séries
                </span>
                <span className="font-lcd mt-0.5 block text-[16px] font-bold text-[var(--text-primary)]">
                  {stats.totalCompletedSets}
                </span>
              </div>
            </div>

            {/* Beveled LCD Rest Timer */}
            {restActive && (
              <div className="flex items-center gap-3">
                <ApolloMascot state="blink" size={44} decorative />
                <div className="min-w-0 flex-1">
                  <LcdRestTimer
                    remainingSeconds={restRemaining}
                    totalSeconds={restTotal}
                    exerciseLabel={restExerciseLabel}
                    onAdjust={(delta) =>
                      setRestRemaining((prev) => Math.max(5, prev + delta))
                    }
                    onSkip={() => {
                      setRestActive(false);
                      setRestRemaining(0);
                    }}
                  />
                </div>
              </div>
            )}

            {/* Empty Free Workout Prompt */}
            {blocks.length === 0 && (
              <div className="opal-ambient-card space-y-3 p-5 text-center">
                <p className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Nenhum exercício adicionado ainda
                </p>
                <p className="text-[13px] text-[var(--text-secondary)]">
                  Toque abaixo para buscar e montar seu treino no catálogo de força.
                </p>
                <button
                  type="button"
                  onClick={() => openPickerForBlock(null)}
                  className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-5 text-[14px] font-semibold text-[var(--accent-solid-fg)]"
                >
                  <AppIcon name="plus" size={16} />
                  <span>Adicionar exercício</span>
                </button>
              </div>
            )}

            {/* Hevy-style Exercise Blocks */}
            {blocks.map((block) => {
              const prevList =
                previousByExercise[block.name.trim().toLowerCase()] ?? [];
              let workingSetNumber = 0;

              return (
                <div
                  key={block.localId}
                  className="opal-ambient-card overflow-hidden p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[16px] font-bold text-[var(--text-primary)]">
                          {block.name}
                        </h3>
                        {block.muscleGroup && (
                          <span className="rounded-full bg-[var(--surface-3)] px-2.5 py-0.5 text-[11px] font-semibold capitalize text-[var(--text-secondary)]">
                            {block.muscleGroup}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                        Alvo: {block.targetReps} reps · Descanso {block.restSeconds}s
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        aria-label={`Trocar ${block.name}`}
                        onClick={() =>
                          openPickerForBlock(block.localId, block.muscleGroup)
                        }
                        className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full text-[var(--accent-mint-text)] hover:bg-[var(--surface-3)]"
                      >
                        <AppIcon name="edit" size={17} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remover ${block.name}`}
                        onClick={() => {
                          triggerHaptic("light");
                          setBlocks((prev) =>
                            prev.filter((b) => b.localId !== block.localId)
                          );
                        }}
                        className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-3)] hover:text-[var(--status-danger)]"
                      >
                        <AppIcon name="trash" size={17} />
                      </button>
                    </div>
                  </div>

                  {block.isOpenSlot && !block.resolvedOpenSlot && (
                    <button
                      type="button"
                      onClick={() =>
                        openPickerForBlock(block.localId, block.muscleGroup)
                      }
                      className="pressable-touch mt-3 flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
                    >
                      <AppIcon name="bolt" size={15} />
                      <span>
                        Escolher exercício{" "}
                        {block.muscleGroup ? `de ${block.muscleGroup}` : ""}
                      </span>
                    </button>
                  )}

                  {/* Set Table Header */}
                  <div className="mt-3 grid grid-cols-[44px_1fr_68px_62px_44px] items-center gap-1.5 border-b border-[var(--border-hairline)] pb-2 text-center text-[10px] font-bold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                    <span>Série</span>
                    <span className="text-left">Anterior</span>
                    <span>KG</span>
                    <span>Reps</span>
                    <span>OK</span>
                  </div>

                  {/* Set Rows */}
                  <div className="divide-y divide-[var(--border-hairline)]">
                    {block.sets.map((s) => {
                      if (!s.isWarmup) {
                        workingSetNumber += 1;
                      }
                      const prevSet = !s.isWarmup
                        ? (s.previous ?? prevList[workingSetNumber - 1])
                        : undefined;

                      return (
                        <div
                          key={s.localId}
                          className={`grid grid-cols-[44px_1fr_68px_62px_44px] items-center gap-1.5 py-2 transition-colors ${
                            s.completed ? "bg-[var(--status-success-soft)]/60" : ""
                          }`}
                        >
                          <button
                            type="button"
                            aria-label="Alternar série de aquecimento"
                            onClick={() => {
                              triggerHaptic("light");
                              setBlocks((prev) =>
                                prev.map((b) =>
                                  b.localId !== block.localId
                                    ? b
                                    : {
                                        ...b,
                                        sets: b.sets.map((row) =>
                                          row.localId === s.localId
                                            ? { ...row, isWarmup: !row.isWarmup }
                                            : row
                                        ),
                                      }
                                )
                              );
                            }}
                            className={`font-lcd flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl text-[13px] font-bold ${
                              s.isWarmup
                                ? "bg-[var(--status-warning-soft)] text-[var(--status-warning)]"
                                : "bg-[var(--surface-3)] text-[var(--text-primary)]"
                            }`}
                          >
                            {s.isWarmup ? "W" : workingSetNumber}
                          </button>

                          <div className="min-w-0 truncate text-left text-[12px] text-[var(--text-secondary)]">
                            {prevSet ? (
                              <span className="font-lcd">
                                {prevSet.weightKg}kg × {prevSet.reps}
                              </span>
                            ) : (
                              <span>—</span>
                            )}
                          </div>

                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={`Carga em kg para ${block.name}`}
                            placeholder="0"
                            value={s.weightInput}
                            onChange={(e) => {
                              const cleaned = e.target.value
                                .replace(",", ".")
                                .replace(/[^0-9.]/g, "");
                              setBlocks((prev) =>
                                prev.map((b) =>
                                  b.localId !== block.localId
                                    ? b
                                    : {
                                        ...b,
                                        sets: b.sets.map((row) =>
                                          row.localId === s.localId
                                            ? { ...row, weightInput: cleaned }
                                            : row
                                        ),
                                      }
                                )
                              );
                            }}
                            className="font-lcd min-h-[44px] w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2 text-center text-[15px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none focus-visible:outline-none"
                          />

                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            aria-label={`Repetições para ${block.name}`}
                            placeholder="0"
                            value={s.repsInput}
                            onChange={(e) => {
                              const cleaned = e.target.value.replace(/[^\d]/g, "");
                              setBlocks((prev) =>
                                prev.map((b) =>
                                  b.localId !== block.localId
                                    ? b
                                    : {
                                        ...b,
                                        sets: b.sets.map((row) =>
                                          row.localId === s.localId
                                            ? { ...row, repsInput: cleaned }
                                            : row
                                        ),
                                      }
                                )
                              );
                            }}
                            className="font-lcd min-h-[44px] w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2 text-center text-[15px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none focus-visible:outline-none"
                          />

                          <button
                            type="button"
                            aria-label={
                              s.completed ? "Desmarcar série" : "Concluir série"
                            }
                            aria-pressed={s.completed}
                            onClick={() =>
                              handleToggleSetCompleted(block.localId, s.localId)
                            }
                            className={`pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border transition-colors ${
                              s.completed
                                ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                : "border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-secondary)]"
                            }`}
                          >
                            <AppIcon name="check" size={18} />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic("light");
                        setBlocks((prev) =>
                          prev.map((b) => {
                            if (b.localId !== block.localId) return b;
                            const last = b.sets[b.sets.length - 1];
                            return {
                              ...b,
                              sets: [
                                ...b.sets,
                                {
                                  localId: makeUid(),
                                  isWarmup: false,
                                  weightInput: last?.weightInput ?? "",
                                  repsInput: last?.repsInput ?? "",
                                  completed: false,
                                },
                              ],
                            };
                          })
                        );
                      }}
                      className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-[var(--accent-mint-text)] hover:bg-[var(--surface-3)]"
                    >
                      <AppIcon name="plus" size={15} />
                      <span>Adicionar série</span>
                    </button>

                    {block.sets.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setBlocks((prev) =>
                            prev.map((b) =>
                              b.localId !== block.localId
                                ? b
                                : { ...b, sets: b.sets.slice(0, -1) }
                            )
                          );
                        }}
                        className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-1 rounded-full px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-3)]"
                      >
                        <AppIcon name="minus" size={14} />
                        <span>Remover última</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => openPickerForBlock(null)}
              className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-2)] px-4 text-[14px] font-semibold text-[var(--text-primary)]"
            >
              <AppIcon name="plus" size={17} />
              <span>Adicionar exercício</span>
            </button>
          </>
        )}

        {viewMode === "picker" && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5">
              <AppIcon
                name="search"
                size={18}
                className="text-[var(--text-secondary)]"
              />
              <input
                type="search"
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder="Buscar supino, agachamento, ombro..."
                aria-label="Buscar exercício no catálogo"
                className="min-h-[44px] flex-1 bg-transparent text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
              />
              {pickerQuery && (
                <button
                  type="button"
                  aria-label="Limpar busca"
                  onClick={() => setPickerQuery("")}
                  className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center text-[var(--text-secondary)]"
                >
                  <AppIcon name="close" size={16} />
                </button>
              )}
            </div>

            {/* Muscle Group Filter Chips */}
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  setPickerMuscle("");
                }}
                className={`min-h-[44px] shrink-0 cursor-pointer rounded-full border px-3.5 text-[12px] font-semibold transition-colors ${
                  pickerMuscle === ""
                    ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                    : "border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)]"
                }`}
              >
                Todos
              </button>
              {MUSCLE_GROUPS.map((group) => {
                const active = pickerMuscle.toLowerCase() === group.toLowerCase();
                return (
                  <button
                    key={group}
                    type="button"
                    onClick={() => {
                      triggerHaptic("light");
                      setPickerMuscle(active ? "" : group);
                    }}
                    className={`min-h-[44px] shrink-0 cursor-pointer rounded-full border px-3.5 text-[12px] font-semibold capitalize transition-colors ${
                      active
                        ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                        : "border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {group}
                  </button>
                );
              })}
            </div>

            {catalogError && (
              <div
                role="alert"
                className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] text-[var(--status-danger)]"
              >
                {catalogError}
              </div>
            )}

            {/* Virtualized Exercise Catalog List */}
            <div
              ref={pickerScrollRef}
              className="h-[340px] overflow-y-auto rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)]"
            >
              {catalogLoading ? (
                <div className="divide-y divide-[var(--border-hairline)]">
                  <SkeletonRow />
                  <SkeletonRow />
                  <SkeletonRow />
                  <SkeletonRow />
                </div>
              ) : catalogItems.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center p-6 text-center">
                  <p className="text-[14px] font-medium text-[var(--text-secondary)]">
                    Nenhum exercício encontrado para esta busca.
                  </p>
                </div>
              ) : (
                <div
                  className="relative w-full"
                  style={{ height: pickerVirtualizer.getTotalSize() }}
                >
                  {pickerVirtualizer.getVirtualItems().map((virtualRow) => {
                    const item = catalogItems[virtualRow.index];
                    if (!item) return null;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectCatalogExercise(item)}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                        className="flex min-h-[68px] w-full cursor-pointer items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-2.5 text-left transition-colors hover:bg-[var(--surface-3)]"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-semibold text-[var(--text-primary)]">
                            {item.name}
                          </span>
                          <span className="mt-0.5 block text-[12px] capitalize text-[var(--text-secondary)]">
                            {item.muscleGroup} · {item.equipment} ·{" "}
                            {item.defaultRestSeconds}s
                          </span>
                        </div>
                        <AppIcon
                          name="plus"
                          size={18}
                          className="shrink-0 text-[var(--accent-mint-text)]"
                        />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {viewMode === "finish" && (
          <div className="space-y-4">
            <div className="flex flex-col items-center rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)] px-4 py-5 text-center">
              <ApolloMascot state="flex" size={88} moodGlow="mint" />
              <p className="mt-3 text-[16px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                Treino concluído!
              </p>
              <p className="font-lcd mt-0.5 text-[12px] text-[var(--text-secondary)]">
                {formatMmSs(elapsedSeconds)} · {stats.liveVolumeKg.toFixed(0)} kg · {stats.completedWorkingSets} séries válidas
              </p>
            </div>

            {!paired && (
              <GroupedSection>
                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <p className="text-[13px] text-[var(--text-secondary)]">
                    Pareie sua conta no Perfil para registrar o treino no histórico do casal.
                  </p>
                  <Link
                    href="/perfil"
                    className="flex min-h-[44px] shrink-0 items-center rounded-full bg-[var(--surface-3)] px-3.5 text-[13px] font-semibold text-[var(--accent-mint-text)]"
                  >
                    Ir ao Perfil
                  </Link>
                </div>
              </GroupedSection>
            )}

            <GroupedSection title="Resumo do treino">
              <div className="px-4 py-3">
                <label className="block text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
                  Título
                </label>
                <input
                  type="text"
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="mt-1 min-h-[44px] w-full bg-transparent text-[16px] font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                />
              </div>
              <div className="flex items-center justify-between px-4 py-3 text-[14px]">
                <span className="text-[var(--text-secondary)]">Volume válido</span>
                <span className="font-lcd font-bold text-[var(--accent-mint-text)]">
                  {stats.liveVolumeKg.toFixed(0)} kg
                </span>
              </div>
              <div className="flex items-center justify-between px-4 py-3 text-[14px]">
                <span className="text-[var(--text-secondary)]">Séries concluídas</span>
                <span className="font-lcd font-bold text-[var(--text-primary)]">
                  {stats.completedWorkingSets} válidas ({stats.totalCompletedSets} total)
                </span>
              </div>
            </GroupedSection>

            <GroupedSection title="Observações e foto">
              <div className="p-4">
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Como foi a progressão de carga hoje?"
                  aria-label="Notas do treino"
                  className="w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                />
              </div>

              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <label className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)]">
                  <AppIcon name="camera" size={16} />
                  <span>
                    {photoUploading
                      ? "Enviando foto..."
                      : photoUrl
                        ? "Trocar foto"
                        : "Anexar foto"}
                  </span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/avif"
                    onChange={handlePhotoSelected}
                    className="sr-only"
                  />
                </label>

                {photoUrl && (
                  <button
                    type="button"
                    onClick={() => setPhotoUrl(null)}
                    className="min-h-[44px] min-w-[44px] cursor-pointer px-3 text-[13px] font-medium text-[var(--status-danger)]"
                  >
                    Remover foto
                  </button>
                )}
              </div>

              {photoUrl && (
                <div className="px-4 pb-4">
                  <img
                    src={photoUrl}
                    alt="Prévia do treino"
                    loading="lazy"
                    decoding="async"
                    className="max-h-48 w-full rounded-2xl object-cover"
                  />
                </div>
              )}

              <button
                type="button"
                role="switch"
                aria-checked={shareToFeed}
                onClick={() => {
                  triggerHaptic("light");
                  setShareToFeed((prev) => !prev);
                }}
                className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left"
              >
                <div>
                  <span className="block text-[14px] font-semibold text-[var(--text-primary)]">
                    Compartilhar no Tandem
                  </span>
                  <span className="block text-[12px] text-[var(--text-secondary)]">
                    Publica o resumo no feed privado do casal
                  </span>
                </div>
                <span
                  className={`flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors ${
                    shareToFeed
                      ? "justify-end bg-[var(--accent-mint)]"
                      : "justify-start bg-[var(--surface-3)]"
                  }`}
                >
                  <span className="h-5 w-5 rounded-full bg-[var(--surface-1)] shadow-sm" />
                </span>
              </button>
            </GroupedSection>

            <button
              type="button"
              disabled={saving || photoUploading || !paired}
              onClick={handleFinishSubmit}
              className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold disabled:cursor-not-allowed disabled:opacity-50"
            >
              <AppIcon name="checkCircle" filled size={18} />
              <span>{saving ? "Salvando treino..." : "Salvar Treino"}</span>
            </button>
          </div>
        )}
      </div>
    </SpringSheet>
  );
}

