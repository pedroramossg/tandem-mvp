"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  SAMPLE_WORKOUT_TEXT,
  consumeParseSseStream,
} from "@/app/(auth)/onboarding/onboarding-helpers";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, type AppIconName } from "@/components/ui/AppIcon";
import { GroupedRow, GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { StickyHeader } from "@/components/ui/StickyHeader";
import { ActiveWorkoutSheet } from "@/components/workout/ActiveWorkoutSheet";
import {
  parsedWorkoutRoutineSchema,
  type ParsedWorkoutRoutine,
} from "@/lib/ai/schemas";
import {
  showApolloError,
  showApolloSuccess,
  showApolloThinking,
} from "@/lib/feedback-hud";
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

interface PresetTemplate {
  id: string;
  title: string;
  badge: string;
  subtitle: string;
  icon: AppIconName;
  rawText: string;
  routine: ParsedWorkoutRoutine;
}

const WORKOUT_PRESETS: ReadonlyArray<PresetTemplate> = [
  {
    id: "ppl-3d",
    title: "Push / Pull / Legs (3d)",
    badge: "3 dias",
    subtitle: "Empurrar · Puxar · Pernas equilibrado",
    icon: "dumbbell",
    rawText: `Push / Pull / Legs (3d)
Segunda: Push (Peito, Ombro e Tríceps)
• Supino Reto c/ Barra 4x 6-10 (120s)
• Desenvolvimento c/ Halteres 3x 8-12 (90s)
• Elevação Lateral 3x 12-15 (60s)
• Tríceps Pulley 3x 10-12 (60s)
Quarta: Pull (Costas e Bíceps)
• Puxada Frontal 4x 8-12 (90s)
• Remada Curvada 3x 8-10 (90s)
• Face Pull 3x 12-15 (60s)
• Rosca Direta 3x 10-12 (60s)
Sexta: Legs (Pernas e Core)
• Agachamento Livre 4x 6-10 (120s)
• Leg Press 45 3x 10-12 (90s)
• Mesa Flexora 3x 10-12 (90s)
• Panturrilha em Pé 4x 12-15 (60s)`,
    routine: {
      name: "Push / Pull / Legs (3d)",
      days: [
        {
          dayOfWeek: 1,
          label: "Push · Peito, Ombro e Tríceps",
          focusMuscles: ["peito", "ombro", "tríceps"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Supino Reto c/ Barra",
              muscleGroup: "peito",
              targetSets: 4,
              targetReps: "6-10",
              restSeconds: 120,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Desenvolvimento c/ Halteres",
              muscleGroup: "ombro",
              targetSets: 3,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Elevação Lateral",
              muscleGroup: "ombro",
              targetSets: 3,
              targetReps: "12-15",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Tríceps Pulley",
              muscleGroup: "tríceps",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
        {
          dayOfWeek: 3,
          label: "Pull · Costas e Bíceps",
          focusMuscles: ["costas", "bíceps"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Puxada Frontal",
              muscleGroup: "costas",
              targetSets: 4,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Remada Curvada",
              muscleGroup: "costas",
              targetSets: 3,
              targetReps: "8-10",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Face Pull",
              muscleGroup: "ombro",
              targetSets: 3,
              targetReps: "12-15",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Rosca Direta",
              muscleGroup: "bíceps",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
        {
          dayOfWeek: 5,
          label: "Legs · Pernas e Core",
          focusMuscles: ["quadríceps", "posterior", "panturrilha"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Agachamento Livre",
              muscleGroup: "pernas",
              targetSets: 4,
              targetReps: "6-10",
              restSeconds: 120,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Leg Press 45",
              muscleGroup: "pernas",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Mesa Flexora",
              muscleGroup: "posterior",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Panturrilha em Pé",
              muscleGroup: "panturrilha",
              targetSets: 4,
              targetReps: "12-15",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
      ],
    },
  },
  {
    id: "upper-lower-4d",
    title: "Upper / Lower (4d)",
    badge: "4 dias",
    subtitle: "Superiores e inferiores 2× na semana",
    icon: "flex",
    rawText: `Upper / Lower (4d)
Segunda: Upper A
• Supino Inclinado c/ Halteres 4x 8-10 (90s)
• Puxada Aberta 4x 8-12 (90s)
• Desenvolvimento Militar 3x 8-10 (90s)
• Rosca Alternada 3x 10-12 (60s)
Terça: Lower A
• Agachamento Livre 4x 6-10 (120s)
• Stiff c/ Halteres 3x 8-12 (90s)
• Cadeira Extensora 3x 12-15 (60s)
• Panturrilha Sentado 4x 12-15 (60s)
Quinta: Upper B
• Remada Baixa 4x 8-12 (90s)
• Supino Máquina 3x 8-12 (90s)
• Elevação Lateral 4x 12-15 (60s)
• Tríceps Francês 3x 10-12 (60s)
Sexta: Lower B
• Leg Press 45 4x 8-12 (120s)
• Mesa Flexora 4x 10-12 (90s)
• Afundo c/ Halteres 3x 10-12 (90s)
• Prancha Abdominal 3x 45s (45s)`,
    routine: {
      name: "Upper / Lower (4d)",
      days: [
        {
          dayOfWeek: 1,
          label: "Upper A · Força Superiores",
          focusMuscles: ["peito", "costas", "ombro"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Supino Inclinado c/ Halteres",
              muscleGroup: "peito",
              targetSets: 4,
              targetReps: "8-10",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Puxada Aberta",
              muscleGroup: "costas",
              targetSets: 4,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Desenvolvimento Militar",
              muscleGroup: "ombro",
              targetSets: 3,
              targetReps: "8-10",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Rosca Alternada",
              muscleGroup: "bíceps",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
        {
          dayOfWeek: 2,
          label: "Lower A · Força Inferiores",
          focusMuscles: ["quadríceps", "posterior", "panturrilha"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Agachamento Livre",
              muscleGroup: "pernas",
              targetSets: 4,
              targetReps: "6-10",
              restSeconds: 120,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Stiff c/ Halteres",
              muscleGroup: "posterior",
              targetSets: 3,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Cadeira Extensora",
              muscleGroup: "quadríceps",
              targetSets: 3,
              targetReps: "12-15",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Panturrilha Sentado",
              muscleGroup: "panturrilha",
              targetSets: 4,
              targetReps: "12-15",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
        {
          dayOfWeek: 4,
          label: "Upper B · Volume Superiores",
          focusMuscles: ["costas", "peito", "braços"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Remada Baixa",
              muscleGroup: "costas",
              targetSets: 4,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Supino Máquina",
              muscleGroup: "peito",
              targetSets: 3,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Elevação Lateral",
              muscleGroup: "ombro",
              targetSets: 4,
              targetReps: "12-15",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Tríceps Francês",
              muscleGroup: "tríceps",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
        {
          dayOfWeek: 5,
          label: "Lower B · Volume Inferiores",
          focusMuscles: ["pernas", "glúteo", "core"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Leg Press 45",
              muscleGroup: "pernas",
              targetSets: 4,
              targetReps: "8-12",
              restSeconds: 120,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Mesa Flexora",
              muscleGroup: "posterior",
              targetSets: 4,
              targetReps: "10-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Afundo c/ Halteres",
              muscleGroup: "pernas",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Prancha Abdominal",
              muscleGroup: "core",
              targetSets: 3,
              targetReps: "45s",
              restSeconds: 45,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
      ],
    },
  },
  {
    id: "full-body-3d",
    title: "Full Body (3d)",
    badge: "3 dias",
    subtitle: "Corpo todo em sessões objetivas",
    icon: "bolt",
    rawText: `Full Body (3d)
Segunda: Full Body A
• Agachamento Livre 3x 8-10 (120s)
• Supino Reto c/ Halteres 3x 8-12 (90s)
• Puxada Frontal 3x 8-12 (90s)
• Elevação Lateral 3x 12-15 (60s)
Quarta: Full Body B
• Levantamento Terra Romeno 3x 8-10 (120s)
• Desenvolvimento c/ Halteres 3x 8-12 (90s)
• Remada Baixa 3x 10-12 (90s)
• Prancha Abdominal 3x 45s (45s)
Sexta: Full Body C
• Leg Press 45 3x 10-12 (90s)
• Supino Inclinado Máquina 3x 8-12 (90s)
• Remada Unilateral 3x 10-12 (60s)
• Rosca Direta 2x 10-12 (60s)`,
    routine: {
      name: "Full Body (3d)",
      days: [
        {
          dayOfWeek: 1,
          label: "Full Body A",
          focusMuscles: ["pernas", "peito", "costas"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Agachamento Livre",
              muscleGroup: "pernas",
              targetSets: 3,
              targetReps: "8-10",
              restSeconds: 120,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Supino Reto c/ Halteres",
              muscleGroup: "peito",
              targetSets: 3,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Puxada Frontal",
              muscleGroup: "costas",
              targetSets: 3,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Elevação Lateral",
              muscleGroup: "ombro",
              targetSets: 3,
              targetReps: "12-15",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
        {
          dayOfWeek: 3,
          label: "Full Body B",
          focusMuscles: ["posterior", "ombro", "costas"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Levantamento Terra Romeno",
              muscleGroup: "posterior",
              targetSets: 3,
              targetReps: "8-10",
              restSeconds: 120,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Desenvolvimento c/ Halteres",
              muscleGroup: "ombro",
              targetSets: 3,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Remada Baixa",
              muscleGroup: "costas",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Prancha Abdominal",
              muscleGroup: "core",
              targetSets: 3,
              targetReps: "45s",
              restSeconds: 45,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
        {
          dayOfWeek: 5,
          label: "Full Body C",
          focusMuscles: ["pernas", "peito", "braços"],
          mirrorsDayIndex: null,
          exercises: [
            {
              name: "Leg Press 45",
              muscleGroup: "pernas",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Supino Inclinado Máquina",
              muscleGroup: "peito",
              targetSets: 3,
              targetReps: "8-12",
              restSeconds: 90,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Remada Unilateral",
              muscleGroup: "costas",
              targetSets: 3,
              targetReps: "10-12",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
            {
              name: "Rosca Direta",
              muscleGroup: "bíceps",
              targetSets: 2,
              targetReps: "10-12",
              restSeconds: 60,
              isOpenSlot: false,
              notes: null,
            },
          ],
        },
      ],
    },
  },
];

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

  // Expandable exercises accordion per day card
  const [expandedDayIds, setExpandedDayIds] = useState<Record<string, boolean>>(
    {}
  );

  // Active workout sheet
  const [activeSheetOpen, setActiveSheetOpen] = useState(false);
  const [activeDay, setActiveDay] = useState<WorkoutRoutineDay | null>(null);

  // Past session detail sheet
  const [detailSession, setDetailSession] =
    useState<WorkoutSessionRecord | null>(null);

  // Routine Importer SpringSheet state
  const [importSheetOpen, setImportSheetOpen] = useState(false);
  const [workoutRawText, setWorkoutRawText] = useState("");
  const [parsingWorkout, setParsingWorkout] = useState(false);
  const [streamBuffer, setStreamBuffer] = useState("");
  const [parsedWorkout, setParsedWorkout] =
    useState<ParsedWorkoutRoutine | null>(null);
  const [committingWorkout, setCommittingWorkout] = useState(false);
  const committingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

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
    return () => {
      abortRef.current?.abort();
    };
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

  const toggleDayExercises = (dayId: string) => {
    triggerHaptic("light");
    setExpandedDayIds((prev) => ({
      ...prev,
      [dayId]: !prev[dayId],
    }));
  };

  const openImporterSheet = (preset?: PresetTemplate) => {
    triggerHaptic("light");
    abortRef.current?.abort();
    setParsingWorkout(false);
    setStreamBuffer("");
    setErrorBanner(null);
    if (preset) {
      setWorkoutRawText(preset.rawText);
      setParsedWorkout(preset.routine);
    } else {
      setWorkoutRawText(routineData?.routine?.rawText ?? "");
      setParsedWorkout(null);
    }
    setImportSheetOpen(true);
  };

  const handleParseWorkout = async () => {
    const raw = workoutRawText.trim();
    if (!raw) {
      triggerHaptic("error");
      showApolloError("Cole sua ficha de treino antes de analisar.");
      return;
    }

    setErrorBanner(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setParsingWorkout(true);
    setStreamBuffer("");
    setParsedWorkout(null);
    showApolloThinking("Interpretando sua ficha...");

    try {
      await consumeParseSseStream<ParsedWorkoutRoutine>({
        url: "/api/onboarding/parse-workout",
        rawText: raw,
        signal: controller.signal,
        onChunk: (chunk) => setStreamBuffer((prev) => prev + chunk),
        onParsed: (routine) => setParsedWorkout(routine),
        onDone: () => {
          triggerHaptic("confirm");
          showApolloSuccess("Ficha interpretada!", "flex");
        },
      });
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        triggerHaptic("error");
        const msg =
          err instanceof Error
            ? err.message
            : "Erro ao interpretar ficha de treino.";
        setErrorBanner(msg);
        showApolloError(msg);
      }
    } finally {
      setParsingWorkout(false);
    }
  };

  const handleSaveParsedRoutine = async (
    routineToCommit?: ParsedWorkoutRoutine,
    rawTextOverride?: string
  ) => {
    const targetRoutine = routineToCommit ?? parsedWorkout;
    if (!targetRoutine || committingWorkout || committingRef.current) return;

    const check = parsedWorkoutRoutineSchema.safeParse(targetRoutine);
    if (!check.success) {
      triggerHaptic("error");
      showApolloError("Confira os dias de treino antes de salvar.");
      return;
    }

    const rawText = (rawTextOverride ?? workoutRawText).trim();
    committingRef.current = true;
    setCommittingWorkout(true);
    setErrorBanner(null);
    triggerHaptic("light");
    showApolloThinking("Salvando sua rotina...");

    try {
      const res = await fetch("/api/onboarding/commit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workoutRoutine: check.data,
          ...(rawText ? { rawWorkoutText: rawText } : {}),
        }),
      });

      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        triggerHaptic("error");
        const msg = body.error || "Não foi possível salvar a rotina.";
        setErrorBanner(msg);
        showApolloError(msg);
        return;
      }

      setImportSheetOpen(false);
      setParsedWorkout(null);
      triggerHaptic("confirm");
      showApolloSuccess("Treino pronto!", "flex");
      await loadWorkoutData();
    } catch {
      triggerHaptic("error");
      const msg = "Falha de rede ao salvar rotina.";
      setErrorBanner(msg);
      showApolloError(msg);
    } finally {
      committingRef.current = false;
      setCommittingWorkout(false);
    }
  };

  const hasRoutineDays = Boolean(
    routineData?.routine && routineData.routine.days.length > 0
  );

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

        {loading && !routineData ? (
          <div className="space-y-4">
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : !hasRoutineDays ? (
          <>
            {/* Intuitive Unregistered Workout Quick-Start Hub */}
            <motion.section
              initial={prefersReducedMotion ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={
                prefersReducedMotion
                  ? { duration: 0 }
                  : { duration: 0.3, ease: [0.22, 1, 0.36, 1] }
              }
              aria-label="Configuração rápida de treino"
              className="opal-ambient-card space-y-5 p-5"
            >
              <div className="flex flex-col items-center text-center">
                <ApolloMascot state="flex" size={112} moodGlow="mint" />
                <span className="mt-2 rounded-full bg-[var(--accent-mint-soft)] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-mint-text)]">
                  Configuração rápida
                </span>
                <h2 className="mt-2.5 text-[22px] font-bold tracking-[-0.03em] text-[var(--text-primary)]">
                  Monte seu treino em segundos
                </h2>
                <p className="mt-1.5 max-w-sm text-[14px] leading-relaxed text-[var(--text-secondary)]">
                  Cole sua ficha do WhatsApp/PDF, escolha um modelo pronto ou comece um treino livre agora.
                </p>
              </div>

              <div className="space-y-2.5">
                {/* Action 1: AI Routine Importer SpringSheet */}
                <motion.button
                  type="button"
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.98 }}
                  onClick={() => openImporterSheet()}
                  className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold"
                >
                  <AppIcon name="bolt" size={18} />
                  <span>Colar minha ficha com IA</span>
                </motion.button>

                {/* Action 3: Start Free Workout now */}
                <motion.button
                  type="button"
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.98 }}
                  onClick={() => startWorkoutDay(null)}
                  className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-3)] px-5 text-[14px] font-semibold text-[var(--text-primary)]"
                >
                  <AppIcon name="plus" size={17} />
                  <span>Iniciar Treino Livre agora</span>
                </motion.button>
              </div>
            </motion.section>

            {/* Action 2: 3 Preset Quick-Templates */}
            <section className="space-y-2.5" aria-label="Modelos prontos">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                  Ou escolha um modelo pronto
                </h2>
                <span className="text-xs font-medium text-[var(--text-muted)]">
                  1 toque
                </span>
              </div>

              <div className="space-y-2.5">
                {WORKOUT_PRESETS.map((preset, idx) => (
                  <motion.button
                    key={preset.id}
                    type="button"
                    initial={
                      prefersReducedMotion ? false : { opacity: 0, y: 8 }
                    }
                    animate={{ opacity: 1, y: 0 }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : {
                            duration: 0.25,
                            delay: idx * 0.05,
                            ease: [0.22, 1, 0.36, 1],
                          }
                    }
                    whileTap={
                      prefersReducedMotion ? undefined : { scale: 0.98 }
                    }
                    onClick={() => openImporterSheet(preset)}
                    className="opal-ambient-card pressable-touch flex min-h-[68px] w-full cursor-pointer items-center justify-between gap-3 p-4 text-left"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]">
                        <AppIcon name={preset.icon} size={20} />
                      </span>
                      <div className="min-w-0">
                        <span className="block truncate text-[15px] font-bold text-[var(--text-primary)]">
                          {preset.title}
                        </span>
                        <span className="block truncate text-[12px] text-[var(--text-secondary)]">
                          {preset.subtitle}
                        </span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <span className="font-lcd rounded-full bg-[var(--surface-3)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                        {preset.badge}
                      </span>
                      <AppIcon
                        name="chevronRight"
                        size={16}
                        className="text-[var(--text-muted)]"
                      />
                    </div>
                  </motion.button>
                ))}
              </div>
            </section>
          </>
        ) : (
          <>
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

              <motion.button
                type="button"
                whileTap={prefersReducedMotion ? undefined : { scale: 0.98 }}
                onClick={() => startWorkoutDay(null)}
                className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold"
              >
                <AppIcon name="plus" size={18} />
                <span>Iniciar Treino Livre</span>
              </motion.button>
            </section>

            {/* Opal Ambient Rule Weekly Split Cards */}
            <section className="space-y-3" aria-label="Divisão semanal">
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                    Rotina semanal
                  </h2>
                  {routineData?.routine && (
                    <span className="font-lcd text-xs font-medium text-[var(--text-muted)]">
                      <AnimatedNumber
                        value={routineData.routine.days.length}
                      />{" "}
                      dias
                    </span>
                  )}
                </div>

                <motion.button
                  type="button"
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                  onClick={() => openImporterSheet()}
                  className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold text-[var(--accent-mint-text)]"
                >
                  <AppIcon name="edit" size={13} />
                  <span>Trocar ficha</span>
                </motion.button>
              </div>

              {routineData!.routine!.days.map((day, index) => {
                const isTodayDay =
                  day.dayOfWeek !== null &&
                  day.dayOfWeek === routineData!.dayOfWeek;
                const lastVolume = lastVolumeByDayId.get(day.id);
                const isExpanded = Boolean(expandedDayIds[day.id]);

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
                      isTodayDay ? "border-[var(--accent-mint-border)]" : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-[var(--surface-3)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                            {day.dayOfWeek !== null
                              ? (WEEKDAY_FULL_PT[day.dayOfWeek] ?? "Dia")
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
                          <AnimatedNumber value={lastVolume.toFixed(0)} /> kg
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

                    {/* Expandable Exercise List Accordion */}
                    {day.exercises.length > 0 && (
                      <div className="mt-3">
                        <motion.button
                          type="button"
                          aria-expanded={isExpanded}
                          whileTap={
                            prefersReducedMotion ? undefined : { scale: 0.98 }
                          }
                          onClick={() => toggleDayExercises(day.id)}
                          className="flex min-h-[44px] w-full cursor-pointer items-center justify-between gap-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)]/60 px-3.5 text-[13px] font-semibold text-[var(--text-secondary)] transition-colors"
                        >
                          <span>
                            {isExpanded
                              ? "Ocultar exercícios"
                              : `Ver ${day.exercises.length} ${day.exercises.length === 1 ? "exercício" : "exercícios"}`}
                          </span>
                          <motion.span
                            animate={{ rotate: isExpanded ? 90 : 0 }}
                            transition={
                              prefersReducedMotion
                                ? { duration: 0 }
                                : {
                                    type: "spring",
                                    stiffness: 420,
                                    damping: 30,
                                  }
                            }
                            className="inline-flex items-center justify-center text-[var(--text-muted)]"
                          >
                            <AppIcon name="chevronRight" size={16} />
                          </motion.span>
                        </motion.button>

                        <AnimatePresence initial={false}>
                          {isExpanded && (
                            <motion.div
                              initial={
                                prefersReducedMotion
                                  ? false
                                  : { height: 0, opacity: 0 }
                              }
                              animate={{ height: "auto", opacity: 1 }}
                              exit={
                                prefersReducedMotion
                                  ? undefined
                                  : { height: 0, opacity: 0 }
                              }
                              transition={
                                prefersReducedMotion
                                  ? { duration: 0 }
                                  : {
                                      duration: 0.24,
                                      ease: [0.22, 1, 0.36, 1],
                                    }
                              }
                              className="overflow-hidden"
                            >
                              <ul className="mt-2 space-y-1.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)]/45 p-3">
                                {day.exercises.map((ex) => (
                                  <li
                                    key={ex.id}
                                    className="flex items-center justify-between gap-2 text-[13px] text-[var(--text-secondary)]"
                                  >
                                    <span className="truncate font-medium text-[var(--text-primary)]">
                                      {ex.name}
                                      {ex.isOpenSlot ? " (Slot aberto)" : ""}
                                    </span>
                                    <span className="font-lcd shrink-0 text-[12px] text-[var(--text-muted)]">
                                      {ex.targetSets}×{ex.targetReps}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    )}

                    <motion.button
                      type="button"
                      whileTap={
                        prefersReducedMotion ? undefined : { scale: 0.97 }
                      }
                      onClick={() => startWorkoutDay(day)}
                      className="pressable-touch mt-3 flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-4 text-[14px] font-semibold text-[var(--accent-solid-fg)]"
                    >
                      <AppIcon name="dumbbell" size={16} />
                      <span>Iniciar Treino</span>
                    </motion.button>
                  </motion.article>
                );
              })}
            </section>
          </>
        )}

        {/* Recent Sessions */}
        {!loading && (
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
                          <AnimatedNumber
                            value={session.totalVolumeKg.toFixed(0)}
                          />{" "}
                          kg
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
        )}
      </div>

      {/* Routine Importer SpringSheet */}
      <SpringSheet
        open={importSheetOpen}
        onClose={() => {
          abortRef.current?.abort();
          setImportSheetOpen(false);
        }}
        initialDetent="large"
        detents={["medium", "large"]}
        title="Importar ficha de treino"
        subtitle="Cole sua ficha ou confirme um modelo pronto"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <motion.button
              type="button"
              whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
              onClick={() => {
                triggerHaptic("light");
                setWorkoutRawText(SAMPLE_WORKOUT_TEXT);
                setParsedWorkout(null);
              }}
              className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)]"
            >
              <AppIcon name="dumbbell" size={15} />
              <span>Carregar exemplo</span>
            </motion.button>

            <span className="text-[12px] text-[var(--text-muted)]">
              IA organiza dias, séries e descanso
            </span>
          </div>

          <textarea
            rows={7}
            maxLength={16000}
            value={workoutRawText}
            onChange={(e) => {
              setWorkoutRawText(e.target.value);
              if (parsedWorkout) setParsedWorkout(null);
            }}
            placeholder="Ex: Segunda - Peito e Tríceps&#10;Supino Inclinado 3x 8-10 (90s)..."
            aria-label="Texto da ficha de treino"
            className="w-full rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-2)] p-4 text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none focus-visible:outline-none"
          />

          <motion.button
            type="button"
            disabled={parsingWorkout || !workoutRawText.trim()}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.98 }}
            onClick={() => void handleParseWorkout()}
            className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-5 text-[14px] font-semibold text-[var(--accent-solid-fg)] disabled:opacity-50"
          >
            <AppIcon name="bolt" size={17} />
            <span>
              {parsingWorkout
                ? "Analisando com IA..."
                : "Analisar ficha com IA"}
            </span>
          </motion.button>

          {parsingWorkout && (
            <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3">
              <p className="font-lcd max-h-24 overflow-hidden text-xs text-[var(--text-secondary)]">
                {streamBuffer || "Conectando stream..."}
              </p>
            </div>
          )}

          {parsedWorkout && !parsingWorkout && (
            <div className="space-y-3">
              <GroupedSection title={`Prévia · ${parsedWorkout.name}`}>
                {parsedWorkout.days.map((day, idx) => (
                  <GroupedRow
                    key={`preview-day-${idx}`}
                    title={day.label}
                    subtitle={
                      day.exercises.length > 0
                        ? day.exercises.map((e) => e.name).join(" · ")
                        : "Dia espelhado"
                    }
                    trailing={
                      <span className="font-lcd text-[12px] font-semibold text-[var(--accent-mint-text)]">
                        {day.exercises.length} ex
                      </span>
                    }
                  />
                ))}
              </GroupedSection>

              <motion.button
                type="button"
                disabled={committingWorkout}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.98 }}
                onClick={() => void handleSaveParsedRoutine()}
                className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold disabled:opacity-60"
              >
                <AppIcon name="checkCircle" filled size={18} />
                <span>
                  {committingWorkout ? "Salvando..." : "Salvar rotina"}
                </span>
              </motion.button>
            </div>
          )}
        </div>
      </SpringSheet>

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
