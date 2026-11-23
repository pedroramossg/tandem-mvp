import type { WorkoutModality } from "@/lib/types/app";

export const ACTIVE_TIMER_STORAGE_KEY = "tandem:active-timer:v1";
export const ACTIVE_TIMER_SYNC_EVENT = "tandem-active-timer-sync";

export interface PersistedActiveTimerState {
  modality: WorkoutModality;
  cardioActivityId: string;
  bjjStyle: "gi" | "nogi";
  startedAtIso: string;
  /** Live workout stopwatch state (wall-clock accurate across TikTok / background switches). */
  running: boolean;
  anchorStartedMs: number | null;
  accumulatedMs: number;
  /** Optional countdown target in seconds (`0` = count-up stopwatch). */
  targetSeconds: number;
}

export function computeWallClockElapsedSeconds(
  state: Pick<
    PersistedActiveTimerState,
    "running" | "anchorStartedMs" | "accumulatedMs"
  >,
  nowMs: number = Date.now()
): number {
  const activeDeltaMs =
    state.running && state.anchorStartedMs !== null
      ? Math.max(0, nowMs - state.anchorStartedMs)
      : 0;
  return Math.max(0, Math.floor((state.accumulatedMs + activeDeltaMs) / 1000));
}

export function computeTimerClockView(
  state: Pick<
    PersistedActiveTimerState,
    "running" | "anchorStartedMs" | "accumulatedMs" | "targetSeconds"
  >,
  nowMs: number = Date.now()
): {
  elapsedSeconds: number;
  displaySeconds: number;
  remainingSeconds: number;
  progressFraction: number;
  isCountdown: boolean;
  isTargetReached: boolean;
  estimatedEndLabel: string | null;
} {
  const elapsedSeconds = computeWallClockElapsedSeconds(state, nowMs);
  const target = Math.max(0, Math.floor(state.targetSeconds));
  const isCountdown = target > 0;

  if (!isCountdown) {
    // 60-second sweeping lap ring when using free count-up stopwatch
    const lapFraction = (elapsedSeconds % 60) / 60;
    return {
      elapsedSeconds,
      displaySeconds: elapsedSeconds,
      remainingSeconds: 0,
      progressFraction: elapsedSeconds === 0 ? 0 : lapFraction || 1,
      isCountdown: false,
      isTargetReached: false,
      estimatedEndLabel: null,
    };
  }

  const remainingSeconds = Math.max(0, target - elapsedSeconds);
  const isTargetReached = elapsedSeconds >= target;
  const progressFraction = Math.max(
    0,
    Math.min(1, remainingSeconds / target)
  );

  let estimatedEndLabel: string | null = null;
  if (state.running && remainingSeconds > 0) {
    try {
      const endDate = new Date(nowMs + remainingSeconds * 1000);
      estimatedEndLabel = new Intl.DateTimeFormat("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      }).format(endDate);
    } catch {
      estimatedEndLabel = null;
    }
  }

  return {
    elapsedSeconds,
    displaySeconds: remainingSeconds,
    remainingSeconds,
    progressFraction,
    isCountdown: true,
    isTargetReached,
    estimatedEndLabel,
  };
}

export function formatClockDisplay(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function readPersistedActiveTimer(): PersistedActiveTimerState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_TIMER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedActiveTimerState>;
    if (!parsed || typeof parsed !== "object") return null;
    if (
      parsed.modality !== "strength" &&
      parsed.modality !== "cardio" &&
      parsed.modality !== "jiujitsu"
    ) {
      return null;
    }
    return {
      modality: parsed.modality,
      cardioActivityId:
        typeof parsed.cardioActivityId === "string"
          ? parsed.cardioActivityId
          : "corrida",
      bjjStyle: parsed.bjjStyle === "nogi" ? "nogi" : "gi",
      startedAtIso:
        typeof parsed.startedAtIso === "string"
          ? parsed.startedAtIso
          : new Date().toISOString(),
      running: Boolean(parsed.running),
      anchorStartedMs:
        typeof parsed.anchorStartedMs === "number" ? parsed.anchorStartedMs : null,
      accumulatedMs:
        typeof parsed.accumulatedMs === "number" && parsed.accumulatedMs >= 0
          ? parsed.accumulatedMs
          : 0,
      targetSeconds:
        typeof parsed.targetSeconds === "number" && parsed.targetSeconds >= 0
          ? parsed.targetSeconds
          : 0,
    };
  } catch {
    return null;
  }
}

export function writePersistedActiveTimer(
  state: PersistedActiveTimerState | null
): void {
  if (typeof window === "undefined") return;
  try {
    if (state) {
      window.localStorage.setItem(
        ACTIVE_TIMER_STORAGE_KEY,
        JSON.stringify(state)
      );
    } else {
      window.localStorage.removeItem(ACTIVE_TIMER_STORAGE_KEY);
    }
    window.dispatchEvent(new CustomEvent(ACTIVE_TIMER_SYNC_EVENT));
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
}

