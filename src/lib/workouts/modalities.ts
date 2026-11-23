import type {
  CardioWorkoutDetails,
  JiuJitsuWorkoutDetails,
  WorkoutModality,
  WorkoutSessionDetails,
  WorkoutSessionRecord,
} from "@/lib/types/app";

export const WORKOUT_MODALITIES: ReadonlyArray<{
  id: WorkoutModality;
  label: string;
  shortLabel: string;
  subtitle: string;
  defaultTitle: string;
}> = [
  {
    id: "strength",
    label: "Musculação",
    shortLabel: "Musculação",
    subtitle: "Séries, cargas e descanso",
    defaultTitle: "Musculação Livre",
  },
  {
    id: "cardio",
    label: "Cardio",
    shortLabel: "Cardio",
    subtitle: "Corrida, bike, escada e zona FC",
    defaultTitle: "Cardio",
  },
  {
    id: "jiujitsu",
    label: "Jiu-Jitsu",
    shortLabel: "Jiu-Jitsu",
    subtitle: "Gi/No-Gi, rounds no tatame e rola",
    defaultTitle: "Treino de Jiu-Jitsu",
  },
];

export const CARDIO_ACTIVITIES: ReadonlyArray<{
  id: string;
  label: string;
  kcalPerMin: number;
  supportsDistance: boolean;
}> = [
  { id: "corrida", label: "Corrida", kcalPerMin: 10.5, supportsDistance: true },
  { id: "escada", label: "Escada", kcalPerMin: 9.5, supportsDistance: false },
  { id: "bike", label: "Bike", kcalPerMin: 8.5, supportsDistance: true },
  { id: "esteira", label: "Esteira", kcalPerMin: 8.8, supportsDistance: true },
  { id: "caminhada", label: "Caminhada", kcalPerMin: 5.0, supportsDistance: true },
  { id: "natacao", label: "Natação", kcalPerMin: 9.2, supportsDistance: true },
  { id: "hiit", label: "HIIT / Remo", kcalPerMin: 11.0, supportsDistance: false },
];

export const CARDIO_HEART_ZONES: ReadonlyArray<{
  id: "Z1" | "Z2" | "Z3" | "Z4" | "Z5";
  label: string;
  hint: string;
}> = [
  { id: "Z1", label: "Z1", hint: "Leve" },
  { id: "Z2", label: "Z2", hint: "Aeróbico" },
  { id: "Z3", label: "Z3", hint: "Moderado" },
  { id: "Z4", label: "Z4", hint: "Limiar" },
  { id: "Z5", label: "Z5", hint: "Máximo" },
];

export const JIUJITSU_SESSION_TYPES: ReadonlyArray<{
  id: NonNullable<JiuJitsuWorkoutDetails["sessionType"]>;
  label: string;
}> = [
  { id: "technique_spar", label: "Técnica + Rola" },
  { id: "sparring", label: "Só Rola" },
  { id: "drills", label: "Drills" },
  { id: "open_mat", label: "Open Mat" },
];

export const JIUJITSU_FOCUS_OPTIONS: ReadonlyArray<string> = [
  "Guarda",
  "Passagem",
  "Quedas",
  "Finalizações",
  "Costas",
  "Defesa",
];

export function normalizeWorkoutModality(value: unknown): WorkoutModality {
  if (value === "cardio" || value === "jiujitsu" || value === "strength") {
    return value;
  }
  return "strength";
}

export function getModalityLabel(modality: WorkoutModality): string {
  switch (modality) {
    case "cardio":
      return "Cardio";
    case "jiujitsu":
      return "Jiu-Jitsu";
    default:
      return "Musculação";
  }
}

export function formatPaceMinPerKm(
  durationSeconds: number | null | undefined,
  distanceKm: number | null | undefined
): string | null {
  if (!durationSeconds || durationSeconds <= 0 || !distanceKm || distanceKm <= 0.05) {
    return null;
  }
  const totalSecPerKm = durationSeconds / distanceKm;
  if (!Number.isFinite(totalSecPerKm) || totalSecPerKm <= 0 || totalSecPerKm > 3600) {
    return null;
  }
  const mins = Math.floor(totalSecPerKm / 60);
  const secs = Math.round(totalSecPerKm % 60);
  const adjustedMins = secs === 60 ? mins + 1 : mins;
  const adjustedSecs = secs === 60 ? 0 : secs;
  return `${adjustedMins}:${String(adjustedSecs).padStart(2, "0")} /km`;
}

export function estimateCardioCalories(
  activityId: string,
  durationMinutes: number,
  rpe?: number | null
): number {
  const act =
    CARDIO_ACTIVITIES.find((a) => a.id === activityId || a.label.toLowerCase() === activityId.toLowerCase()) ??
    CARDIO_ACTIVITIES[0];
  const rpeFactor = rpe ? 0.78 + rpe * 0.035 : 1;
  return Math.max(0, Math.round(Math.max(1, durationMinutes) * act.kcalPerMin * rpeFactor));
}

