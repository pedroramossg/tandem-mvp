"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import SlingSlider from "@/components/pinui/SlingSlider";
import { AppIcon, type AppIconName } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonRow } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import {
  WorkoutCompleteModal,
  type WorkoutCompleteData,
} from "@/components/workout/WorkoutCompleteModal";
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
  CardioWorkoutDetails,
  JiuJitsuWorkoutDetails,
  PreviousExerciseSet,
  WorkoutModality,
  WorkoutRoutineDay,
  WorkoutSessionDetails,
  WorkoutSessionRecord,
} from "@/lib/types/app";
import {
  CARDIO_ACTIVITIES,
  CARDIO_HEART_ZONES,
  JIUJITSU_FOCUS_OPTIONS,
  JIUJITSU_SESSION_TYPES,
  WORKOUT_MODALITIES,
  estimateCardioCalories,
  formatPaceMinPerKm,
  normalizeWorkoutModality,
} from "@/lib/workouts/modalities";
import {
  computeTimerClockView,
  formatClockDisplay,
  readPersistedActiveTimer,
  writePersistedActiveTimer,
  type PersistedActiveTimerState,
} from "@/lib/workouts/active-timer-storage";
import {
  CARDIO_TIMER_PRESETS,
  LiveActivityTimerCard,
} from "./LiveActivityTimerCard";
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
  initialModality?: WorkoutModality;
  initialCardioActivity?: string;
  initialJiuJitsuStyle?: "gi" | "nogi";
  initialJiuJitsuType?: "technique_spar" | "sparring" | "drills" | "open_mat";
  initialJiuJitsuRounds?: number;
  initialJiuJitsuRoundMinutes?: number;
  initialEntryMode?: "live" | "fixed" | "quick";
  initialQuickMinutes?: number;
  freeTitle?: string;
  paired: boolean;
  previousByExercise: Record<string, PreviousExerciseSet[]>;
  previousSession?: WorkoutSessionRecord | null;
  onSaved?: (session: WorkoutSessionRecord) => void;
}

const MODALITY_ICONS: Record<WorkoutModality, AppIconName> = {
  strength: "dumbbell",
  cardio: "activity",
  jiujitsu: "kimono",
};

const RPE_VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
const BJJ_ROUND_MINUTE_OPTIONS = [3, 5, 6, 7, 10] as const;
const BJJ_REST_SECOND_OPTIONS = [30, 60, 90] as const;
const DURATION_PRESET_MINUTES = [30, 45, 60, 75, 90] as const;

function makeUid(): string {
  return safeRandomUuid();
}

function resolveCardioActivity(activityInput?: string) {
  if (!activityInput) return CARDIO_ACTIVITIES[0];
  const needle = activityInput.trim().toLowerCase();
  return (
    CARDIO_ACTIVITIES.find(
      (a) => a.id === needle || a.label.toLowerCase() === needle
    ) ?? CARDIO_ACTIVITIES[0]
  );
}

