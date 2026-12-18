export type BjjBelt = "white" | "blue" | "purple" | "brown" | "black";

export const BJJ_BELT_ORDER: readonly BjjBelt[] = [
  "white",
  "blue",
  "purple",
  "brown",
  "black",
];

export const BJJ_BELT_LABELS: Record<BjjBelt, string> = {
  white: "Faixa Branca Adulto",
  blue: "Faixa Azul Adulto",
  purple: "Faixa Roxa Adulto",
  brown: "Faixa Marrom Adulto",
  black: "Faixa Preta Adulto",
};

export const BJJ_BELT_DEFAULTS: Record<
  BjjBelt,
  { minDaysInDegree: number; targetClassesInDegree: number; minClassesPerValidWeek: number }
> = {
  white: { minDaysInDegree: 60, targetClassesInDegree: 30, minClassesPerValidWeek: 2 },
  blue: { minDaysInDegree: 140, targetClassesInDegree: 40, minClassesPerValidWeek: 2 },
  purple: { minDaysInDegree: 140, targetClassesInDegree: 45, minClassesPerValidWeek: 2 },
  brown: { minDaysInDegree: 112, targetClassesInDegree: 45, minClassesPerValidWeek: 2 },
  black: { minDaysInDegree: 365, targetClassesInDegree: 100, minClassesPerValidWeek: 2 },
};

export interface BjjGraduationProfile {
  belt: BjjBelt;
  stripes: number;
  lastPromotionDate: string; // YYYY-MM-DD
  baselineTotalClasses: number;
  baselineClassesInDegree: number;
  minDaysInDegree: number;
  targetClassesInDegree: number;
  minClassesPerValidWeek: number;
  competitionsCount: number;
  instructorName: string | null;
  academyName: string | null;
  remindersEnabled: boolean;
  reminderDays: number[]; // 0 = Sun .. 6 = Sat
  reminderHour: number;
  reminderMinute: number;
}

export interface BjjGraduationHistoryItem {
  id: string;
  belt: BjjBelt;
  stripes: number;
  promotedOn: string;
  instructorName: string | null;
  notes: string | null;
  classesAtPromotion: number | null;
  createdAt: string;
}

export interface BjjGraduationProgress {
  beltLabel: string;
  degreeLabel: string;
  nextMilestoneLabel: string;
  nextBelt: BjjBelt | null;
  nextStripes: number;
  futureBelts: Array<{ belt: BjjBelt; label: string }>;
  totalClasses: number;
  loggedTotalClasses: number;
  loggedClassesInDegree: number;
  classesInCurrentDegree: number;
  targetClassesInDegree: number;
  classesRemaining: number;
  daysInCurrentDegree: number;
  minDaysInDegree: number;
  daysRemaining: number;
  targetValidWeeks: number;
  validWeeksCount: number;
  classesThisWeek: number;
  minClassesPerValidWeek: number;
  classesRemainingThisWeek: number;
  daysProgressPct: number;
  classesProgressPct: number;
  lastSessionDate: string | null;
  isReadyForPromotion: boolean;
}

export interface BjjGraduationPayload {
  configured: boolean;
  todayLocalDate: string;
  profile: BjjGraduationProfile;
  progress: BjjGraduationProgress;
  history: BjjGraduationHistoryItem[];
}

export interface BjjWorkoutProgressSnapshot {
  configured: boolean;
  belt: BjjBelt;
  stripes: number;
  nextMilestoneLabel: string;
  totalClasses: number;
  classesInCurrentDegree: number;
  targetClassesInDegree: number;
  classesRemaining: number;
  daysInCurrentDegree: number;
  minDaysInDegree: number;
  daysRemaining: number;
  validWeeksCount: number;
  targetValidWeeks: number;
  classesThisWeek: number;
  minClassesPerValidWeek: number;
  isReadyForPromotion: boolean;
}