export function parseSessionDetails(
  modality: WorkoutModality,
  raw: unknown
): WorkoutSessionDetails {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  if (modality === "cardio") {
    const cardio: CardioWorkoutDetails = {};
    if (typeof obj.activity === "string" && obj.activity.trim()) {
      cardio.activity = obj.activity.trim();
    }
    if (typeof obj.distanceKm === "number" && Number.isFinite(obj.distanceKm)) {
      cardio.distanceKm = obj.distanceKm;
    }
    if (typeof obj.caloriesKcal === "number" && Number.isFinite(obj.caloriesKcal)) {
      cardio.caloriesKcal = obj.caloriesKcal;
    }
    if (
      obj.avgHeartRateZone === "Z1" ||
      obj.avgHeartRateZone === "Z2" ||
      obj.avgHeartRateZone === "Z3" ||
      obj.avgHeartRateZone === "Z4" ||
      obj.avgHeartRateZone === "Z5"
    ) {
      cardio.avgHeartRateZone = obj.avgHeartRateZone;
    }
    if (typeof obj.inclineOrLevel === "string" && obj.inclineOrLevel.trim()) {
      cardio.inclineOrLevel = obj.inclineOrLevel.trim();
    }
    if (typeof obj.rpe === "number" && Number.isFinite(obj.rpe)) {
      cardio.rpe = obj.rpe;
    }
    return cardio;
  }

  if (modality === "jiujitsu") {
    const bjj: JiuJitsuWorkoutDetails = {};
    if (obj.style === "gi" || obj.style === "nogi") {
      bjj.style = obj.style;
    }
    if (
      obj.sessionType === "technique_spar" ||
      obj.sessionType === "sparring" ||
      obj.sessionType === "drills" ||
      obj.sessionType === "open_mat"
    ) {
      bjj.sessionType = obj.sessionType;
    }
    if (typeof obj.focus === "string" && obj.focus.trim()) {
      bjj.focus = obj.focus.trim();
    }
    if (typeof obj.rounds === "number" && Number.isFinite(obj.rounds)) {
      bjj.rounds = obj.rounds;
    }
    if (typeof obj.roundMinutes === "number" && Number.isFinite(obj.roundMinutes)) {
      bjj.roundMinutes = obj.roundMinutes;
    }
    if (typeof obj.restMinutes === "number" && Number.isFinite(obj.restMinutes)) {
      bjj.restMinutes = obj.restMinutes;
    }
    if (typeof obj.submissions === "number" && Number.isFinite(obj.submissions)) {
      bjj.submissions = obj.submissions;
    }
    if (typeof obj.rpe === "number" && Number.isFinite(obj.rpe)) {
      bjj.rpe = obj.rpe;
    }
    return bjj;
  }

  return {};
}

export function formatWorkoutSessionSummary(session: {
  modality?: WorkoutModality | null;
  durationSeconds?: number | null;
  totalVolumeKg?: number | null;
  setsCount?: number;
  sets?: WorkoutSessionRecord["sets"];
  details?: WorkoutSessionDetails | null;
}): {
  primaryMetric: string;
  secondaryMetric: string;
} {
  const modality = normalizeWorkoutModality(session.modality);
  const mins =
    session.durationSeconds && session.durationSeconds > 0
      ? Math.max(1, Math.round(session.durationSeconds / 60))
      : null;
  const durationLabel = mins ? `${mins} min` : "Concluído";

  if (modality === "cardio") {
    const d = (session.details ?? {}) as CardioWorkoutDetails;
    const distanceLabel =
      typeof d.distanceKm === "number" && d.distanceKm > 0
        ? `${d.distanceKm.toFixed(1).replace(/\.0$/, "")} km`
        : durationLabel;
    const secondaryParts = [
      typeof d.distanceKm === "number" && d.distanceKm > 0 ? durationLabel : null,
      typeof d.caloriesKcal === "number" && d.caloriesKcal > 0
        ? `${Math.round(d.caloriesKcal)} kcal`
        : null,
      d.avgHeartRateZone ?? null,
    ].filter(Boolean);
    return {
      primaryMetric: distanceLabel,
      secondaryMetric: secondaryParts.join(" · ") || "Cardio",
    };
  }

  if (modality === "jiujitsu") {
    const d = (session.details ?? {}) as JiuJitsuWorkoutDetails;
    const styleLabel = d.style === "nogi" ? "No-Gi" : "Gi";
    const roundsLabel =
      typeof d.rounds === "number" && d.rounds > 0
        ? `${d.rounds} ${d.rounds === 1 ? "round" : "rounds"}`
        : durationLabel;
    const secondaryParts = [
      styleLabel,
      typeof d.rounds === "number" && d.rounds > 0 ? durationLabel : null,
      d.focus ?? null,
    ].filter(Boolean);
    return {
      primaryMetric: roundsLabel,
      secondaryMetric: secondaryParts.join(" · "),
    };
  }

  const vol = Math.round(session.totalVolumeKg ?? 0);
  const completedSets =
    session.setsCount ??
    (Array.isArray(session.sets)
      ? session.sets.filter((s) => s.completed).length
      : 0);

  return {
    primaryMetric: `${vol} kg`,
    secondaryMetric:
      completedSets > 0
        ? `${completedSets} ${completedSets === 1 ? "série" : "séries"} · ${durationLabel}`
        : durationLabel,
  };
}

