import type { ApolloState } from "@/components/apollo/apollo-map";
import type { AppAccentId, AvatarRingColorId } from "@/lib/theme/appearance";

export interface MealOptionItem {
  id: string;
  title: string;
  items: string[];
  estCalories: number | null;
  estProteinG: number | null;
  estCarbsG: number | null;
  estFatG: number | null;
}

export interface MealSlotItem {
  id: string;
  name: string;
  timeHint: string | null;
  sortOrder: number;
  dailyLimit: number;
  options: MealOptionItem[];
}

export interface MealLogItem {
  id: string;
  slotId: string | null;
  optionId: string | null;
  customTitle: string | null;
  isFreeMeal: boolean;
  photoUrl: string | null;
  loggedDate: string;
  createdAt: string;
}

export interface WorkoutRoutineExercise {
  id: string;
  name: string;
  muscleGroup: string | null;
  targetSets: number;
  targetReps: string;
  restSeconds: number;
  isOpenSlot: boolean;
  notes: string | null;
}

export interface WorkoutRoutineDay {
  id: string;
  dayOfWeek: number | null;
  label: string;
  focusMuscles: string[];
  mirrorsDayId: string | null;
  sortOrder?: number;
  exercises: WorkoutRoutineExercise[];
}

export type WorkoutModality = "strength" | "cardio" | "jiujitsu";

export interface CardioWorkoutDetails {
  activity?: string;
  distanceKm?: number | null;
  caloriesKcal?: number | null;
  avgHeartRateZone?: "Z1" | "Z2" | "Z3" | "Z4" | "Z5" | null;
  inclineOrLevel?: string | null;
  rpe?: number | null;
}

export interface JiuJitsuWorkoutDetails {
  style?: "gi" | "nogi";
  sessionType?: "technique_spar" | "sparring" | "drills" | "open_mat";
  focus?: string | null;
  rounds?: number | null;
  roundMinutes?: number | null;
  restMinutes?: number | null;
  submissions?: number | null;
  rpe?: number | null;
}

export type WorkoutSessionDetails = CardioWorkoutDetails | JiuJitsuWorkoutDetails | Record<string, unknown>;

export interface WorkoutSetRecord {
  id: string;
  exerciseId: string | null;
  exerciseName: string;
  setNumber: number;
  isWarmup: boolean;
  weightKg: number;
  reps: number;
  completed: boolean;
}

export interface WorkoutSessionRecord {
  id: string;
  dayId: string | null;
  modality?: WorkoutModality;
  details?: WorkoutSessionDetails | null;
  title: string;
  startedAt: string;
  finishedAt: string | null;
  durationSeconds: number | null;
  totalVolumeKg: number;
  photoUrl: string | null;
  notes: string | null;
  sets: WorkoutSetRecord[];
}

export interface PreviousExerciseSet {
  exerciseName: string;
  setNumber: number;
  weightKg: number;
  reps: number;
  sessionStartedAt: string;
}

export interface StreakWeekDay {
  date: string;
  label: string;
  isToday: boolean;
  meCompleted: boolean;
  partnerCompleted: boolean;
}

export interface TodaySummaryResponse {
  localDate: string;
  dayOfWeek: number;
  timezone: string;
  paired: boolean;
  apolloState: ApolloState;
  user: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    accentColor?: AppAccentId;
    avatarRingColor?: AvatarRingColorId;
    dailyWaterGoalMl: number;
    dailyKcalTarget: number | null;
    onboardingCompleted: boolean;
  };
  streak: {
    me: {
      currentStreak: number;
      longestStreak: number;
      freezeTokens: number;
      lastCompletedDate: string | null;
      completedToday: boolean;
    };
    partner: {
      id: string;
      displayName: string;
      avatarUrl: string | null;
      avatarRingColor?: AvatarRingColorId;
      currentStreak: number;
      longestStreak: number;
      freezeTokens: number;
      lastCompletedDate: string | null;
      completedToday: boolean;
    } | null;
    coupleStreak: number;
    lastBothCompletedDate: string | null;
    weekDays?: StreakWeekDay[];
  };
  diet: {
    planId: string | null;
    totalActiveSlots: number;
    requiredSlotsForCompletion: number;
    loggedSlotsCount: number;
    freeMealsToday: number;
    freeMealsUsedThisWeek: number;
    weeklyFreeMealsLimit: number;
    slots: MealSlotItem[];
    logs: MealLogItem[];
  };
  water: {
    totalMl: number;
    goalMl: number;
  };
  workout: {
    routineName: string | null;
    hasScheduledWorkoutToday: boolean;
    scheduledDays: WorkoutRoutineDay[];
    partnerWorkoutsToday?: number;
    finishedSessionsToday: Array<{
      id: string;
      dayId: string | null;
      modality?: WorkoutModality;
      details?: WorkoutSessionDetails | null;
      title: string;
      startedAt: string;
      finishedAt: string;
      durationSeconds: number | null;
      totalVolumeKg: number;
      photoUrl: string | null;
    }>;
  };
  completion: {
    completed: boolean;
    mealCompleted: boolean;
    workoutCompleted: boolean;
  };
}

export interface DietDayResponse {
  date: string;
  localDate: string;
  isToday: boolean;
  paired: boolean;
  plan: {
    id: string;
    rawText: string;
    weeklyFreeMealsLimit: number;
    slots: MealSlotItem[];
  } | null;
  logs: MealLogItem[];
  loggedSlotsCount: number;
  totalActiveSlots: number;
  requiredSlotsForCompletion: number;
  freeMealsUsedThisWeek: number;
  weeklyFreeMealsLimit: number;
  water: {
    totalMl: number;
    goalMl: number;
  };
}

export interface WorkoutRoutineResponse {
  localDate: string;
  dayOfWeek: number;
  paired: boolean;
  routine: {
    id: string;
    name: string;
    rawText: string;
    days: WorkoutRoutineDay[];
  } | null;
}

export interface NotificationPrefs {
  mealReminders: string[];
  streakWarningHour: number;
  pushPartnerEvents: boolean;
}

export interface HabitDayRecord {
  date: string;
  label: string;
  dayNumber: number;
  completed: boolean;
  isToday: boolean;
}

export interface MeProfileResponse {
  user: {
    id: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
    accentColor?: AppAccentId;
    avatarRingColor?: AvatarRingColorId;
    timezone: string;
    dailyWaterGoalMl: number;
    dailyKcalTarget: number | null;
    notificationPrefs: Partial<NotificationPrefs>;
    onboardingCompleted: boolean;
    createdAt: string;
  };
  coupleId: string | null;
  couple: {
    id: string;
    paired: boolean;
    coupleStreak: number;
    lastBothCompletedDate: string | null;
    pendingInviteCode?: string | null;
    partner: {
      id: string;
      displayName: string | null;
      avatarUrl: string | null;
      avatarRingColor?: AvatarRingColorId;
    } | null;
  } | null;
  habitDays?: HabitDayRecord[];
}

export type ReactionType = "flame" | "clap" | "heart" | "flex";
export type FeedPostType = "meal" | "workout" | "streak" | "chat";

export interface FeedReactionSummary {
  reaction: ReactionType;
  count: number;
  reactedByMe: boolean;
}

export interface FeedCommentItem {
  id: string;
  postId: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  body: string;
  createdAt: string;
}

export interface FeedPostClientItem {
  id: string;
  coupleId: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  authorRingColor?: AvatarRingColorId;
  postType: FeedPostType;
  refId: string | null;
  caption: string | null;
  mediaUrl: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  reactions: FeedReactionSummary[];
  comments?: FeedCommentItem[];
}