function getDefaultTitleForModality(params: {
  modality: WorkoutModality;
  day: WorkoutRoutineDay | null;
  freeTitle: string;
  cardioActivityId: string;
  bjjStyle: "gi" | "nogi";
}): string {
  const { modality, day, freeTitle, cardioActivityId, bjjStyle } = params;
  if (modality === "cardio") {
    const act = resolveCardioActivity(cardioActivityId);
    return `Cardio · ${act.label}`;
  }
  if (modality === "jiujitsu") {
    return `Jiu-Jitsu · ${bjjStyle === "nogi" ? "No-Gi" : "Gi"}`;
  }
  return day?.label ?? freeTitle;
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

function RpeSelector({
  value,
  onChange,
  idPrefix,
}: {
  value: number | null;
  onChange: (next: number | null) => void;
  idPrefix: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
          Esforço percebido (RPE)
        </span>
        <span className="font-lcd text-[12px] font-semibold text-[var(--accent-mint-text)]">
          {value ? `RPE ${value}/10` : "Opcional"}
        </span>
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {RPE_VALUES.map((level) => {
          const active = value === level;
          return (
            <button
              key={`${idPrefix}-rpe-${level}`}
              type="button"
              aria-pressed={active}
              onClick={() => {
                triggerHaptic("light");
                onChange(active ? null : level);
              }}
              className={`font-lcd pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center rounded-2xl border text-[13px] font-bold transition-[background-color,border-color,color,transform] active:scale-[0.97] disabled:active:scale-100 ${
                active
                  ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                  : "border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {level}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function DurationSlingCard({
  heading,
  valueLabel,
  minutes,
  sliderKey,
  idPrefix,
  accent = "mint",
  hint = false,
  hintText,
  onSelectPreset,
  onSliderChange,
  onDone,
}: {
  heading: string;
  valueLabel: string;
  minutes: number;
  sliderKey: string;
  idPrefix: string;
  accent?: "mint" | "peach";
  hint?: boolean;
  hintText?: string;
  onSelectPreset: (mins: number) => void;
  onSliderChange: (val: number) => void;
  onDone?: () => void;
}) {
  const clampedDefault = Math.max(5, Math.min(180, minutes || 45));
  const valueClass =
    accent === "peach"
      ? "text-[var(--accent-peach)]"
      : "text-[var(--accent-mint-text)]";
  const activePillClass =
    accent === "peach"
      ? "border-[var(--accent-peach)] bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]"
      : "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]";

  return (
    <div className="opal-ambient-card overflow-visible space-y-3 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
          {heading}
        </span>
        <div className="flex items-center gap-2">
          <span className={`font-lcd text-[12px] font-bold ${valueClass}`}>
            {valueLabel}
          </span>
          {onDone && (
            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                onDone();
              }}
              className="inline-flex min-h-[44px] cursor-pointer items-center rounded-full px-2.5 text-[12px] font-semibold text-[var(--accent-mint-text)]"
            >
              Concluir
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-5 gap-1.5">
        {DURATION_PRESET_MINUTES.map((mins) => {
          const active = minutes === mins;
          return (
            <button
              key={`${idPrefix}-${mins}`}
              type="button"
              aria-pressed={active}
              onClick={() => {
                triggerHaptic("light");
                onSelectPreset(mins);
              }}
              className={`font-lcd pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center rounded-2xl border text-[12px] font-bold transition-[background-color,border-color,color,transform] active:scale-[0.97] ${
                active
                  ? activePillClass
                  : "border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {mins}m
            </button>
          );
        })}
      </div>

      <SlingSlider
        key={sliderKey}
        label="Duração do treino"
        unit="min"
        min={5}
        max={180}
        defaultValue={clampedDefault}
        hint={hint}
        hintText={hintText}
        onChange={onSliderChange}
      />
    </div>
  );
}

export function ActiveWorkoutSheet({
  open,
  onClose,
  day,
  initialModality,
  initialCardioActivity,
  initialJiuJitsuStyle,
  initialJiuJitsuType,
  initialJiuJitsuRounds,
  initialJiuJitsuRoundMinutes,
  initialEntryMode,
  initialQuickMinutes,
  freeTitle = "Treino Livre",
  paired,
  previousByExercise,
  previousSession = null,
  onSaved,
}: ActiveWorkoutSheetProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());

  const [modality, setModality] = useState<WorkoutModality>(() =>
    normalizeWorkoutModality(initialModality ?? "strength")
  );
  const [entryMode, setEntryMode] = useState<"live" | "fixed" | "quick">(
    initialEntryMode === "quick"
      ? "quick"
      : initialEntryMode === "fixed"
        ? "fixed"
        : "live"
  );
  const [title, setTitle] = useState(day?.label ?? freeTitle);
  const [titleCustomized, setTitleCustomized] = useState(false);

  const [blocks, setBlocks] = useState<ActiveExerciseBlock[]>([]);
  const [startedAtIso, setStartedAtIso] = useState(() => new Date().toISOString());

  // Wall-clock accurate background timer state
  const [timerRunning, setTimerRunning] = useState(false);
  const [timerAnchorMs, setTimerAnchorMs] = useState<number | null>(null);
  const [timerAccumulatedMs, setTimerAccumulatedMs] = useState(0);
  const [timerTargetSeconds, setTimerTargetSeconds] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Fixed-duration ("Treino fixo") state
  const [fixedMinutesInput, setFixedMinutesInput] = useState("45");
  const [fixedDurationEditorOpen, setFixedDurationEditorOpen] = useState(false);
  const [fixedSliderSyncKey, setFixedSliderSyncKey] = useState(0);

  // Quick-log ("Já treinei (Esqueci de ligar)") state
  const [quickMinutesInput, setQuickMinutesInput] = useState("45");
  const [quickMinutesCustomized, setQuickMinutesCustomized] = useState(false);
  const [quickSliderSyncKey, setQuickSliderSyncKey] = useState(0);
  const [quickBjjRounds, setQuickBjjRounds] = useState(5);
  const [quickBjjRoundsCustomized, setQuickBjjRoundsCustomized] = useState(false);

  // Strength rest timer state
  const [restRemaining, setRestRemaining] = useState(0);
  const [restTotal, setRestTotal] = useState(90);
  const [restActive, setRestActive] = useState(false);
  const [restExerciseLabel, setRestExerciseLabel] = useState<string | undefined>();

  // Cardio state
  const [cardioActivityId, setCardioActivityId] = useState<string>(
    () => resolveCardioActivity(initialCardioActivity).id
  );
  const [showCardioPicker, setShowCardioPicker] = useState(false);
  const [showCardioMetrics, setShowCardioMetrics] = useState(false);
  const [cardioUseManualDuration, setCardioUseManualDuration] = useState(false);
  const [cardioManualMinutesInput, setCardioManualMinutesInput] = useState("30");
  const [cardioDistanceInput, setCardioDistanceInput] = useState("");
  const [cardioCaloriesInput, setCardioCaloriesInput] = useState("");
  const [cardioCaloriesManual, setCardioCaloriesManual] = useState(false);
  const [cardioZone, setCardioZone] = useState<
    CardioWorkoutDetails["avgHeartRateZone"]
  >(null);
  const [cardioRpe, setCardioRpe] = useState<number | null>(null);
  const [cardioInclineOrLevel, setCardioInclineOrLevel] = useState("");

  // Jiu-Jitsu state
  const [bjjStyle, setBjjStyle] = useState<"gi" | "nogi">(
    initialJiuJitsuStyle ?? "gi"
  );
  const [bjjSessionType, setBjjSessionType] = useState<
    NonNullable<JiuJitsuWorkoutDetails["sessionType"]>
  >(initialJiuJitsuType ?? "technique_spar");
  const [bjjRoundsTarget, setBjjRoundsTarget] = useState<number>(
    Math.max(1, Math.min(12, initialJiuJitsuRounds ?? 5))
  );
  const [bjjRoundMinutes, setBjjRoundMinutes] = useState<number>(
    initialJiuJitsuRoundMinutes ?? 5
  );
  const [bjjRestSeconds, setBjjRestSeconds] = useState<number>(60);
  const [bjjTimerPhase, setBjjTimerPhase] = useState<"combat" | "rest">("combat");
  const [bjjTimerRunning, setBjjTimerRunning] = useState(false);
  const [bjjCurrentRound, setBjjCurrentRound] = useState(1);
  const [bjjPhaseRemaining, setBjjPhaseRemaining] = useState(
    (initialJiuJitsuRoundMinutes ?? 5) * 60
  );
  const [bjjRoundsCompleted, setBjjRoundsCompleted] = useState(0);
  const [bjjSubmissions, setBjjSubmissions] = useState(0);
  const [bjjFocuses, setBjjFocuses] = useState<string[]>([]);
  const [bjjRpe, setBjjRpe] = useState<number | null>(null);
  const [showBjjConfig, setShowBjjConfig] = useState(false);
  const [showBjjDetails, setShowBjjDetails] = useState(false);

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
  const [completeData, setCompleteData] = useState<WorkoutCompleteData | null>(
    null
  );
  const savingRef = useRef(false);

  const pickerScrollRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);
  const bjjLastTickMsRef = useRef<number | null>(null);
  const prevTargetReachedRef = useRef(false);
  const previousByExerciseRef = useRef(previousByExercise);
  previousByExerciseRef.current = previousByExercise;

  const timerView = useMemo(
    () =>
      computeTimerClockView(
        {
          running: timerRunning,
          anchorStartedMs: timerAnchorMs,
          accumulatedMs: timerAccumulatedMs,
          targetSeconds: timerTargetSeconds,
        },
        nowMs
      ),
    [timerRunning, timerAnchorMs, timerAccumulatedMs, timerTargetSeconds, nowMs]
  );
  const elapsedSeconds = timerView.elapsedSeconds;

  const persistTimerSnapshot = (
    overrides?: Partial<PersistedActiveTimerState>
  ) => {
    writePersistedActiveTimer({
      modality,
      cardioActivityId,
      bjjStyle,
      startedAtIso,
      running: timerRunning,
      anchorStartedMs: timerAnchorMs,
      accumulatedMs: timerAccumulatedMs,
      targetSeconds: timerTargetSeconds,
      ...overrides,
    });
  };

  // Initialize workout state only when the sheet opens (false -> true)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      bjjLastTickMsRef.current = null;
      return;
    }
    if (wasOpenRef.current) {
      return;
    }
    wasOpenRef.current = true;

    const resolvedEntryMode: "live" | "fixed" | "quick" =
      initialEntryMode === "quick"
        ? "quick"
        : initialEntryMode === "fixed"
          ? "fixed"
          : "live";
    const requestedModality: WorkoutModality =
      day && !initialModality
        ? "strength"
        : normalizeWorkoutModality(initialModality ?? "strength");

    const persisted =
      !day && resolvedEntryMode === "live"
        ? readPersistedActiveTimer()
        : null;
    const canRestorePersisted = Boolean(
      persisted &&
        (!initialModality || persisted.modality === requestedModality)
    );

    const startModality: WorkoutModality =
      canRestorePersisted && persisted ? persisted.modality : requestedModality;

    const resolvedActivity = resolveCardioActivity(
      canRestorePersisted && persisted
        ? persisted.cardioActivityId
        : initialCardioActivity
    );
    const resolvedStyle: "gi" | "nogi" =
      canRestorePersisted && persisted
        ? persisted.bjjStyle
        : (initialJiuJitsuStyle ?? "gi");
    const resolvedType: NonNullable<JiuJitsuWorkoutDetails["sessionType"]> =
      initialJiuJitsuType ?? "technique_spar";
    const resolvedRounds = Math.max(1, Math.min(12, initialJiuJitsuRounds ?? 5));
    const resolvedRoundMinutes = initialJiuJitsuRoundMinutes ?? 5;

    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    setEntryMode(resolvedEntryMode);
    setModality(startModality);
    setTitle(
      !day && freeTitle !== "Treino Livre" && !initialModality && !canRestorePersisted
        ? freeTitle
        : getDefaultTitleForModality({
            modality: startModality,
            day,
            freeTitle,
            cardioActivityId: resolvedActivity.id,
            bjjStyle: resolvedStyle,
          })
    );
    setTitleCustomized(
      !day && freeTitle !== "Treino Livre" && !initialModality && !canRestorePersisted
    );

    setBlocks(buildInitialExercises(day, previousByExerciseRef.current));
    setNowMs(now);

    if (canRestorePersisted && persisted) {
      setStartedAtIso(persisted.startedAtIso);
      setTimerRunning(persisted.running);
      setTimerAnchorMs(persisted.anchorStartedMs);
      setTimerAccumulatedMs(persisted.accumulatedMs);
      setTimerTargetSeconds(persisted.targetSeconds);
      prevTargetReachedRef.current =
        persisted.targetSeconds > 0 &&
        computeTimerClockView(persisted, now).isTargetReached;
    } else if (resolvedEntryMode === "quick" || resolvedEntryMode === "fixed") {
      setStartedAtIso(nowIso);
      setTimerRunning(false);
      setTimerAnchorMs(null);
      setTimerAccumulatedMs(0);
      setTimerTargetSeconds(0);
      prevTargetReachedRef.current = false;
    } else {
      const shouldStartRunning =
        startModality === "cardio" ||
        startModality === "strength" ||
        startModality === "jiujitsu";
      const freshState: PersistedActiveTimerState = {
        modality: startModality,
        cardioActivityId: resolvedActivity.id,
        bjjStyle: resolvedStyle,
        startedAtIso: nowIso,
        running: shouldStartRunning,
        anchorStartedMs: shouldStartRunning ? now : null,
        accumulatedMs: 0,
        targetSeconds: 0,
      };
      setStartedAtIso(nowIso);
      setTimerRunning(freshState.running);
      setTimerAnchorMs(freshState.anchorStartedMs);
      setTimerAccumulatedMs(0);
      setTimerTargetSeconds(0);
      prevTargetReachedRef.current = false;

      if (!day && (startModality === "cardio" || startModality === "jiujitsu")) {
        writePersistedActiveTimer(freshState);
      }
    }

    const defaultQuickMins =
      initialQuickMinutes ?? (startModality === "jiujitsu" ? 60 : 45);
    setQuickMinutesInput(String(defaultQuickMins));
    setQuickMinutesCustomized(initialQuickMinutes !== undefined);
    setQuickSliderSyncKey((k) => k + 1);
    setQuickBjjRounds(Math.max(0, Math.round(defaultQuickMins / 12)));
    setQuickBjjRoundsCustomized(false);

    const defaultFixedMins =
      initialQuickMinutes !== undefined
        ? Math.max(1, Math.min(720, initialQuickMinutes))
        : 45;
    setFixedMinutesInput(String(defaultFixedMins));
    setFixedDurationEditorOpen(false);
    setFixedSliderSyncKey((k) => k + 1);

    setRestActive(false);
    setRestRemaining(0);

    // Cardio reset
    setCardioActivityId(resolvedActivity.id);
    setShowCardioPicker(false);
    setShowCardioMetrics(false);
    setCardioUseManualDuration(false);
    setCardioManualMinutesInput("30");
    setCardioDistanceInput("");
    setCardioCaloriesInput("");
    setCardioCaloriesManual(false);
    setCardioZone(null);
    setCardioRpe(null);
    setCardioInclineOrLevel("");

    // Jiu-Jitsu reset
    setBjjStyle(resolvedStyle);
    setBjjSessionType(resolvedType);
    setBjjRoundsTarget(resolvedRounds);
    setBjjRoundMinutes(resolvedRoundMinutes);
    setBjjRestSeconds(60);
    setBjjTimerPhase("combat");
    setBjjTimerRunning(false);
    bjjLastTickMsRef.current = null;
    setBjjCurrentRound(1);
    setBjjPhaseRemaining(resolvedRoundMinutes * 60);
    setBjjRoundsCompleted(0);
    setBjjSubmissions(0);
    setBjjFocuses([]);
    setBjjRpe(null);
    setShowBjjConfig(false);
    setShowBjjDetails(false);

    setViewMode("active");
    setPickerTargetBlockId(null);
    setPickerQuery("");
    setDebouncedPickerQuery("");
    setPickerMuscle("");
    setNotes("");
    setShareToFeed(paired);
    setPhotoUrl(null);
    setErrorBanner(null);
  }, [
    open,
    day,
    freeTitle,
    paired,
    initialModality,
    initialCardioActivity,
    initialJiuJitsuStyle,
    initialJiuJitsuType,
    initialJiuJitsuRounds,
    initialJiuJitsuRoundMinutes,
    initialEntryMode,
    initialQuickMinutes,
  ]);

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

  // Wall-clock accurate 500ms tick + immediate visibilitychange/focus sync
  useEffect(() => {
    if (!open || !timerRunning) return;
    const syncNow = () => {
      setNowMs(Date.now());
    };
    syncNow();
    const intervalId = window.setInterval(syncNow, 500);
    window.addEventListener("visibilitychange", syncNow);
    window.addEventListener("focus", syncNow);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("visibilitychange", syncNow);
      window.removeEventListener("focus", syncNow);
    };
  }, [open, timerRunning]);

  // Haptic alert once when countdown target is reached
  useEffect(() => {
    if (
      timerView.isTargetReached &&
      !prevTargetReachedRef.current &&
      timerRunning
    ) {
      triggerHaptic("confirm");
    }
    prevTargetReachedRef.current = timerView.isTargetReached;
  }, [timerView.isTargetReached, timerRunning]);

  // Strength rest countdown timer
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

  // Wall-clock accurate Jiu-Jitsu Tatame Round Timer
  useEffect(() => {
    if (!open || modality !== "jiujitsu" || !bjjTimerRunning) {
      bjjLastTickMsRef.current = null;
      return;
    }

    if (bjjLastTickMsRef.current === null) {
      bjjLastTickMsRef.current = Date.now();
    }

    const syncBjjTimer = () => {
      const now = Date.now();
      const last = bjjLastTickMsRef.current ?? now;
      const deltaSeconds = Math.floor((now - last) / 1000);
      if (deltaSeconds < 1) return;

      bjjLastTickMsRef.current = last + deltaSeconds * 1000;

      let remainingDelta = deltaSeconds;
      let phase = bjjTimerPhase;
      let rem = bjjPhaseRemaining;
      let round = bjjCurrentRound;
      let completedInc = 0;
      let crossedPhase = false;

      while (remainingDelta > 0) {
        if (remainingDelta < rem) {
          rem -= remainingDelta;
          remainingDelta = 0;
        } else {
          remainingDelta -= rem;
          crossedPhase = true;
          if (phase === "combat") {
            completedInc += 1;
            if (bjjRestSeconds > 0) {
              phase = "rest";
              rem = bjjRestSeconds;
            } else {
              round += 1;
              rem = bjjRoundMinutes * 60;
            }
          } else {
            phase = "combat";
            round += 1;
            rem = bjjRoundMinutes * 60;
          }
        }
      }

      if (crossedPhase) {
        triggerHaptic("confirm");
      }
      if (completedInc > 0) {
        setBjjRoundsCompleted((prev) => prev + completedInc);
      }
      if (phase !== bjjTimerPhase) {
        setBjjTimerPhase(phase);
      }
      if (round !== bjjCurrentRound) {
        setBjjCurrentRound(round);
      }
      setBjjPhaseRemaining(rem);
    };

    const intervalId = window.setInterval(syncBjjTimer, 500);
    window.addEventListener("visibilitychange", syncBjjTimer);
    window.addEventListener("focus", syncBjjTimer);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("visibilitychange", syncBjjTimer);
      window.removeEventListener("focus", syncBjjTimer);
    };
  }, [
    open,
    modality,
    bjjTimerRunning,
    bjjPhaseRemaining,
    bjjTimerPhase,
    bjjCurrentRound,
    bjjRestSeconds,
    bjjRoundMinutes,
  ]);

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

  // Strength computed telemetry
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

  // Cardio derived telemetry
  const selectedCardioActivity = useMemo(
    () => resolveCardioActivity(cardioActivityId),
    [cardioActivityId]
  );

  const fixedMinutes = useMemo(() => {
    const parsed = Number.parseInt(fixedMinutesInput, 10);
    if (!Number.isFinite(parsed)) return 45;
    return Math.max(1, Math.min(720, parsed));
  }, [fixedMinutesInput]);

  const activeDurationSeconds =
    entryMode === "fixed" ? fixedMinutes * 60 : elapsedSeconds;

  const effectiveCardioSeconds = useMemo(() => {
    if (entryMode === "fixed") return fixedMinutes * 60;
    if (!cardioUseManualDuration) return elapsedSeconds;
    const mins = Number.parseInt(cardioManualMinutesInput, 10);
    if (!Number.isFinite(mins) || mins <= 0) return 0;
    return Math.min(720, mins) * 60;
  }, [
    entryMode,
    fixedMinutes,
    cardioUseManualDuration,
    cardioManualMinutesInput,
    elapsedSeconds,
  ]);

  const effectiveCardioMinutes = Math.max(
    1,
    Math.round(effectiveCardioSeconds / 60)
  );

  const cardioDistanceNum = useMemo(() => {
    const parsed = Number.parseFloat(cardioDistanceInput.replace(",", "."));
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    return Math.min(300, Math.round(parsed * 100) / 100);
  }, [cardioDistanceInput]);

  const cardioPaceLabel = useMemo(
    () => formatPaceMinPerKm(effectiveCardioSeconds, cardioDistanceNum),
    [effectiveCardioSeconds, cardioDistanceNum]
  );

  const estimatedCardioKcal = useMemo(
    () =>
      estimateCardioCalories(
        selectedCardioActivity.id,
        effectiveCardioMinutes,
        cardioRpe
      ),
    [selectedCardioActivity.id, effectiveCardioMinutes, cardioRpe]
  );

  const effectiveCardioCalories = useMemo(() => {
    if (cardioCaloriesManual) {
      const parsed = Number.parseInt(cardioCaloriesInput, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.min(9999, parsed);
      }
    }
    return estimatedCardioKcal;
  }, [cardioCaloriesManual, cardioCaloriesInput, estimatedCardioKcal]);

  // Jiu-Jitsu derived labels
  const selectedBjjTypeLabel = useMemo(
    () =>
      JIUJITSU_SESSION_TYPES.find((t) => t.id === bjjSessionType)?.label ??
      "Técnica + Rola",
    [bjjSessionType]
  );

  const bjjPhaseTotalSeconds =
    bjjTimerPhase === "combat" ? bjjRoundMinutes * 60 : bjjRestSeconds;
  const bjjPhaseFraction =
    bjjPhaseTotalSeconds > 0
      ? Math.max(0, Math.min(1, bjjPhaseRemaining / bjjPhaseTotalSeconds))
      : 0;

  const quickMinutes = useMemo(() => {
    const parsed = Number.parseInt(quickMinutesInput, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    return Math.min(720, parsed);
  }, [quickMinutesInput]);

  const quickEstimatedKcal = useMemo(
    () =>
      estimateCardioCalories(
        selectedCardioActivity.id,
        Math.max(1, quickMinutes || 1),
        cardioRpe
      ),
    [selectedCardioActivity.id, quickMinutes, cardioRpe]
  );

  const handleSelectModality = (nextModality: WorkoutModality) => {
    if (nextModality === modality) return;
    triggerHaptic("light");
    setErrorBanner(null);
    setModality(nextModality);
    if (nextModality === "strength" && day && entryMode === "quick") {
      setEntryMode("live");
    }
    if (!titleCustomized) {
      setTitle(
        getDefaultTitleForModality({
          modality: nextModality,
          day,
          freeTitle,
          cardioActivityId,
          bjjStyle,
        })
      );
    }

    if (!quickMinutesCustomized) {
      const nextDefaultMins = nextModality === "jiujitsu" ? 60 : 45;
      setQuickMinutesInput(String(nextDefaultMins));
      setQuickSliderSyncKey((k) => k + 1);
      if (!quickBjjRoundsCustomized) {
        setQuickBjjRounds(Math.max(0, Math.round(nextDefaultMins / 12)));
      }
    }

    if (entryMode === "live") {
      if (
        nextModality === "cardio" &&
        !timerRunning &&
        timerAccumulatedMs === 0
      ) {
        const now = Date.now();
        setTimerRunning(true);
        setTimerAnchorMs(now);
        setNowMs(now);
        persistTimerSnapshot({
          modality: nextModality,
          running: true,
          anchorStartedMs: now,
        });
      } else if (nextModality === "cardio" || nextModality === "jiujitsu") {
        persistTimerSnapshot({ modality: nextModality });
      }
    }
  };

  const handleSelectEntryMode = (nextMode: "live" | "fixed" | "quick") => {
    if (nextMode === entryMode) return;
    triggerHaptic("light");
    setErrorBanner(null);
    setEntryMode(nextMode);
    if (nextMode === "quick" || nextMode === "fixed") {
      if (timerRunning) {
        const now = Date.now();
        const activeDelta =
          timerAnchorMs !== null ? Math.max(0, now - timerAnchorMs) : 0;
        const nextAccumulated = timerAccumulatedMs + activeDelta;
        setTimerRunning(false);
        setTimerAnchorMs(null);
        setTimerAccumulatedMs(nextAccumulated);
        setNowMs(now);
        persistTimerSnapshot({
          running: false,
          anchorStartedMs: null,
          accumulatedMs: nextAccumulated,
        });
      } else {
        setTimerRunning(false);
      }
      setBjjTimerRunning(false);
    } else if (
      (modality === "cardio" || modality === "jiujitsu") &&
      !timerRunning &&
      timerAccumulatedMs === 0
    ) {
      const now = Date.now();
      setTimerRunning(true);
      setTimerAnchorMs(now);
      setNowMs(now);
      persistTimerSnapshot({
        running: true,
        anchorStartedMs: now,
      });
    }
  };

  const handleToggleTimerRun = () => {
    const now = Date.now();
    if (timerRunning) {
      const activeDelta =
        timerAnchorMs !== null ? Math.max(0, now - timerAnchorMs) : 0;
      const nextAccumulated = timerAccumulatedMs + activeDelta;
      setTimerRunning(false);
      setTimerAnchorMs(null);
      setTimerAccumulatedMs(nextAccumulated);
      setNowMs(now);
      persistTimerSnapshot({
        running: false,
        anchorStartedMs: null,
        accumulatedMs: nextAccumulated,
      });
    } else {
      setTimerRunning(true);
      setTimerAnchorMs(now);
      setNowMs(now);
      persistTimerSnapshot({
        running: true,
        anchorStartedMs: now,
      });
    }
  };

  const handleSelectTimerTarget = (nextTargetSeconds: number) => {
    setTimerTargetSeconds(nextTargetSeconds);
    persistTimerSnapshot({ targetSeconds: nextTargetSeconds });
  };

  const handleResetTimer = () => {
    const now = Date.now();
    setTimerRunning(false);
    setTimerAnchorMs(null);
    setTimerAccumulatedMs(0);
    setNowMs(now);
    setStartedAtIso(new Date(now).toISOString());
    prevTargetReachedRef.current = false;
    writePersistedActiveTimer(null);
  };

  const handleTimerFinishClick = () => {
    const now = Date.now();
    if (timerRunning) {
      const activeDelta =
        timerAnchorMs !== null ? Math.max(0, now - timerAnchorMs) : 0;
      const nextAccumulated = timerAccumulatedMs + activeDelta;
      setTimerRunning(false);
      setTimerAnchorMs(null);
      setTimerAccumulatedMs(nextAccumulated);
      setNowMs(now);
      persistTimerSnapshot({
        running: false,
        anchorStartedMs: null,
        accumulatedMs: nextAccumulated,
      });
    }
    setBjjTimerRunning(false);
    setErrorBanner(null);
    setViewMode("finish");
  };

  const handleSelectCardioActivity = (actId: string) => {
    triggerHaptic("light");
    const resolved = resolveCardioActivity(actId);
    setCardioActivityId(resolved.id);
    if (!titleCustomized) {
      setTitle(`Cardio · ${resolved.label}`);
    }
    if (entryMode === "live") {
      persistTimerSnapshot({ cardioActivityId: resolved.id });
    }
  };

  const handleSelectBjjStyle = (style: "gi" | "nogi") => {
    triggerHaptic("light");
    setBjjStyle(style);
    if (!titleCustomized) {
      setTitle(`Jiu-Jitsu · ${style === "nogi" ? "No-Gi" : "Gi"}`);
    }
    if (entryMode === "live") {
      persistTimerSnapshot({ bjjStyle: style });
    }
  };

  const handleAdjustCardioManualMinutes = (deltaMinutes: number) => {
    triggerHaptic("light");
    const baseMins = cardioUseManualDuration
      ? Number.parseInt(cardioManualMinutesInput, 10) || 0
      : Math.max(1, Math.round(elapsedSeconds / 60));
    const nextMins = Math.max(1, Math.min(720, baseMins + deltaMinutes));
    setCardioUseManualDuration(true);
    setCardioManualMinutesInput(String(nextMins));
  };

  const handleAdjustCardioDistance = (deltaKm: number) => {
    triggerHaptic("light");
    const nextKm = Math.max(
      0,
      Math.min(300, Math.round((cardioDistanceNum + deltaKm) * 10) / 10)
    );
    setCardioDistanceInput(nextKm === 0 ? "" : String(nextKm));
  };

  const handleToggleBjjTimerRun = () => {
    triggerHaptic("light");
    const nextRunning = !bjjTimerRunning;
    bjjLastTickMsRef.current = nextRunning ? Date.now() : null;
    setBjjTimerRunning(nextRunning);

    if (nextRunning && !timerRunning) {
      const now = Date.now();
      setTimerRunning(true);
      setTimerAnchorMs(now);
      setNowMs(now);
      persistTimerSnapshot({
        modality: "jiujitsu",
        running: true,
        anchorStartedMs: now,
      });
    }
  };

  const handleAdvanceBjjPhase = () => {
    triggerHaptic("confirm");
    if (bjjTimerRunning) {
      bjjLastTickMsRef.current = Date.now();
    }
    if (bjjTimerPhase === "combat") {
      setBjjRoundsCompleted((prev) => prev + 1);
      if (bjjRestSeconds > 0) {
        setBjjTimerPhase("rest");
        setBjjPhaseRemaining(bjjRestSeconds);
      } else {
        setBjjCurrentRound((prev) => prev + 1);
        setBjjPhaseRemaining(bjjRoundMinutes * 60);
      }
    } else {
      setBjjTimerPhase("combat");
      setBjjCurrentRound((prev) => prev + 1);
      setBjjPhaseRemaining(bjjRoundMinutes * 60);
    }
  };

  const handleResetBjjTimer = () => {
    triggerHaptic("light");
    bjjLastTickMsRef.current = null;
    setBjjTimerRunning(false);
    setBjjTimerPhase("combat");
    setBjjCurrentRound(1);
    setBjjPhaseRemaining(bjjRoundMinutes * 60);
  };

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

  interface WorkoutSaveApiResponse {
    error?: string;
    session?: WorkoutSessionRecord;
    sets?: WorkoutSessionRecord["sets"];
    streak?: {
      advanced?: boolean;
      currentStreak?: number;
      coupleStreak?: number;
      coupleAdvanced?: boolean;
      earnedFreezeToken?: boolean;
    } | null;
  }

  const finalizeWorkoutSave = (
    payload: {
      session: WorkoutSessionRecord;
      sets?: WorkoutSessionRecord["sets"];
      streak?: WorkoutSaveApiResponse["streak"];
    },
    details: WorkoutSessionDetails,
    successMessages: Record<WorkoutModality, string>
  ) => {
    writePersistedActiveTimer(null);
    setTimerRunning(false);
    setTimerAnchorMs(null);
    setTimerAccumulatedMs(0);
    setBjjTimerRunning(false);
    triggerHaptic("confirm");
    showApolloSuccess(successMessages[modality], "flex");

    const savedSession: WorkoutSessionRecord = {
      ...payload.session,
      modality: payload.session.modality ?? modality,
      details: payload.session.details ?? details,
      sets: payload.sets ?? [],
    };

    onSaved?.(savedSession);
    onClose();
    setCompleteData({
      session: savedSession,
      previousSession: previousSession ?? null,
      sharedToFeed: Boolean(shareToFeed),
      streakAdvanced: Boolean(payload.streak?.advanced),
      newStreak: payload.streak?.currentStreak ?? 0,
      coupleStreak: payload.streak?.coupleStreak ?? 0,
      coupleAdvanced: Boolean(payload.streak?.coupleAdvanced),
      earnedFreezeToken: Boolean(payload.streak?.earnedFreezeToken),
    });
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

    if (modality === "strength") {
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
    }

    if (!paired) {
      triggerHaptic("error");
      setErrorBanner("Conecte seu par no Perfil para salvar treinos.");
      return;
    }

    const details: WorkoutSessionDetails =
      modality === "cardio"
        ? ({
            activity: selectedCardioActivity.label,
            distanceKm:
              cardioDistanceNum > 0 ? cardioDistanceNum : null,
            caloriesKcal:
              effectiveCardioCalories > 0 ? effectiveCardioCalories : null,
            avgHeartRateZone: cardioZone ?? null,
            inclineOrLevel: cardioInclineOrLevel.trim().slice(0, 40) || null,
            rpe: cardioRpe,
          } satisfies CardioWorkoutDetails)
        : modality === "jiujitsu"
          ? ({
              style: bjjStyle,
              sessionType: bjjSessionType,
              focus: bjjFocuses.length > 0 ? bjjFocuses.join(" · ") : null,
              rounds: bjjRoundsCompleted,
              roundMinutes: bjjRoundMinutes,
              restMinutes: Math.round((bjjRestSeconds / 60) * 100) / 100,
              submissions: bjjSubmissions,
              rpe: bjjRpe,
            } satisfies JiuJitsuWorkoutDetails)
          : {};

    const nowFinishMs = Date.now();
    const finalDurationSeconds =
      entryMode === "fixed"
        ? Math.max(60, Math.min(43_200, Math.round(fixedMinutes * 60)))
        : Math.min(
            43_200,
            modality === "cardio" ? effectiveCardioSeconds : elapsedSeconds
          );
    const resolvedStartedAt =
      entryMode === "fixed"
        ? new Date(nowFinishMs - finalDurationSeconds * 1000).toISOString()
        : startedAtIso;
    const resolvedFinishedAt = new Date(nowFinishMs).toISOString();

    const fallbackTitle = getDefaultTitleForModality({
      modality,
      day,
      freeTitle,
      cardioActivityId,
      bjjStyle,
    });

    savingRef.current = true;
    setSaving(true);
    triggerHaptic("light");
    showApolloThinking("Salvando treino...");

    try {
      const res = await fetch("/api/workouts/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dayId: modality === "strength" ? (day?.id ?? null) : null,
          modality,
          details,
          title: title.trim() || fallbackTitle,
          startedAt: resolvedStartedAt,
          finishedAt: resolvedFinishedAt,
          durationSeconds: finalDurationSeconds,
          photoUrl,
          notes: notes.trim() || null,
          shareToFeed,
          sets: payloadSets,
        }),
      });

      const body = (await res
        .json()
        .catch(() => ({}))) as WorkoutSaveApiResponse;

      if (!res.ok || !body.session) {
        triggerHaptic("error");
        const msg = body.error || "Não foi possível salvar o treino.";
        setErrorBanner(msg);
        showApolloError(msg);
        return;
      }

      finalizeWorkoutSave(
        { session: body.session, sets: body.sets, streak: body.streak },
        details,
        {
          cardio: "Cardio pago! +Streak!",
          jiujitsu: "Oss! Treino salvo! +Streak!",
          strength: "Treino pago! +Streak!",
        }
      );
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

  const handleQuickSubmit = async () => {
    if (saving || savingRef.current) return;
    setErrorBanner(null);

    if (quickMinutes < 1) {
      triggerHaptic("error");
      setErrorBanner("Informe a duração do treino em minutos.");
      return;
    }

    if (!paired) {
      triggerHaptic("error");
      setErrorBanner("Conecte seu par no Perfil para salvar treinos.");
      return;
    }

    const durationSeconds = Math.min(43_200, Math.max(60, quickMinutes * 60));
    const finishedMs = Date.now();
    const startedAt = new Date(finishedMs - durationSeconds * 1000).toISOString();
    const finishedAt = new Date(finishedMs).toISOString();

    const fallbackTitle = getDefaultTitleForModality({
      modality,
      day: null,
      freeTitle,
      cardioActivityId,
      bjjStyle,
    });
    const resolvedTitle = title.trim() || fallbackTitle;

    const payloadSets =
      modality === "strength"
        ? [
            {
              exerciseId: null,
              exerciseName: resolvedTitle,
              setNumber: 1,
              isWarmup: false,
              weightKg: 0,
              reps: 1,
              completed: true,
            },
          ]
        : [];

    const details: WorkoutSessionDetails =
      modality === "cardio"
        ? ({
            activity: selectedCardioActivity.label,
            distanceKm: cardioDistanceNum > 0 ? cardioDistanceNum : null,
            caloriesKcal: quickEstimatedKcal > 0 ? quickEstimatedKcal : null,
            avgHeartRateZone: cardioZone ?? null,
            inclineOrLevel: cardioInclineOrLevel.trim().slice(0, 40) || null,
            rpe: cardioRpe,
          } satisfies CardioWorkoutDetails)
        : modality === "jiujitsu"
          ? ({
              style: bjjStyle,
              sessionType: bjjSessionType,
              focus: bjjFocuses.length > 0 ? bjjFocuses.join(" · ") : null,
              rounds: quickBjjRounds,
              roundMinutes: bjjRoundMinutes,
              restMinutes: Math.round((bjjRestSeconds / 60) * 100) / 100,
              submissions: bjjSubmissions,
              rpe: bjjRpe,
            } satisfies JiuJitsuWorkoutDetails)
          : {};

    savingRef.current = true;
    setSaving(true);
    triggerHaptic("light");
    showApolloThinking("Registrando treino...");

    try {
      const res = await fetch("/api/workouts/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dayId: null,
          modality,
          details,
          title: resolvedTitle,
          startedAt,
          finishedAt,
          durationSeconds,
          photoUrl,
          notes: notes.trim() || null,
          shareToFeed,
          sets: payloadSets,
        }),
      });

      const body = (await res
        .json()
        .catch(() => ({}))) as WorkoutSaveApiResponse;

      if (!res.ok || !body.session) {
        triggerHaptic("error");
        const msg = body.error || "Não foi possível registrar o treino.";
        setErrorBanner(msg);
        showApolloError(msg);
        return;
      }

      finalizeWorkoutSave(
        { session: body.session, sets: body.sets, streak: body.streak },
        details,
        {
          cardio: "Cardio registrado! +Streak!",
          jiujitsu: "Oss! Treino registrado! +Streak!",
          strength: "Treino registrado! +Streak!",
        }
      );
    } catch {
      triggerHaptic("error");
      const msg = "Falha de conexão ao registrar treino.";
      setErrorBanner(msg);
      showApolloError(msg);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const sheetSubtitle =
    viewMode === "picker"
      ? "Toque para selecionar o exercício"
      : entryMode === "quick"
        ? `Registro rápido · ${quickMinutes > 0 ? `${quickMinutes} min` : "Escolha a duração"}`
        : modality === "cardio"
          ? `${entryMode === "fixed" ? `${fixedMinutes} min` : formatClockDisplay(effectiveCardioSeconds)} · ${
              cardioDistanceNum > 0
                ? `${cardioDistanceNum.toFixed(1).replace(/\.0$/, "")} km`
                : `${effectiveCardioCalories} kcal`
            }`
          : modality === "jiujitsu"
            ? `${entryMode === "fixed" ? `${fixedMinutes} min` : formatClockDisplay(elapsedSeconds)} · ${
                bjjStyle === "nogi" ? "No-Gi" : "Gi"
              } · ${bjjRoundsCompleted}/${bjjRoundsTarget} rounds`
            : `${entryMode === "fixed" ? `${fixedMinutes} min fixo` : `Tempo ${formatMmSs(elapsedSeconds)}`} · ${stats.liveVolumeKg.toFixed(0)} kg`;

  const notesPlaceholder =
    modality === "cardio"
      ? "Como foi o ritmo, fôlego ou percurso hoje?"
      : modality === "jiujitsu"
        ? "Quais posições, raspagens ou finalizações encaixaram hoje?"
        : "Como foi a progressão de carga hoje?";

  const modalityTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { duration: 0.18, ease: [0.22, 1, 0.36, 1] as const };

  return (
    <>
      <SpringSheet
      open={open}
      onClose={onClose}
      initialDetent="large"
      detents={["medium", "large"]}
      title={viewMode === "picker" ? "Catálogo de Exercícios" : title}
      subtitle={sheetSubtitle}
      headerAction={
        viewMode === "active" ? (
          entryMode !== "quick" ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                triggerHaptic("light");
                handleTimerFinishClick();
              }}
              className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent-solid-bg)] px-4 text-[13px] font-semibold text-[var(--accent-solid-fg)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
            >
              <AppIcon name="check" size={15} />
              <span>Finalizar</span>
            </button>
          ) : undefined
        ) : (
          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              setViewMode("active");
            }}
            className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)] active:scale-[0.97] disabled:active:scale-100"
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
            {/* Liquid Glass 3-Way Modality Switcher */}
            <div className="space-y-2">
              <div
                role="tablist"
                aria-label="Selecionar modalidade do treino"
                className="glass-surface relative grid grid-cols-3 gap-1 rounded-full border border-[var(--border-hairline)] p-1 shadow-[var(--shadow-glass)]"
              >
                {WORKOUT_MODALITIES.map((item) => {
                  const active = modality === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => handleSelectModality(item.id)}
                      className={`pressable-touch relative flex min-h-[44px] cursor-pointer items-center justify-center gap-1 rounded-full px-1.5 text-[11.5px] font-semibold transition-colors active:scale-[0.97] disabled:active:scale-100 ${
                        active
                          ? "text-[var(--accent-solid-fg)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="active-sheet-modality-pill"
                          aria-hidden="true"
                          transition={
                            prefersReducedMotion
                              ? { duration: 0 }
                              : { type: "spring", stiffness: 420, damping: 32 }
                          }
                          className="pointer-events-none absolute inset-0 rounded-full bg-[var(--accent-solid-bg)] shadow-sm"
                        />
                      )}
                      <AppIcon
                        name={MODALITY_ICONS[item.id]}
                        filled={active}
                        size={14}
                        className="relative z-10 shrink-0"
                      />
                      <span className="relative z-10 whitespace-nowrap">
                        {item.shortLabel}
                      </span>
                    </button>
                  );
                })}
              </div>

              {day && (
                <div className="flex items-center justify-between gap-2 px-1">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                    <AppIcon name="calendar" size={12} />
                    <span>Rotina: {day.label}</span>
                  </span>
                  {modality !== "strength" && (
                    <span className="text-[11px] font-medium text-[var(--text-muted)]">
                      Registrando como sessão livre
                    </span>
                  )}
                </div>
              )}

              {/* Entry Mode Segmented Control: Ao vivo | Treino fixo | Já treinei */}
              {(() => {
                const showQuickOption = !day || modality !== "strength";
                const modeOptions = showQuickOption
                  ? ([
                      { id: "live", label: "Ao vivo" },
                      { id: "fixed", label: "Treino fixo" },
                      { id: "quick", label: "Já treinei" },
                    ] as const)
                  : ([
                      { id: "live", label: "Ao vivo" },
                      { id: "fixed", label: "Treino fixo" },
                    ] as const);

                return (
                  <div
                    role="tablist"
                    aria-label="Modo de registro do treino"
                    className={`relative grid gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] p-1 ${
                      showQuickOption ? "grid-cols-3" : "grid-cols-2"
                    }`}
                  >
                    {modeOptions.map((modeOpt) => {
                      const active = entryMode === modeOpt.id;
                      return (
                        <button
                          key={modeOpt.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => handleSelectEntryMode(modeOpt.id)}
                          className={`pressable-touch relative flex min-h-[44px] cursor-pointer items-center justify-center rounded-full px-2 text-[11.5px] font-semibold transition-colors active:scale-[0.97] ${
                            active
                              ? "text-[var(--text-primary)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="workout-entry-mode-pill"
                              aria-hidden="true"
                              transition={
                                prefersReducedMotion
                                  ? { duration: 0 }
                                  : { type: "spring", stiffness: 420, damping: 32 }
                              }
                              className="pointer-events-none absolute inset-0 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-1)] shadow-sm"
                            />
                          )}
                          <span className="relative z-10 whitespace-nowrap">
                            {modeOpt.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
            </div>

            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={`${entryMode}-${modality}`}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: 10 }
                }
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : { opacity: 1, y: 0 }
                }
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : { opacity: 0, y: -6 }
                }
                transition={modalityTransition}
                className="space-y-4"
              >
                {entryMode === "quick" && (!day || modality !== "strength") ? (
                  <div className="space-y-4">
                    {/* Quick Duration Card */}
                    <DurationSlingCard
                      heading="Duração do treino"
                      valueLabel={
                        quickMinutes > 0 ? `${quickMinutes} min` : "Obrigatório"
                      }
                      minutes={quickMinutes}
                      sliderKey={`quick-dur-${quickSliderSyncKey}`}
                      idPrefix="quick-dur"
                      hint={false}
                      onSelectPreset={(mins) => {
                        setQuickMinutesInput(String(mins));
                        setQuickMinutesCustomized(true);
                        setQuickSliderSyncKey((k) => k + 1);
                        if (!quickBjjRoundsCustomized) {
                          setQuickBjjRounds(Math.max(0, Math.round(mins / 12)));
                        }
                      }}
                      onSliderChange={(val) => {
                        setQuickMinutesInput(String(val));
                        setQuickMinutesCustomized(true);
                        if (!quickBjjRoundsCustomized) {
                          setQuickBjjRounds(Math.max(0, Math.round(val / 12)));
                        }
                      }}
                    />

                    {/* Quick Modality Mini-Options */}
                    {modality === "jiujitsu" && (
                      <div className="opal-ambient-card space-y-3 p-4">
                        <div
                          role="tablist"
                          aria-label="Selecionar Gi ou No-Gi"
                          className="relative grid grid-cols-2 gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] p-1"
                        >
                          {(
                            [
                              { id: "gi", label: "Gi (Kimono)" },
                              { id: "nogi", label: "No-Gi" },
                            ] as const
                          ).map((opt) => {
                            const active = bjjStyle === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                onClick={() => handleSelectBjjStyle(opt.id)}
                                className={`pressable-touch relative flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors active:scale-[0.97] ${
                                  active
                                    ? "text-[var(--accent-solid-fg)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                {active && (
                                  <motion.span
                                    layoutId="bjj-style-pill-quick"
                                    aria-hidden="true"
                                    transition={
                                      prefersReducedMotion
                                        ? { duration: 0 }
                                        : { type: "spring", stiffness: 420, damping: 32 }
                                    }
                                    className="pointer-events-none absolute inset-0 rounded-full bg-[var(--accent-solid-bg)] shadow-sm"
                                  />
                                )}
                                <AppIcon
                                  name="kimono"
                                  filled={active}
                                  size={15}
                                  className="relative z-10"
                                />
                                <span className="relative z-10">{opt.label}</span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          {JIUJITSU_SESSION_TYPES.map((t) => {
                            const active = bjjSessionType === t.id;
                            return (
                              <button
                                key={t.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => {
                                  triggerHaptic("light");
                                  setBjjSessionType(t.id);
                                }}
                                className={`pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center rounded-2xl border px-3 text-[12px] font-semibold transition-[background-color,border-color,color,transform] active:scale-[0.97] ${
                                  active
                                    ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                    : "border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                {t.label}
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-3">
                          <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                            Rounds rolados (opcional)
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label="Diminuir rounds rolados"
                              disabled={quickBjjRounds <= 0}
                              onClick={() => {
                                triggerHaptic("light");
                                setQuickBjjRoundsCustomized(true);
                                setQuickBjjRounds((p) => Math.max(0, p - 1));
                              }}
                              className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100"
                            >
                              <AppIcon name="minus" size={15} />
                            </button>
                            <span className="font-lcd min-w-[36px] text-center text-[17px] font-bold text-[var(--accent-mint-text)]">
                              {quickBjjRounds}
                            </span>
                            <button
                              type="button"
                              aria-label="Aumentar rounds rolados"
                              onClick={() => {
                                triggerHaptic("light");
                                setQuickBjjRoundsCustomized(true);
                                setQuickBjjRounds((p) => Math.min(50, p + 1));
                              }}
                              className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)] active:scale-[0.97]"
                            >
                              <AppIcon name="plus" size={15} />
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {modality === "cardio" && (
                      <div className="opal-ambient-card space-y-3 p-4">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                            Atividade
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-mint-soft)] px-2.5 py-1 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                            <AppIcon name="flame" size={13} />
                            <span className="font-lcd">
                              ~{quickEstimatedKcal} kcal
                            </span>
                          </span>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {CARDIO_ACTIVITIES.map((act) => {
                            const active = act.id === selectedCardioActivity.id;
                            return (
                              <button
                                key={act.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => handleSelectCardioActivity(act.id)}
                                className={`pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center rounded-full border px-3.5 text-[12px] font-semibold transition-[background-color,border-color,color,transform] active:scale-[0.97] ${
                                  active
                                    ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                    : "border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                {act.label}
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3">
                          <label
                            htmlFor="quick-cardio-distance"
                            className="text-[12px] font-semibold text-[var(--text-secondary)]"
                          >
                            Distância (opcional)
                          </label>
                          <div className="flex items-center gap-1.5">
                            <input
                              id="quick-cardio-distance"
                              type="text"
                              inputMode="decimal"
                              placeholder="0.0"
                              value={cardioDistanceInput}
                              onChange={(e) => {
                                const cleaned = e.target.value
                                  .replace(",", ".")
                                  .replace(/[^0-9.]/g, "");
                                setCardioDistanceInput(cleaned);
                              }}
                              className="font-lcd min-h-[44px] w-20 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-2 text-center text-[16px] font-bold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none"
                            />
                            <span className="text-[12px] font-semibold text-[var(--text-muted)]">
                              km
                            </span>
                          </div>
                        </div>
                      </div>
                    )}

                    {modality === "strength" && (
                      <div className="opal-ambient-card space-y-3 p-4">
                        <div className="space-y-1.5">
                          <label
                            htmlFor="quick-strength-title"
                            className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]"
                          >
                            Nome do treino
                          </label>
                          <input
                            id="quick-strength-title"
                            type="text"
                            maxLength={120}
                            value={title}
                            onChange={(e) => {
                              setTitle(e.target.value);
                              setTitleCustomized(true);
                            }}
                            placeholder="Ex: Treino de Pernas"
                            className="min-h-[44px] w-full rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3.5 text-[15px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none"
                          />
                        </div>
                      </div>
                    )}

                    {/* Optional Note, Photo & Share Switch */}
                    <GroupedSection>
                      <div className="px-4 py-3">
                        <textarea
                          rows={2}
                          maxLength={1000}
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          placeholder={
                            modality === "strength"
                              ? "Resumo rápido do que você treinou..."
                              : notesPlaceholder
                          }
                          aria-label="Observação rápida do treino"
                          className="w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus-visible:outline-none"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
                        <label className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)] active:scale-[0.97]">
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
                            className="min-h-[44px] min-w-[44px] cursor-pointer px-3 text-[13px] font-medium text-[var(--status-danger)] active:scale-[0.97]"
                          >
                            Remover foto
                          </button>
                        )}
                      </div>

                      {photoUrl && (
                        <div className="px-4 pb-3">
                          <img
                            src={photoUrl}
                            alt="Prévia do treino"
                            loading="lazy"
                            decoding="async"
                            className="max-h-40 w-full rounded-2xl object-cover"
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
                            Publica no feed privado do casal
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

                    {!paired && (
                      <GroupedSection>
                        <div className="flex items-center justify-between gap-3 px-4 py-3">
                          <p className="text-[13px] text-[var(--text-secondary)]">
                            Pareie sua conta no Perfil para registrar o treino.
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

                    <button
                      type="button"
                      disabled={saving || photoUploading || !paired || quickMinutes < 1}
                      onClick={handleQuickSubmit}
                      className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
                    >
                      <AppIcon name="checkCircle" filled size={18} />
                      <span>
                        {saving ? "Registrando..." : "Registrar Treino (+Streak)"}
                      </span>
                    </button>
                  </div>
                ) : (
                  <>
                    {/* Strength Top Telemetry Bar */}
                    {modality === "strength" && (
                      <div className="space-y-2.5">
                        <div className="grid grid-cols-3 gap-2">
                          {entryMode === "fixed" ? (
                            <button
                              type="button"
                              aria-expanded={fixedDurationEditorOpen}
                              aria-label="Editar duração do treino fixo"
                              onClick={() => {
                                triggerHaptic("light");
                                setFixedDurationEditorOpen((prev) => !prev);
                              }}
                              className="pressable-touch flex min-h-[44px] cursor-pointer flex-col items-center justify-center rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)]/50 px-2.5 py-2 text-center transition-[background-color,border-color,transform] active:scale-[0.97]"
                            >
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-mint-text)]">
                                <span>Duração</span>
                                <AppIcon name="edit" size={11} />
                              </span>
                              <span className="font-lcd mt-0.5 block text-[16px] font-bold text-[var(--text-primary)]">
                                {fixedMinutes} min
                              </span>
                              <span className="text-[10px] font-medium text-[var(--accent-mint-text)]">
                                Toque p/ editar
                              </span>
                            </button>
                          ) : (
                            <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-2.5 text-center">
                              <span className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                                Duração
                              </span>
                              <span className="font-lcd mt-0.5 block text-[16px] font-bold text-[var(--text-primary)]">
                                {formatMmSs(elapsedSeconds)}
                              </span>
                            </div>
                          )}
                          <div className="flex flex-col justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-2.5 text-center">
                            <span className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                              Volume
                            </span>
                            <span className="font-lcd mt-0.5 block text-[16px] font-bold text-[var(--accent-mint-text)]">
                              {stats.liveVolumeKg.toFixed(0)} kg
                            </span>
                          </div>
                          <div className="flex flex-col justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 py-2.5 text-center">
                            <span className="block text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                              Séries
                            </span>
                            <span className="font-lcd mt-0.5 block text-[16px] font-bold text-[var(--text-primary)]">
                              {stats.totalCompletedSets}
                            </span>
                          </div>
                        </div>

                        {entryMode === "fixed" && fixedDurationEditorOpen && (
                          <DurationSlingCard
                            heading="Duração manual"
                            valueLabel={`${fixedMinutes} min`}
                            minutes={fixedMinutes}
                            sliderKey={`fixed-dur-${fixedSliderSyncKey}`}
                            idPrefix="fixed-str"
                            hint
                            hintText="Arraste as barras ou puxe a bolinha para ajustar os minutos."
                            onSelectPreset={(mins) => {
                              setFixedMinutesInput(String(mins));
                              setFixedSliderSyncKey((k) => k + 1);
                            }}
                            onSliderChange={(val) => {
                              setFixedMinutesInput(String(val));
                            }}
                            onDone={() => setFixedDurationEditorOpen(false)}
                          />
                        )}
                      </div>
                    )}

                {/* STRENGTH CONFIGURATION */}
                {modality === "strength" && (
                  <div className="space-y-4">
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
                          className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-full bg-[var(--accent-solid-bg)] px-5 text-[14px] font-semibold text-[var(--accent-solid-fg)] active:scale-[0.97] disabled:active:scale-100"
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
                                className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full text-[var(--accent-mint-text)] hover:bg-[var(--surface-3)] active:scale-[0.97] disabled:active:scale-100"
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
                                className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-3)] hover:text-[var(--status-danger)] active:scale-[0.97] disabled:active:scale-100"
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
                              className="pressable-touch mt-3 flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)] active:scale-[0.97] disabled:active:scale-100"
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
                                    className={`font-lcd flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl text-[13px] font-bold active:scale-[0.97] disabled:active:scale-100 ${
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
                                    className={`pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border transition-colors active:scale-[0.97] disabled:active:scale-100 ${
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
                              className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-[var(--accent-mint-text)] hover:bg-[var(--surface-3)] active:scale-[0.97] disabled:active:scale-100"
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
                                className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-1 rounded-full px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-3)] active:scale-[0.97] disabled:active:scale-100"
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
                      className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-2)] px-4 text-[14px] font-semibold text-[var(--text-primary)] active:scale-[0.97] disabled:active:scale-100"
                    >
                      <AppIcon name="plus" size={17} />
                      <span>Adicionar exercício</span>
                    </button>
                  </div>
                )}

                {/* CARDIO LIVE / FIXED HERO CONFIGURATION */}
                {modality === "cardio" && (
                  <div className="space-y-3">
                    {entryMode === "fixed" ? (
                      <div className="relative overflow-visible rounded-[30px] border border-[var(--accent-mint-border)] bg-[var(--surface-1)] p-4 shadow-[var(--shadow-glass)] space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--accent-mint-text)]">
                              <AppIcon name="activity" size={14} />
                              <span>Cardio · {selectedCardioActivity.label}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                triggerHaptic("light");
                                setShowCardioPicker((prev) => !prev);
                              }}
                              className="inline-flex min-h-[28px] cursor-pointer items-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] active:scale-[0.96]"
                            >
                              {showCardioPicker ? "Fechar" : "Trocar"}
                            </button>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              triggerHaptic("confirm");
                              handleTimerFinishClick();
                            }}
                            className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--surface-3)] px-3.5 text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-2)] active:scale-[0.96]"
                          >
                            <AppIcon name="check" size={14} />
                            <span>Concluir</span>
                          </button>
                        </div>

                        <DurationSlingCard
                          heading="Duração manual"
                          valueLabel={`${fixedMinutes} min`}
                          minutes={fixedMinutes}
                          sliderKey={`fixed-dur-${fixedSliderSyncKey}`}
                          idPrefix="fixed-cardio"
                          hint
                          hintText="Arraste as barras ou puxe a bolinha para ajustar os minutos."
                          onSelectPreset={(mins) => {
                            setFixedMinutesInput(String(mins));
                            setFixedSliderSyncKey((k) => k + 1);
                          }}
                          onSliderChange={(val) => {
                            setFixedMinutesInput(String(val));
                          }}
                        />
                      </div>
                    ) : (
                      <LiveActivityTimerCard
                        badgeLabel={`Cardio · ${selectedCardioActivity.label}`}
                        statusLabel={
                          timerView.isCountdown ? "Restante" : "Em andamento"
                        }
                        displaySeconds={timerView.displaySeconds}
                        elapsedSeconds={timerView.elapsedSeconds}
                        targetSeconds={timerTargetSeconds}
                        progressFraction={timerView.progressFraction}
                        running={timerRunning}
                        isTargetReached={timerView.isTargetReached}
                        estimatedEndLabel={timerView.estimatedEndLabel}
                        accent="mint"
                        presets={CARDIO_TIMER_PRESETS}
                        onSelectTargetSeconds={handleSelectTimerTarget}
                        onToggleRun={handleToggleTimerRun}
                        onFinishClick={handleTimerFinishClick}
                        onResetClick={handleResetTimer}
                        headerActionLabel={showCardioPicker ? "Fechar" : "Trocar"}
                        onHeaderAction={() => setShowCardioPicker((prev) => !prev)}
                      />
                    )}

                    {/* Optional Inline Compact Activity Chip Tray */}
                    <AnimatePresence initial={false}>
                      {showCardioPicker && (
                        <motion.div
                          initial={
                            prefersReducedMotion
                              ? { opacity: 0 }
                              : { opacity: 0, y: -6 }
                          }
                          animate={{ opacity: 1, y: 0 }}
                          exit={
                            prefersReducedMotion
                              ? { opacity: 0 }
                              : { opacity: 0, y: -4 }
                          }
                          transition={
                            prefersReducedMotion
                              ? { duration: 0.01 }
                              : { duration: 0.18, ease: [0.22, 1, 0.36, 1] }
                          }
                          className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3"
                        >
                          <div className="flex flex-wrap gap-1.5">
                            {CARDIO_ACTIVITIES.map((act) => {
                              const active = act.id === selectedCardioActivity.id;
                              return (
                                <button
                                  key={act.id}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() => {
                                    handleSelectCardioActivity(act.id);
                                    setShowCardioPicker(false);
                                  }}
                                  className={`pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center rounded-full border px-3.5 text-[12px] font-semibold transition-[background-color,border-color,color,transform] active:scale-[0.96] ${
                                    active
                                      ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                      : "border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                  }`}
                                >
                                  {act.label}
                                </button>
                              );
                            })}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* Sleek 2-Pill Live Bar */}
                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5 py-2">
                        <AppIcon
                          name="flame"
                          size={14}
                          className="text-[var(--accent-mint-text)]"
                        />
                        <span className="font-lcd text-[13px] font-bold text-[var(--accent-mint-text)]">
                          ~{effectiveCardioCalories} kcal
                        </span>
                      </div>
                      <div className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5 py-2">
                        <AppIcon
                          name="activity"
                          size={14}
                          className="text-[var(--text-secondary)]"
                        />
                        <span className="font-lcd text-[13px] font-semibold text-[var(--text-primary)]">
                          {cardioPaceLabel ?? "Sem km"}
                        </span>
                      </div>
                    </div>

                    {/* Collapsible Metrics & Heart Rate Disclosure */}
                    <div className="overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                      <button
                        type="button"
                        aria-expanded={showCardioMetrics}
                        onClick={() => {
                          triggerHaptic("light");
                          setShowCardioMetrics((prev) => !prev);
                        }}
                        className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left"
                      >
                        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                          Métricas e Zona (opcional)
                        </span>
                        <AppIcon
                          name="chevronRight"
                          size={16}
                          className={`text-[var(--text-secondary)] transition-transform ${
                            showCardioMetrics ? "rotate-90" : ""
                          }`}
                        />
                      </button>

                      <AnimatePresence initial={false}>
                        {showCardioMetrics && (
                          <motion.div
                            initial={
                              prefersReducedMotion
                                ? { opacity: 0 }
                                : { opacity: 0, height: 0 }
                            }
                            animate={{ opacity: 1, height: "auto" }}
                            exit={
                              prefersReducedMotion
                                ? { opacity: 0 }
                                : { opacity: 0, height: 0 }
                            }
                            transition={
                              prefersReducedMotion
                                ? { duration: 0.01 }
                                : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
                            }
                            className="space-y-4 overflow-hidden border-t border-[var(--border-hairline)] p-4"
                          >
                            {/* Distance */}
                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                                  Distância (km)
                                </span>
                                {!selectedCardioActivity.supportsDistance && (
                                  <span className="text-[11px] text-[var(--text-muted)]">
                                    Opcional para {selectedCardioActivity.label}
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  aria-label="Diminuir 0.5 km"
                                  onClick={() => handleAdjustCardioDistance(-0.5)}
                                  className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-[13px] font-bold text-[var(--text-primary)] active:scale-[0.97]"
                                >
                                  -0.5
                                </button>

                                <div className="relative flex-1">
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    aria-label="Distância em quilômetros"
                                    placeholder="0.0"
                                    value={cardioDistanceInput}
                                    onChange={(e) => {
                                      const cleaned = e.target.value
                                        .replace(",", ".")
                                        .replace(/[^0-9.]/g, "");
                                      setCardioDistanceInput(cleaned);
                                    }}
                                    className="font-lcd min-h-[44px] w-full rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 pr-10 text-center text-[18px] font-bold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none"
                                  />
                                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] font-semibold text-[var(--text-muted)]">
                                    km
                                  </span>
                                </div>

                                <button
                                  type="button"
                                  aria-label="Aumentar 0.5 km"
                                  onClick={() => handleAdjustCardioDistance(0.5)}
                                  className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-[13px] font-bold text-[var(--text-primary)] active:scale-[0.97]"
                                >
                                  +0.5
                                </button>
                              </div>
                            </div>

                            {/* Manual Time Override (live mode only; fixed mode edits above) */}
                            {entryMode === "live" && (
                              <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                                    Ajuste manual de duração
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      triggerHaptic("light");
                                      if (!cardioUseManualDuration) {
                                        setCardioManualMinutesInput(
                                          String(
                                            Math.max(1, Math.round(elapsedSeconds / 60) || 25)
                                          )
                                        );
                                        setCardioUseManualDuration(true);
                                      } else {
                                        setCardioUseManualDuration(false);
                                      }
                                    }}
                                    className="pressable-touch inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] px-3 text-[12px] font-semibold text-[var(--text-primary)] active:scale-[0.97]"
                                  >
                                    <AppIcon name="timer" size={14} />
                                    <span>
                                      {cardioUseManualDuration
                                        ? "Voltar ao relógio"
                                        : "Editar minutos"}
                                    </span>
                                  </button>
                                </div>

                                {cardioUseManualDuration && (
                                  <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 py-2">
                                    <button
                                      type="button"
                                      aria-label="Subtrair 5 minutos"
                                      onClick={() => handleAdjustCardioManualMinutes(-5)}
                                      className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl bg-[var(--surface-3)] px-3 text-[13px] font-bold text-[var(--text-primary)] active:scale-[0.97]"
                                    >
                                      -5m
                                    </button>
                                    <div className="flex items-baseline gap-1.5">
                                      <input
                                        type="text"
                                        inputMode="numeric"
                                        pattern="[0-9]*"
                                        aria-label="Duração manual em minutos"
                                        value={cardioManualMinutesInput}
                                        onChange={(e) => {
                                          const cleaned = e.target.value.replace(/[^\d]/g, "");
                                          setCardioManualMinutesInput(cleaned);
                                        }}
                                        className="font-lcd min-h-[44px] w-20 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2 text-center text-[20px] font-bold text-[var(--text-primary)] focus:border-[var(--accent-mint-border)] focus:outline-none"
                                      />
                                      <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                                        min
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      aria-label="Adicionar 5 minutos"
                                      onClick={() => handleAdjustCardioManualMinutes(5)}
                                      className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl bg-[var(--surface-3)] px-3 text-[13px] font-bold text-[var(--text-primary)] active:scale-[0.97]"
                                    >
                                      +5m
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Calories Override */}
                            <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                                  Calorias (kcal)
                                </span>
                                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                                  {cardioCaloriesManual
                                    ? "Valor manual"
                                    : "Estimativa automática"}
                                </span>
                              </div>
                              <div className="flex items-center gap-2">
                                <div className="relative flex-1">
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    aria-label="Calorias em kcal"
                                    value={
                                      cardioCaloriesManual
                                        ? cardioCaloriesInput
                                        : String(estimatedCardioKcal)
                                    }
                                    onChange={(e) => {
                                      const cleaned = e.target.value.replace(/[^\d]/g, "");
                                      setCardioCaloriesManual(true);
                                      setCardioCaloriesInput(cleaned);
                                    }}
                                    className="font-lcd min-h-[44px] w-full rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3 pr-12 text-center text-[18px] font-bold text-[var(--accent-mint-text)] focus:border-[var(--accent-mint-border)] focus:outline-none"
                                  />
                                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[12px] font-semibold text-[var(--text-muted)]">
                                    kcal
                                  </span>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => {
                                    triggerHaptic("light");
                                    setCardioCaloriesManual(false);
                                    setCardioCaloriesInput(String(estimatedCardioKcal));
                                  }}
                                  className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)] active:scale-[0.97]"
                                >
                                  <AppIcon name="flame" size={14} />
                                  <span>Estimar</span>
                                </button>
                              </div>
                            </div>

                            {/* Heart Rate Zone */}
                            <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
                              <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                                Zona Cardíaca
                              </span>
                              <div className="grid grid-cols-5 gap-1.5">
                                {CARDIO_HEART_ZONES.map((z) => {
                                  const active = cardioZone === z.id;
                                  return (
                                    <button
                                      key={z.id}
                                      type="button"
                                      aria-pressed={active}
                                      onClick={() => {
                                        triggerHaptic("light");
                                        setCardioZone(active ? null : z.id);
                                      }}
                                      className={`pressable-touch flex min-h-[48px] cursor-pointer flex-col items-center justify-center rounded-2xl border px-1 py-1 transition-[background-color,border-color,color,transform] active:scale-[0.97] ${
                                        active
                                          ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                          : "border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                      }`}
                                    >
                                      <span className="font-lcd text-[13px] font-bold">
                                        {z.label}
                                      </span>
                                      <span className="text-[10px] font-medium leading-tight opacity-85">
                                        {z.hint}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            <RpeSelector
                              idPrefix="cardio"
                              value={cardioRpe}
                              onChange={setCardioRpe}
                            />

                            <div className="space-y-1.5 border-t border-[var(--border-hairline)] pt-3">
                              <label
                                htmlFor="cardio-incline-level"
                                className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]"
                              >
                                Nível / Inclinação (opcional)
                              </label>
                              <input
                                id="cardio-incline-level"
                                type="text"
                                maxLength={40}
                                value={cardioInclineOrLevel}
                                onChange={(e) => setCardioInclineOrLevel(e.target.value)}
                                placeholder="Ex: Inclin. 6% ou Nível 10"
                                className="min-h-[44px] w-full rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-mint-border)] focus:outline-none"
                              />
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                )}

                {/* JIU-JITSU LIVE HERO CONFIGURATION */}
                {modality === "jiujitsu" && (
                  <div className="space-y-3">
                    {/* Compact Gi vs No-Gi + Session Format Chips */}
                    <div className="space-y-2">
                      <div
                        role="tablist"
                        aria-label="Selecionar Gi ou No-Gi"
                        className="relative grid grid-cols-2 gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] p-1"
                      >
                        {(
                          [
                            { id: "gi", label: "Gi (Kimono)" },
                            { id: "nogi", label: "No-Gi" },
                          ] as const
                        ).map((opt) => {
                          const active = bjjStyle === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              role="tab"
                              aria-selected={active}
                              onClick={() => handleSelectBjjStyle(opt.id)}
                              className={`pressable-touch relative flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors active:scale-[0.97] ${
                                active
                                  ? "text-[var(--accent-solid-fg)]"
                                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {active && (
                                <motion.span
                                  layoutId="bjj-style-pill"
                                  aria-hidden="true"
                                  transition={
                                    prefersReducedMotion
                                      ? { duration: 0 }
                                      : { type: "spring", stiffness: 420, damping: 32 }
                                  }
                                  className="pointer-events-none absolute inset-0 rounded-full bg-[var(--accent-solid-bg)] shadow-sm"
                                />
                              )}
                              <AppIcon
                                name="kimono"
                                filled={active}
                                size={15}
                                className="relative z-10"
                              />
                              <span className="relative z-10">{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {JIUJITSU_SESSION_TYPES.map((t) => {
                          const active = bjjSessionType === t.id;
                          return (
                            <button
                              key={t.id}
                              type="button"
                              aria-pressed={active}
                              onClick={() => {
                                triggerHaptic("light");
                                setBjjSessionType(t.id);
                              }}
                              className={`pressable-touch flex min-h-[44px] flex-1 cursor-pointer items-center justify-center whitespace-nowrap rounded-full border px-3 text-[12px] font-semibold transition-[background-color,border-color,color,transform] active:scale-[0.96] ${
                                active
                                  ? "border-[var(--accent-peach)] bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]"
                                  : "border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {t.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Apple-style Round Hero Timer Card or Fixed Duration Hero */}
                    {entryMode === "fixed" ? (
                      <div className="relative overflow-visible rounded-[30px] border border-[var(--accent-peach)] bg-[var(--surface-1)] p-4 shadow-[var(--shadow-glass)] space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-peach-soft)] px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.06em] text-[var(--accent-peach)]">
                            <AppIcon name="kimono" size={13} />
                            <span>
                              {bjjStyle === "nogi" ? "No-Gi" : "Gi"} · {selectedBjjTypeLabel}
                            </span>
                          </span>

                          <button
                            type="button"
                            onClick={() => {
                              triggerHaptic("confirm");
                              handleTimerFinishClick();
                            }}
                            className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--surface-3)] px-3.5 text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-2)] active:scale-[0.96]"
                          >
                            <AppIcon name="check" size={14} />
                            <span>Concluir</span>
                          </button>
                        </div>

                        <DurationSlingCard
                          heading="Duração manual"
                          valueLabel={`${fixedMinutes} min`}
                          minutes={fixedMinutes}
                          sliderKey={`fixed-dur-${fixedSliderSyncKey}`}
                          idPrefix="fixed-bjj"
                          accent="peach"
                          hint
                          hintText="Arraste as barras ou puxe a bolinha para ajustar os minutos."
                          onSelectPreset={(mins) => {
                            setFixedMinutesInput(String(mins));
                            setFixedSliderSyncKey((k) => k + 1);
                          }}
                          onSliderChange={(val) => {
                            setFixedMinutesInput(String(val));
                          }}
                        />
                      </div>
                    ) : (() => {
                      const ringSize = 104;
                      const strokeWidth = 9;
                      const radius = (ringSize - strokeWidth) / 2;
                      const circumference = 2 * Math.PI * radius;
                      const dashOffset = circumference * (1 - bjjPhaseFraction);
                      const isCombat = bjjTimerPhase === "combat";
                      const ringStrokeVar = isCombat
                        ? "var(--accent-peach)"
                        : "var(--accent-mint)";

                      return (
                        <div
                          role="region"
                          aria-label="Cronômetro de rounds de Jiu-Jitsu"
                          className={`relative overflow-hidden rounded-[30px] border p-4 shadow-[var(--shadow-glass)] transition-colors ${
                            bjjTimerRunning
                              ? isCombat
                                ? "border-[var(--accent-peach)] bg-[var(--surface-1)]"
                                : "border-[var(--accent-mint-border)] bg-[var(--surface-1)]"
                              : "border-[var(--border-hairline-strong)] bg-[var(--surface-1)]"
                          }`}
                        >
                          {/* Top progress rim */}
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-4 top-0 h-[3px] overflow-hidden rounded-full bg-[var(--surface-3)]"
                          >
                            <div
                              className="h-full rounded-full transition-[width] duration-300 ease-linear"
                              style={{
                                width: `${Math.round(bjjPhaseFraction * 100)}%`,
                                backgroundColor: ringStrokeVar,
                              }}
                            />
                          </div>

                          <div className="flex items-center justify-between gap-3 pt-1">
                            {/* Left Readout & Controls */}
                            <div className="min-w-0 flex-1 space-y-2.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.08em] ${
                                    isCombat
                                      ? "bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]"
                                      : "bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                  }`}
                                >
                                  <span
                                    aria-hidden="true"
                                    className={`h-1.5 w-1.5 rounded-full bg-current ${
                                      bjjTimerRunning && !prefersReducedMotion
                                        ? "animate-pulse"
                                        : ""
                                    }`}
                                  />
                                  <span>{isCombat ? "COMBATE" : "DESCANSO"}</span>
                                </span>
                                <span className="font-lcd text-[12px] font-bold text-[var(--text-secondary)]">
                                  Round {bjjCurrentRound}/{bjjRoundsTarget}
                                </span>
                              </div>

                              <div>
                                <p className="font-lcd text-[44px] font-bold leading-none tracking-[-0.03em] tabular-nums text-[var(--text-primary)]">
                                  {formatClockDisplay(bjjPhaseRemaining)}
                                </p>
                                <p className="font-lcd mt-1 text-[11px] text-[var(--text-muted)]">
                                  Sessão: {formatClockDisplay(elapsedSeconds)} ·{" "}
                                  {bjjRoundsCompleted} rounds
                                </p>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  onClick={handleAdvanceBjjPhase}
                                  className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1 rounded-full bg-[var(--surface-3)] px-3.5 text-[12px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-2)] active:scale-[0.96]"
                                >
                                  <span>Próx. Fase</span>
                                  <AppIcon name="chevronRight" size={14} />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    triggerHaptic("confirm");
                                    handleTimerFinishClick();
                                  }}
                                  className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5 text-[12px] font-semibold text-[var(--text-primary)] active:scale-[0.96]"
                                >
                                  <AppIcon name="check" size={14} />
                                  <span>Concluir</span>
                                </button>

                                <button
                                  type="button"
                                  aria-label="Resetar cronômetro de rounds"
                                  onClick={handleResetBjjTimer}
                                  className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 text-[12px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] active:scale-[0.96]"
                                >
                                  Reset
                                </button>
                              </div>
                            </div>

                            {/* Right Ring Bay with Play/Pause */}
                            <div
                              className={`relative flex h-[126px] w-[126px] shrink-0 items-center justify-center rounded-[28px] border ${
                                isCombat
                                  ? "border-[var(--border-hairline-strong)] bg-[var(--accent-peach-soft)]"
                                  : "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)]"
                              }`}
                            >
                              <svg
                                width={ringSize}
                                height={ringSize}
                                viewBox={`0 0 ${ringSize} ${ringSize}`}
                                className="-rotate-90"
                                aria-hidden="true"
                              >
                                <circle
                                  cx={ringSize / 2}
                                  cy={ringSize / 2}
                                  r={radius}
                                  fill="none"
                                  stroke="currentColor"
                                  strokeOpacity={0.14}
                                  strokeWidth={strokeWidth}
                                />
                                <circle
                                  cx={ringSize / 2}
                                  cy={ringSize / 2}
                                  r={radius}
                                  fill="none"
                                  stroke={ringStrokeVar}
                                  strokeWidth={strokeWidth}
                                  strokeLinecap="round"
                                  strokeDasharray={circumference}
                                  strokeDashoffset={dashOffset}
                                  className="transition-[stroke-dashoffset] duration-300 ease-linear"
                                />
                              </svg>

                              <motion.button
                                type="button"
                                aria-label={
                                  bjjTimerRunning
                                    ? "Pausar cronômetro de rounds"
                                    : "Iniciar cronômetro de rounds"
                                }
                                aria-pressed={bjjTimerRunning}
                                whileTap={
                                  prefersReducedMotion ? undefined : { scale: 0.96 }
                                }
                                onClick={handleToggleBjjTimerRun}
                                className="absolute flex h-[62px] w-[62px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-1)] text-[var(--text-primary)] shadow-md"
                              >
                                <AnimatePresence mode="popLayout" initial={false}>
                                  {bjjTimerRunning ? (
                                    <motion.span
                                      key="bjj-pause"
                                      initial={
                                        prefersReducedMotion
                                          ? { opacity: 0 }
                                          : { opacity: 0, scale: 0.4, filter: "blur(3px)" }
                                      }
                                      animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                                      exit={
                                        prefersReducedMotion
                                          ? { opacity: 0 }
                                          : { opacity: 0, scale: 0.4, filter: "blur(3px)" }
                                      }
                                      transition={{
                                        duration: prefersReducedMotion ? 0.01 : 0.2,
                                        ease: [0.22, 1, 0.36, 1],
                                      }}
                                      className="flex items-center gap-1.5"
                                      aria-hidden="true"
                                    >
                                      <span className="h-5 w-1.5 rounded-full bg-current" />
                                      <span className="h-5 w-1.5 rounded-full bg-current" />
                                    </motion.span>
                                  ) : (
                                    <motion.span
                                      key="bjj-play"
                                      initial={
                                        prefersReducedMotion
                                          ? { opacity: 0 }
                                          : { opacity: 0, scale: 0.4, filter: "blur(3px)" }
                                      }
                                      animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                                      exit={
                                        prefersReducedMotion
                                          ? { opacity: 0 }
                                          : { opacity: 0, scale: 0.4, filter: "blur(3px)" }
                                      }
                                      transition={{
                                        duration: prefersReducedMotion ? 0.01 : 0.2,
                                        ease: [0.22, 1, 0.36, 1],
                                      }}
                                      className="ml-0.5 inline-flex items-center justify-center"
                                      aria-hidden="true"
                                    >
                                      <svg
                                        width="20"
                                        height="22"
                                        viewBox="0 0 20 22"
                                        fill="currentColor"
                                      >
                                        <path d="M3 2.5a1.5 1.5 0 0 1 2.28-1.28l12.5 7.5a1.5 1.5 0 0 1 0 2.56l-12.5 7.5A1.5 1.5 0 0 1 3 17.5v-15z" />
                                      </svg>
                                    </motion.span>
                                  )}
                                </AnimatePresence>
                              </motion.button>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Compact Rounds Rolados & Finalizações Steppers */}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="opal-ambient-card flex flex-col justify-between gap-2 p-3.5">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                          Rounds rolados
                        </span>
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            aria-label="Diminuir rounds rolados"
                            disabled={bjjRoundsCompleted <= 0}
                            onClick={() => {
                              triggerHaptic("light");
                              setBjjRoundsCompleted((p) => Math.max(0, p - 1));
                            }}
                            className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100"
                          >
                            <AppIcon name="minus" size={15} />
                          </button>
                          <span className="font-lcd text-[20px] font-bold text-[var(--accent-mint-text)]">
                            {bjjRoundsCompleted}
                          </span>
                          <button
                            type="button"
                            aria-label="Aumentar rounds rolados"
                            onClick={() => {
                              triggerHaptic("light");
                              setBjjRoundsCompleted((p) => Math.min(50, p + 1));
                            }}
                            className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)] active:scale-[0.97]"
                          >
                            <AppIcon name="plus" size={15} />
                          </button>
                        </div>
                      </div>

                      <div className="opal-ambient-card flex flex-col justify-between gap-2 p-3.5">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                          Finalizações
                        </span>
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            aria-label="Diminuir finalizações"
                            disabled={bjjSubmissions <= 0}
                            onClick={() => {
                              triggerHaptic("light");
                              setBjjSubmissions((p) => Math.max(0, p - 1));
                            }}
                            className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100"
                          >
                            <AppIcon name="minus" size={15} />
                          </button>
                          <span className="font-lcd text-[20px] font-bold text-[var(--text-primary)]">
                            {bjjSubmissions}
                          </span>
                          <button
                            type="button"
                            aria-label="Aumentar finalizações"
                            onClick={() => {
                              triggerHaptic("light");
                              setBjjSubmissions((p) => Math.min(50, p + 1));
                            }}
                            className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)] active:scale-[0.97]"
                          >
                            <AppIcon name="plus" size={15} />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Collapsible Round Timing Config */}
                    <div className="overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                      <button
                        type="button"
                        aria-expanded={showBjjConfig}
                        onClick={() => {
                          triggerHaptic("light");
                          setShowBjjConfig((prev) => !prev);
                        }}
                        className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left"
                      >
                        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                          Configurar rounds ({bjjRoundMinutes}m · {bjjRestSeconds}s)
                        </span>
                        <AppIcon
                          name="chevronRight"
                          size={16}
                          className={`text-[var(--text-secondary)] transition-transform ${
                            showBjjConfig ? "rotate-90" : ""
                          }`}
                        />
                      </button>

                      <AnimatePresence initial={false}>
                        {showBjjConfig && (
                          <motion.div
                            initial={
                              prefersReducedMotion
                                ? { opacity: 0 }
                                : { opacity: 0, height: 0 }
                            }
                            animate={{ opacity: 1, height: "auto" }}
                            exit={
                              prefersReducedMotion
                                ? { opacity: 0 }
                                : { opacity: 0, height: 0 }
                            }
                            transition={
                              prefersReducedMotion
                                ? { duration: 0.01 }
                                : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
                            }
                            className="space-y-3 overflow-hidden border-t border-[var(--border-hairline)] p-4"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                                Meta de Rounds
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  aria-label="Diminuir meta de rounds"
                                  disabled={bjjRoundsTarget <= 1}
                                  onClick={() => {
                                    triggerHaptic("light");
                                    setBjjRoundsTarget((p) => Math.max(1, p - 1));
                                  }}
                                  className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-primary)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100"
                                >
                                  <AppIcon name="minus" size={15} />
                                </button>
                                <span className="font-lcd min-w-[36px] text-center text-[15px] font-bold text-[var(--text-primary)]">
                                  {bjjRoundsTarget}
                                </span>
                                <button
                                  type="button"
                                  aria-label="Aumentar meta de rounds"
                                  disabled={bjjRoundsTarget >= 12}
                                  onClick={() => {
                                    triggerHaptic("light");
                                    setBjjRoundsTarget((p) => Math.min(12, p + 1));
                                  }}
                                  className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-primary)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100"
                                >
                                  <AppIcon name="plus" size={15} />
                                </button>
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                                Duração do Round
                              </span>
                              <div className="grid grid-cols-5 gap-1.5">
                                {BJJ_ROUND_MINUTE_OPTIONS.map((mins) => {
                                  const active = bjjRoundMinutes === mins;
                                  return (
                                    <button
                                      key={`bjj-round-${mins}`}
                                      type="button"
                                      aria-pressed={active}
                                      onClick={() => {
                                        triggerHaptic("light");
                                        setBjjRoundMinutes(mins);
                                        if (!bjjTimerRunning && bjjTimerPhase === "combat") {
                                          setBjjPhaseRemaining(mins * 60);
                                        }
                                      }}
                                      className={`font-lcd pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center rounded-2xl border text-[13px] font-bold transition-[background-color,border-color,color,transform] active:scale-[0.97] ${
                                        active
                                          ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                          : "border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-secondary)]"
                                      }`}
                                    >
                                      {mins}m
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                                Descanso entre Rounds
                              </span>
                              <div className="grid grid-cols-3 gap-1.5">
                                {BJJ_REST_SECOND_OPTIONS.map((secs) => {
                                  const active = bjjRestSeconds === secs;
                                  return (
                                    <button
                                      key={`bjj-rest-${secs}`}
                                      type="button"
                                      aria-pressed={active}
                                      onClick={() => {
                                        triggerHaptic("light");
                                        setBjjRestSeconds(secs);
                                        if (!bjjTimerRunning && bjjTimerPhase === "rest") {
                                          setBjjPhaseRemaining(secs);
                                        }
                                      }}
                                      className={`font-lcd pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center rounded-2xl border text-[13px] font-bold transition-[background-color,border-color,color,transform] active:scale-[0.97] ${
                                        active
                                          ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                          : "border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-secondary)]"
                                      }`}
                                    >
                                      {secs}s
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>

                    {/* Collapsible Technical Focus & RPE */}
                    <div className="overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                      <button
                        type="button"
                        aria-expanded={showBjjDetails}
                        onClick={() => {
                          triggerHaptic("light");
                          setShowBjjDetails((prev) => !prev);
                        }}
                        className="pressable-touch flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left"
                      >
                        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                          Foco Técnico e RPE (opcional)
                        </span>
                        <AppIcon
                          name="chevronRight"
                          size={16}
                          className={`text-[var(--text-secondary)] transition-transform ${
                            showBjjDetails ? "rotate-90" : ""
                          }`}
                        />
                      </button>

                      <AnimatePresence initial={false}>
                        {showBjjDetails && (
                          <motion.div
                            initial={
                              prefersReducedMotion
                                ? { opacity: 0 }
                                : { opacity: 0, height: 0 }
                            }
                            animate={{ opacity: 1, height: "auto" }}
                            exit={
                              prefersReducedMotion
                                ? { opacity: 0 }
                                : { opacity: 0, height: 0 }
                            }
                            transition={
                              prefersReducedMotion
                                ? { duration: 0.01 }
                                : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
                            }
                            className="space-y-4 overflow-hidden border-t border-[var(--border-hairline)] p-4"
                          >
                            <div className="space-y-2">
                              <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                                Foco Técnico
                              </span>
                              <div className="flex flex-wrap gap-2">
                                {JIUJITSU_FOCUS_OPTIONS.map((focusOption) => {
                                  const active = bjjFocuses.includes(focusOption);
                                  return (
                                    <button
                                      key={focusOption}
                                      type="button"
                                      aria-pressed={active}
                                      onClick={() => {
                                        triggerHaptic("light");
                                        setBjjFocuses((prev) =>
                                          prev.includes(focusOption)
                                            ? prev.filter((f) => f !== focusOption)
                                            : [...prev, focusOption]
                                        );
                                      }}
                                      className={`pressable-touch flex min-h-[44px] cursor-pointer items-center justify-center rounded-full border px-4 text-[13px] font-semibold transition-[background-color,border-color,color,transform] active:scale-[0.97] ${
                                        active
                                          ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                          : "border-[var(--border-hairline)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                      }`}
                                    >
                                      {focusOption}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            <RpeSelector
                              idPrefix="bjj"
                              value={bjjRpe}
                              onChange={setBjjRpe}
                            />
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                )}
                  </>
                )}
              </motion.div>
            </AnimatePresence>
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
                  className="flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center text-[var(--text-secondary)] active:scale-[0.97] disabled:active:scale-100"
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
                className={`min-h-[44px] shrink-0 cursor-pointer rounded-full border px-3.5 text-[12px] font-semibold transition-colors active:scale-[0.97] disabled:active:scale-100 ${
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
                    className={`min-h-[44px] shrink-0 cursor-pointer rounded-full border px-3.5 text-[12px] font-semibold capitalize transition-colors active:scale-[0.97] disabled:active:scale-100 ${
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
                        className="flex min-h-[68px] w-full cursor-pointer items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-2.5 text-left transition-colors hover:bg-[var(--surface-3)] active:scale-[0.99] disabled:active:scale-100"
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
                {modality === "cardio"
                  ? "Cardio concluído!"
                  : modality === "jiujitsu"
                    ? "Tatame pago!"
                    : "Treino concluído!"}
              </p>
              <p className="font-lcd mt-0.5 text-[12px] text-[var(--text-secondary)]">
                {modality === "cardio"
                  ? `${formatMmSs(effectiveCardioSeconds)} · ${
                      cardioDistanceNum > 0
                        ? `${cardioDistanceNum.toFixed(1).replace(/\.0$/, "")} km`
                        : selectedCardioActivity.label
                    } · ${effectiveCardioCalories} kcal`
                  : modality === "jiujitsu"
                    ? `${formatMmSs(activeDurationSeconds)} · ${
                        bjjStyle === "nogi" ? "No-Gi" : "Gi"
                      } · ${bjjRoundsCompleted} rounds · ${bjjSubmissions} fin.`
                    : `${formatMmSs(activeDurationSeconds)} · ${stats.liveVolumeKg.toFixed(0)} kg · ${stats.completedWorkingSets} séries válidas`}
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
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setTitleCustomized(true);
                  }}
                  className="mt-1 min-h-[44px] w-full bg-transparent text-[16px] font-semibold text-[var(--text-primary)] focus:outline-none focus-visible:outline-none"
                />
              </div>

              {modality === "strength" && (
                <>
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
                </>
              )}

              {modality === "cardio" && (
                <>
                  <div className="flex items-center justify-between px-4 py-3 text-[14px]">
                    <span className="text-[var(--text-secondary)]">Atividade</span>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {selectedCardioActivity.label}
                      {cardioInclineOrLevel.trim()
                        ? ` · ${cardioInclineOrLevel.trim()}`
                        : ""}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3 text-[14px]">
                    <span className="text-[var(--text-secondary)]">
                      Duração & Distância
                    </span>
                    <span className="font-lcd font-bold text-[var(--text-primary)]">
                      {formatMmSs(effectiveCardioSeconds)}
                      {cardioDistanceNum > 0
                        ? ` · ${cardioDistanceNum.toFixed(1).replace(/\.0$/, "")} km`
                        : ""}
                      {cardioPaceLabel ? ` (${cardioPaceLabel})` : ""}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3 text-[14px]">
                    <span className="text-[var(--text-secondary)]">
                      Calorias & Zona
                    </span>
                    <span className="font-lcd font-bold text-[var(--accent-mint-text)]">
                      {effectiveCardioCalories} kcal
                      {cardioZone ? ` · ${cardioZone}` : ""}
                      {cardioRpe ? ` · RPE ${cardioRpe}` : ""}
                    </span>
                  </div>
                </>
              )}

              {modality === "jiujitsu" && (
                <>
                  <div className="flex items-center justify-between px-4 py-3 text-[14px]">
                    <span className="text-[var(--text-secondary)]">
                      Estilo & Formato
                    </span>
                    <span className="font-semibold text-[var(--text-primary)]">
                      {bjjStyle === "nogi" ? "No-Gi" : "Gi (Kimono)"} ·{" "}
                      {selectedBjjTypeLabel}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3 text-[14px]">
                    <span className="text-[var(--text-secondary)]">
                      Rounds & Duração
                    </span>
                    <span className="font-lcd font-bold text-[var(--accent-mint-text)]">
                      {bjjRoundsCompleted} rounds ({bjjRoundMinutes}m) ·{" "}
                      {formatMmSs(activeDurationSeconds)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between px-4 py-3 text-[14px]">
                    <span className="text-[var(--text-secondary)]">Finalizações</span>
                    <span className="font-lcd font-bold text-[var(--text-primary)]">
                      {bjjSubmissions}
                    </span>
                  </div>
                  {(bjjFocuses.length > 0 || bjjRpe !== null) && (
                    <div className="flex items-center justify-between px-4 py-3 text-[14px]">
                      <span className="text-[var(--text-secondary)]">Foco & RPE</span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        {bjjFocuses.length > 0 ? bjjFocuses.join(" · ") : "Livre"}
                        {bjjRpe ? ` · RPE ${bjjRpe}` : ""}
                      </span>
                    </div>
                  )}
                </>
              )}
            </GroupedSection>

            <GroupedSection title="Observações e foto">
              <div className="p-4">
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={notesPlaceholder}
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
                    className="min-h-[44px] min-w-[44px] cursor-pointer px-3 text-[13px] font-medium text-[var(--status-danger)] active:scale-[0.97] disabled:active:scale-100"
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
              className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
            >
              <AppIcon name="checkCircle" filled size={18} />
              <span>{saving ? "Salvando treino..." : "Salvar Treino"}</span>
            </button>
          </div>
        )}
      </div>
    </SpringSheet>

      <WorkoutCompleteModal
        open={Boolean(completeData)}
        data={completeData}
        onClose={() => setCompleteData(null)}
        onSharedToFeed={() => {
          setCompleteData((prev) =>
            prev ? { ...prev, sharedToFeed: true } : prev
          );
          if (completeData) {
            onSaved?.(completeData.session);
          }
        }}
      />
    </>
  );
}
