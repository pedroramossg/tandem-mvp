"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { DietQuickActionFab } from "@/components/diet/DietQuickActionFab";
import {
  DietSearchFoodSheet,
  type DietSearchFoodSubmission,
} from "@/components/diet/DietSearchFoodSheet";
import { emitStreakCelebration } from "@/components/streak/StreakCelebrationModal";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { AppIcon, IconSwap } from "@/components/ui/AppIcon";
import { GroupedRow, GroupedSection } from "@/components/ui/GroupedSection";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { StickyHeader } from "@/components/ui/StickyHeader";
import { uploadCouplePhoto } from "@/lib/client/upload-photo";
import { safeRandomUuid } from "@/lib/client-uuid";
import {
  computeOptionMacros,
  estimateIngredientMacros,
} from "@/lib/diet/macro-analyzer";
import {
  getLocalHourDecimal,
  resolveNextMealSlot,
  resolveRecipeVisual,
} from "@/lib/diet/meal-helpers";
import { showApolloError, showApolloSuccess, showApolloThinking } from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import type {
  DietDayResponse,
  MealLogItem,
  MealOptionItem,
  MealSlotItem,
} from "@/lib/types/app";

function shiftIsoDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
  const next = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return next.toISOString().slice(0, 10);
}

function formatDaySelectorLabel(dateStr: string, localDate: string): string {
  if (dateStr === localDate) return "Hoje";
  if (dateStr === shiftIsoDate(localDate, -1)) return "Ontem";
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      timeZone: "UTC",
    }).format(new Date(`${dateStr}T12:00:00Z`));
  } catch {
    return dateStr;
  }
}

function makeIdempotencyKey(): string {
  return safeRandomUuid();
}

export default function DietaPage() {
  const router = useRouter();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [data, setData] = useState<DietDayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Sheet state for Recipe Detail / optional photo + shareToFeed or Refeição Livre
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetMode, setSheetMode] = useState<"option" | "free">("option");
  const [activeSlot, setActiveSlot] = useState<MealSlotItem | null>(null);
  const [activeOption, setActiveOption] = useState<MealOptionItem | null>(null);
  const [freeTitle, setFreeTitle] = useState("Refeição Livre");
  const [caption, setCaption] = useState("");
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [shareToFeed, setShareToFeed] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [searchSheetOpen, setSearchSheetOpen] = useState(false);
  const [searchSheetInitialMode, setSearchSheetInitialMode] = useState<
    "search" | "create"
  >("search");
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const deletingIdsRef = useRef<Set<string>>(new Set());
  const submittingFreeRef = useRef(false);
  const waterAddingRef = useRef(false);
  const loggingSearchedFoodRef = useRef(false);

  const schedule = useMemo(
    () => resolveNextMealSlot(data?.plan?.slots ?? [], data?.logs ?? [], getLocalHourDecimal()),
    [data]
  );

  const activeVisual = useMemo(() => {
    if (sheetMode !== "option" || !activeSlot || !activeOption) return null;
    return resolveRecipeVisual(activeSlot.name, activeOption);
  }, [sheetMode, activeSlot, activeOption]);

  const scrollToSlot = (slotId: string) => {
    triggerHaptic("light");
    const target = document.getElementById(`meal-slot-${slotId}`);
    if (target) {
      target.scrollIntoView({
        behavior: prefersReducedMotion ? "auto" : "smooth",
        block: "center",
      });
    }
  };

  const loadDay = useCallback(
    async (targetDate: string | null) => {
      setLoading(true);
      try {
        const qs = targetDate ? `?date=${encodeURIComponent(targetDate)}` : "";
        const res = await fetch(`/api/diet/logs${qs}`, { cache: "no-store" });
        if (res.status === 401) {
          router.replace("/login");
          return;
        }
        if (!res.ok) {
          setErrorBanner("Não foi possível carregar sua dieta.");
          return;
        }
        const json = (await res.json()) as DietDayResponse;
        setData(json);
        if (!targetDate) {
          setSelectedDate(json.date);
        }
        setErrorBanner(null);
      } catch {
        setErrorBanner("Falha de conexão ao carregar dieta.");
      } finally {
        setLoading(false);
      }
    },
    [router]
  );

  useEffect(() => {
    void loadDay(selectedDate);
  }, [loadDay, selectedDate]);

  const recalcLoggedCount = (
    logs: MealLogItem[],
    slots: MealSlotItem[]
  ): number => {
    const validIds = new Set(slots.map((s) => s.id));
    return new Set(
      logs
        .filter((l) => !l.isFreeMeal && l.slotId && validIds.has(l.slotId))
        .map((l) => l.slotId as string)
    ).size;
  };

  const handleQuickLogOption = async (
    slot: MealSlotItem,
    option: MealOptionItem,
    extra?: { photoUrl?: string | null; shareToFeed?: boolean; caption?: string | null }
  ) => {
    if (!data) return;
    const lockKey = `${slot.id}:${option.id}`;
    if (inFlightKeysRef.current.has(lockKey)) return;
    setErrorBanner(null);

    if (!data.isToday) {
      triggerHaptic("error");
      showApolloError("Volte para Hoje para registrar novas refeições.");
      return;
    }

    if (!data.paired) {
      triggerHaptic("error");
      showApolloError("Conecte seu par no Perfil para registrar refeições.");
      return;
    }

    inFlightKeysRef.current.add(lockKey);
    const idempotencyKey = makeIdempotencyKey();
    const tempId = `temp-${idempotencyKey}`;
    const optimisticLog: MealLogItem = {
      id: tempId,
      slotId: slot.id,
      optionId: option.id,
      customTitle: option.title,
      isFreeMeal: false,
      photoUrl: extra?.photoUrl ?? null,
      loggedDate: data.date,
      createdAt: new Date().toISOString(),
    };

    const previousSnapshot = data;
    const nextLogs = [...data.logs, optimisticLog];
    setData({
      ...data,
      logs: nextLogs,
      loggedSlotsCount: recalcLoggedCount(nextLogs, data.plan?.slots ?? []),
    });
    triggerHaptic("confirm");
    showApolloThinking(`Registrando ${slot.name}...`);

    try {
      const res = await fetch("/api/diet/logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: slot.id,
          optionId: option.id,
          photoUrl: extra?.photoUrl ?? null,
          shareToFeed: Boolean(extra?.shareToFeed),
          caption: extra?.caption || `${slot.name}: ${option.title}`,
          idempotencyKey,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        log?: MealLogItem;
        deduplicated?: boolean;
        streak?: {
          advanced?: boolean;
          currentStreak?: number;
          coupleStreak?: number;
          coupleAdvanced?: boolean;
          earnedFreezeToken?: boolean;
        } | null;
        error?: string;
      };

      if (!res.ok || !body.log) {
        setData(previousSnapshot);
        triggerHaptic("error");
        showApolloError(body.error || "Não foi possível registrar a refeição.");
        return;
      }

      setData((curr) => {
        if (!curr) return curr;
        const replaced = curr.logs.map((l) => (l.id === tempId ? body.log! : l));
        return {
          ...curr,
          logs: replaced,
          loggedSlotsCount: recalcLoggedCount(replaced, curr.plan?.slots ?? []),
        };
      });
      showApolloSuccess(`${slot.name} registrado!`, "laugh_wave");
      if (body?.streak?.advanced === true) {
        emitStreakCelebration({
          currentStreak: body.streak.currentStreak ?? 1,
          coupleStreak: body.streak.coupleStreak ?? 0,
          coupleAdvanced: Boolean(body.streak.coupleAdvanced),
          earnedFreezeToken: Boolean(body.streak.earnedFreezeToken),
          sourceLabel: "Dieta registrada!",
        });
      }
    } catch {
      setData(previousSnapshot);
      triggerHaptic("error");
      showApolloError("Erro de rede ao registrar refeição.");
    } finally {
      inFlightKeysRef.current.delete(lockKey);
    }
  };

  const handleLogFreeMeal = async () => {
    if (!data || submitting || submittingFreeRef.current) return;
    setErrorBanner(null);

    if (!data.isToday) {
      triggerHaptic("error");
      showApolloError("Volte para Hoje para registrar sua Refeição Livre.");
      return;
    }

    if (!data.paired) {
      triggerHaptic("error");
      showApolloError("Conecte seu par no Perfil para registrar refeições.");
      return;
    }

    const titleText = freeTitle.trim() || "Refeição Livre";
    const idempotencyKey = makeIdempotencyKey();
    const tempId = `temp-${idempotencyKey}`;
    const optimisticLog: MealLogItem = {
      id: tempId,
      slotId: null,
      optionId: null,
      customTitle: titleText,
      isFreeMeal: true,
      photoUrl,
      loggedDate: data.date,
      createdAt: new Date().toISOString(),
    };

    const previousSnapshot = data;
    submittingFreeRef.current = true;
    setSubmitting(true);
    setData({
      ...data,
      logs: [...data.logs, optimisticLog],
      freeMealsUsedThisWeek: data.freeMealsUsedThisWeek + 1,
    });
    triggerHaptic("confirm");
    showApolloThinking("Salvando Refeição Livre...");

    try {
      const res = await fetch("/api/diet/logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          isFreeMeal: true,
          customTitle: titleText,
          photoUrl,
          shareToFeed,
          caption: caption.trim() || titleText,
          idempotencyKey,
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        log?: MealLogItem;
        deduplicated?: boolean;
        streak?: {
          advanced?: boolean;
          currentStreak?: number;
          coupleStreak?: number;
          coupleAdvanced?: boolean;
          earnedFreezeToken?: boolean;
        } | null;
        error?: string;
      };

      if (!res.ok || !body.log) {
        setData(previousSnapshot);
        triggerHaptic("error");
        showApolloError(body.error || "Não foi possível salvar a Refeição Livre.");
        return;
      }

      setData((curr) =>
        curr
          ? {
              ...curr,
              logs: curr.logs.map((l) => (l.id === tempId ? body.log! : l)),
            }
          : curr
      );
      setSheetOpen(false);
      showApolloSuccess("Refeição Livre registrada!", "laugh_wave");
      if (body?.streak?.advanced === true) {
        emitStreakCelebration({
          currentStreak: body.streak.currentStreak ?? 1,
          coupleStreak: body.streak.coupleStreak ?? 0,
          coupleAdvanced: Boolean(body.streak.coupleAdvanced),
          earnedFreezeToken: Boolean(body.streak.earnedFreezeToken),
          sourceLabel: "Dieta registrada!",
        });
      }
    } catch {
      setData(previousSnapshot);
      triggerHaptic("error");
      showApolloError("Falha de conexão ao salvar Refeição Livre.");
    } finally {
      submittingFreeRef.current = false;
      setSubmitting(false);
    }
  };

  const handleDeleteLog = async (log: MealLogItem) => {
    if (!data || log.id.startsWith("temp-") || deletingIdsRef.current.has(log.id)) {
      return;
    }
    deletingIdsRef.current.add(log.id);
    setErrorBanner(null);

    const previousSnapshot = data;
    const nextLogs = data.logs.filter((l) => l.id !== log.id);
    setData({
      ...data,
      logs: nextLogs,
      loggedSlotsCount: recalcLoggedCount(nextLogs, data.plan?.slots ?? []),
      freeMealsUsedThisWeek: log.isFreeMeal
        ? Math.max(0, data.freeMealsUsedThisWeek - 1)
        : data.freeMealsUsedThisWeek,
    });
    triggerHaptic("light");
    showApolloThinking("Removendo registro...");

    try {
      const res = await fetch(
        `/api/diet/logs?id=${encodeURIComponent(log.id)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        setData(previousSnapshot);
        triggerHaptic("error");
        showApolloError("Não foi possível desfazer este registro.");
        return;
      }
      showApolloSuccess("Registro removido.", "laugh_wave");
    } catch {
      setData(previousSnapshot);
      triggerHaptic("error");
      showApolloError("Falha de rede ao desfazer registro.");
    } finally {
      deletingIdsRef.current.delete(log.id);
    }
  };

  const openOptionSheet = (slot: MealSlotItem, option: MealOptionItem) => {
    triggerHaptic("light");
    setSheetMode("option");
    setActiveSlot(slot);
    setActiveOption(option);
    setCaption(`${slot.name}: ${option.title}`);
    setPhotoUrl(null);
    setShareToFeed(Boolean(data?.paired));
    setSheetOpen(true);
  };

  const openFreeMealSheet = () => {
    triggerHaptic("light");
    setSheetMode("free");
    setActiveSlot(null);
    setActiveOption(null);
    setFreeTitle("Refeição Livre");
    setCaption("");
    setPhotoUrl(null);
    setShareToFeed(Boolean(data?.paired));
    setSheetOpen(true);
  };

  const openSearchFoodSheet = (mode: "search" | "create") => {
    triggerHaptic("light");
    setSearchSheetInitialMode(mode);
    setSearchSheetOpen(true);
  };

  const handleAddWaterQuick = async (amountMl = 250) => {
    if (!data || waterAddingRef.current) return;
    setErrorBanner(null);

    if (!data.isToday) {
      triggerHaptic("error");
      showApolloError("Volte para Hoje para registrar água.");
      return;
    }

    waterAddingRef.current = true;
    const previousWater = data.water;
    const optimisticTotal = previousWater.totalMl + amountMl;

    setData((curr) =>
      curr
        ? {
            ...curr,
            water: {
              ...curr.water,
              totalMl: optimisticTotal,
            },
          }
        : curr
    );
    triggerHaptic("confirm");
    showApolloThinking(`Registrando +${amountMl}ml de água...`);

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
        setData((curr) => (curr ? { ...curr, water: previousWater } : curr));
        triggerHaptic("error");
        showApolloError(body.error || "Não foi possível registrar a água.");
        return;
      }

      const nextTotal =
        typeof body.totalMl === "number" ? body.totalMl : optimisticTotal;
      const nextGoal =
        typeof body.goalMl === "number" ? body.goalMl : previousWater.goalMl;

      setData((curr) =>
        curr
          ? {
              ...curr,
              water: {
                totalMl: nextTotal,
                goalMl: nextGoal,
              },
            }
          : curr
      );
      showApolloSuccess(
        `+${amountMl}ml de água! (${nextTotal}/${nextGoal}ml)`,
        "laugh_wave"
      );
    } catch {
      setData((curr) => (curr ? { ...curr, water: previousWater } : curr));
      triggerHaptic("error");
      showApolloError("Erro de rede ao registrar água.");
    } finally {
      waterAddingRef.current = false;
    }
  };

  const handleLogSearchedFood = async ({
    food,
    grams,
    macros,
    slotId,
    isFreeMeal,
    shareToFeed: shouldShare,
  }: DietSearchFoodSubmission): Promise<boolean> => {
    if (!data || loggingSearchedFoodRef.current) return false;
    setErrorBanner(null);

    if (!data.isToday) {
      triggerHaptic("error");
      showApolloError("Volte para Hoje para registrar novas refeições.");
      return false;
    }

    if (!data.paired) {
      triggerHaptic("error");
      showApolloError("Conecte seu par no Perfil para registrar refeições.");
      return false;
    }

    loggingSearchedFoodRef.current = true;
    const customTitle = `${food.name} (${grams}g)`.slice(0, 160);
    const captionText =
      `${food.name} (${grams}g) · ${macros.calories} kcal · P ${macros.proteinG}g · C ${macros.carbsG}g · G ${macros.fatG}g`.slice(
        0,
        500
      );
    const idempotencyKey = makeIdempotencyKey();
    const tempId = `temp-${idempotencyKey}`;
    const resolvedSlotId = isFreeMeal ? null : slotId;

    const optimisticLog: MealLogItem = {
      id: tempId,
      slotId: resolvedSlotId,
      optionId: null,
      customTitle,
      isFreeMeal,
      photoUrl: null,
      loggedDate: data.date,
      createdAt: new Date().toISOString(),
    };

    const previousSnapshot = data;
    const nextLogs = [...data.logs, optimisticLog];
    setData({
      ...data,
      logs: nextLogs,
      loggedSlotsCount: recalcLoggedCount(nextLogs, data.plan?.slots ?? []),
      freeMealsUsedThisWeek: isFreeMeal
        ? data.freeMealsUsedThisWeek + 1
        : data.freeMealsUsedThisWeek,
    });
    triggerHaptic("confirm");
    showApolloThinking(`Adicionando ${food.name}...`);

    try {
      const res = await fetch("/api/diet/logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slotId: resolvedSlotId,
          optionId: null,
          customTitle,
          isFreeMeal,
          shareToFeed: shouldShare,
          caption: captionText,
          idempotencyKey,
          macros: {
            calories: macros.calories,
            proteinG: macros.proteinG,
            carbsG: macros.carbsG,
            fatG: macros.fatG,
            items: [`${grams}g ${food.name}`],
          },
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        log?: MealLogItem;
        deduplicated?: boolean;
        streak?: {
          advanced?: boolean;
          currentStreak?: number;
          coupleStreak?: number;
          coupleAdvanced?: boolean;
          earnedFreezeToken?: boolean;
        } | null;
        error?: string;
      };

      if (!res.ok || !body.log) {
        setData(previousSnapshot);
        triggerHaptic("error");
        showApolloError(body.error || "Não foi possível registrar o alimento.");
        return false;
      }

      setData((curr) => {
        if (!curr) return curr;
        const replaced = curr.logs.map((l) => (l.id === tempId ? body.log! : l));
        return {
          ...curr,
          logs: replaced,
          loggedSlotsCount: recalcLoggedCount(replaced, curr.plan?.slots ?? []),
        };
      });
      showApolloSuccess(`${food.name} adicionado!`, "laugh_wave");
      if (body?.streak?.advanced === true) {
        emitStreakCelebration({
          currentStreak: body.streak.currentStreak ?? 1,
          coupleStreak: body.streak.coupleStreak ?? 0,
          coupleAdvanced: Boolean(body.streak.coupleAdvanced),
          earnedFreezeToken: Boolean(body.streak.earnedFreezeToken),
          sourceLabel: "Dieta registrada!",
        });
      }
      return true;
    } catch {
      setData(previousSnapshot);
      triggerHaptic("error");
      showApolloError("Erro de rede ao registrar alimento.");
      return false;
    } finally {
      loggingSearchedFoodRef.current = false;
    }
  };

  const handleJumpToNextMeal = () => {
    const targetSlot =
      schedule.currentOrNextSlot ?? data?.plan?.slots[0] ?? null;
    if (!targetSlot) {
      triggerHaptic("error");
      showApolloError("Nenhuma refeição configurada no plano ativo.");
      return;
    }
    scrollToSlot(targetSlot.id);
    if (schedule.allDone) {
      showApolloSuccess("Todas as refeições de hoje já foram concluídas!", "fire");
    }
  };

  const handlePhotoSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setErrorBanner(null);
    setPhotoUploading(true);
    showApolloThinking("Enviando foto do prato...");
    try {
      const uploaded = await uploadCouplePhoto(file);
      setPhotoUrl(uploaded.url);
      triggerHaptic("confirm");
      showApolloSuccess("Foto pronta para postar!", "laugh_wave");
    } catch (err) {
      triggerHaptic("error");
      showApolloError(err instanceof Error ? err.message : "Erro ao enviar foto.");
    } finally {
      setPhotoUploading(false);
    }
  };

  const settingsLink = (
    <Link
      href="/perfil"
      aria-label="Perfil e plano alimentar"
      onClick={() => triggerHaptic("light")}
      className="pressable-touch flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
    >
      <AppIcon name="settings" size={20} />
    </Link>
  );

  return (
    <div>
      <StickyHeader
        title="Dieta"
        subtitle={
          data
            ? `${data.loggedSlotsCount}/${data.totalActiveSlots} refeições · Meta ${data.requiredSlotsForCompletion}`
            : "Plano alimentar diário"
        }
        rightAction={settingsLink}
      />

      <div className="space-y-4 px-4 pt-2">
        {/* Day Selector (< localDate >) */}
        <div className="flex items-center justify-between gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] p-1.5">
          <button
            type="button"
            aria-label="Dia anterior"
            disabled={!data || loading}
            onClick={() => {
              if (!data) return;
              triggerHaptic("light");
              setSelectedDate(shiftIsoDate(data.date, -1));
            }}
            className="pressable-touch flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-[var(--text-primary)] hover:bg-[var(--surface-3)] disabled:opacity-40"
          >
            <AppIcon name="chevronLeft" size={20} />
          </button>

          <button
            type="button"
            disabled={!data || data.isToday}
            onClick={() => {
              if (!data) return;
              triggerHaptic("light");
              setSelectedDate(data.localDate);
            }}
            className="min-h-[44px] flex-1 cursor-pointer rounded-full px-3 text-center text-[15px] font-semibold text-[var(--text-primary)] disabled:cursor-default"
          >
            {data ? (
              <span>
                {formatDaySelectorLabel(data.date, data.localDate)}{" "}
                <span className="font-lcd text-[12px] font-normal text-[var(--text-secondary)]">
                  ({data.date})
                </span>
              </span>
            ) : (
              "Carregando..."
            )}
          </button>

          <button
            type="button"
            aria-label="Próximo dia"
            disabled={!data || loading || data.isToday}
            onClick={() => {
              if (!data || data.isToday) return;
              triggerHaptic("light");
              setSelectedDate(shiftIsoDate(data.date, 1));
            }}
            className="pressable-touch flex h-11 w-11 cursor-pointer items-center justify-center rounded-full text-[var(--text-primary)] hover:bg-[var(--surface-3)] disabled:opacity-30"
          >
            <AppIcon name="chevronRight" size={20} />
          </button>
        </div>

        {errorBanner && (
          <div
            role="alert"
            className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
          >
            {errorBanner}
          </div>
        )}

        {loading && !data ? (
          <div className="space-y-4">
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : data ? (
          <>
            {data.isToday && data.plan && data.plan.slots.length > 0 && (
              <div className="opal-ambient-card flex items-center gap-3 p-3.5">
                <ApolloMascot
                  state={
                    data.loggedSlotsCount >= data.requiredSlotsForCompletion
                      ? "fire"
                      : "laugh_wave"
                  }
                  size={68}
                  moodGlow="mint"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-mint-text)]">
                    Apollo Nutricional
                  </p>
                  <p className="mt-0.5 text-[14px] font-bold leading-snug text-[var(--text-primary)]">
                    {data.loggedSlotsCount >= data.requiredSlotsForCompletion ||
                    schedule.allDone ||
                    !schedule.currentOrNextSlot
                      ? "Meta de hoje batida!"
                      : `Próxima agora: ${schedule.currentOrNextSlot.name} · ${schedule.scheduledHourLabel}`}
                  </p>
                  <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                    <AnimatedNumber value={data.loggedSlotsCount} />/
                    {data.totalActiveSlots} refeições · Meta{" "}
                    <AnimatedNumber value={data.requiredSlotsForCompletion} />
                  </p>
                </div>

                {schedule.currentOrNextSlot && (
                  <button
                    type="button"
                    onClick={() => scrollToSlot(schedule.currentOrNextSlot!.id)}
                    className="pressable-touch flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3.5 text-[12px] font-semibold text-[var(--accent-mint-text)]"
                  >
                    <span>Ver agora</span>
                    <AppIcon name="chevronRight" size={14} />
                  </button>
                )}
              </div>
            )}

            {!data.paired && (
              <GroupedSection>
                <Link
                  href="/perfil"
                  className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-3"
                >
                  <div>
                    <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                      Conecte seu par para registrar
                    </p>
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      Vá ao Perfil para gerar ou inserir o código do casal.
                    </p>
                  </div>
                  <AppIcon name="chevronRight" size={18} />
                </Link>
              </GroupedSection>
            )}

            {!data.isToday && (
              <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-4 py-2.5 text-center text-[12px] font-medium text-[var(--text-secondary)]">
                Visualizando histórico de {data.date}. Volte para Hoje para registrar novas refeições.
              </div>
            )}

            {/* Refeição Livre Weekly Tracker */}
            <div className="opal-ambient-card flex items-center justify-between gap-3 p-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <AppIcon
                    name="flame"
                    filled={data.freeMealsUsedThisWeek > 0}
                    size={16}
                    className="text-[var(--accent-peach)]"
                  />
                  <h2 className="text-[15px] font-bold text-[var(--text-primary)]">
                    Refeição Livre
                  </h2>
                </div>
                <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                  Usadas na semana:{" "}
                  <span className="font-lcd font-semibold text-[var(--text-primary)]">
                    <AnimatedNumber value={data.freeMealsUsedThisWeek} />/
                    {data.weeklyFreeMealsLimit}
                  </span>
                </p>
              </div>

              <button
                type="button"
                disabled={!data.isToday || !data.paired}
                onClick={openFreeMealSheet}
                className="pressable-touch flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <AppIcon name="plus" size={15} />
                <span>Registrar livre</span>
              </button>
            </div>

            {/* Free Meals Logged on Selected Date */}
            {data.logs.some((l) => l.isFreeMeal) && (
              <GroupedSection title="Refeições livres do dia">
                {data.logs
                  .filter((l) => l.isFreeMeal)
                  .map((log) => (
                    <div
                      key={log.id}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] font-semibold text-[var(--text-primary)]">
                          {log.customTitle || "Refeição Livre"}
                        </p>
                        {log.photoUrl && (
                          <img
                            src={log.photoUrl}
                            alt={log.customTitle || "Foto da refeição"}
                            loading="lazy"
                            decoding="async"
                            className="mt-2 h-24 w-36 rounded-xl object-cover"
                          />
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteLog(log)}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-3 text-[12px] font-semibold text-[var(--status-danger)] hover:bg-[var(--surface-3)]"
                      >
                        <AppIcon name="trash" size={14} />
                        <span>Desfazer</span>
                      </button>
                    </div>
                  ))}
              </GroupedSection>
            )}

            {/* Meal Slots */}
            {!data.plan || data.plan.slots.length === 0 ? (
              <GroupedSection title="Plano alimentar">
                <div className="space-y-3 p-5 text-center">
                  <p className="text-[14px] text-[var(--text-secondary)]">
                    Nenhuma refeição configurada no plano ativo ainda.
                  </p>
                  <Link
                    href="/perfil"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--accent-solid-bg)] px-5 text-[14px] font-semibold text-[var(--accent-solid-fg)]"
                  >
                    Importar dieta no Perfil
                  </Link>
                </div>
              </GroupedSection>
            ) : (
              data.plan.slots.map((slot, slotIdx) => {
                const slotLogs = data.logs.filter(
                  (l) => !l.isFreeMeal && l.slotId === slot.id
                );
                const isDone = slotLogs.length > 0;
                const isHighlightedNext =
                  data.isToday && schedule.currentOrNextSlot?.id === slot.id;

                return (
                  <motion.div
                    key={slot.id}
                    id={`meal-slot-${slot.id}`}
                    className="scroll-mt-24"
                    initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : {
                            duration: 0.28,
                            delay: Math.min(slotIdx * 0.05, 0.3),
                            ease: [0.22, 1, 0.36, 1],
                          }
                    }
                  >
                    <GroupedSection
                      title={slot.name}
                      rightLabel={
                        isDone ? (
                          <span className="inline-flex items-center gap-1 text-[var(--status-success)]">
                            <AppIcon name="checkCircle" filled size={14} />
                            <span>Concluída</span>
                          </span>
                        ) : isHighlightedNext ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-mint-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-mint-text)]">
                            Próxima · {schedule.scheduledHourLabel}
                          </span>
                        ) : (
                          slot.timeHint ?? `${slot.options.length} opções`
                        )
                      }
                    >
                      {slotLogs.map((log) => (
                        <div
                          key={log.id}
                          className="flex items-center justify-between gap-3 bg-[var(--status-success-soft)]/50 px-4 py-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <AppIcon
                                name="checkCircle"
                                filled
                                size={16}
                                className="shrink-0 text-[var(--status-success)]"
                              />
                              <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                {log.customTitle ||
                                  slot.options.find((o) => o.id === log.optionId)
                                    ?.title ||
                                  "Refeição registrada"}
                              </span>
                            </div>
                            {log.photoUrl && (
                              <img
                                src={log.photoUrl}
                                alt={log.customTitle ?? slot.name}
                                loading="lazy"
                                decoding="async"
                                className="mt-2 h-24 w-36 rounded-xl object-cover"
                              />
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleDeleteLog(log)}
                            className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center gap-1 rounded-full px-3 text-[12px] font-semibold text-[var(--status-danger)] hover:bg-[var(--surface-3)]"
                          >
                            <AppIcon name="trash" size={14} />
                            <span>Desfazer</span>
                          </button>
                        </div>
                      ))}

                      {slot.options.map((opt) => {
                        const alreadySelected = slotLogs.some(
                          (l) => l.optionId === opt.id
                        );
                        const optMacros = computeOptionMacros(opt);

                        return (
                          <div
                            key={opt.id}
                            className="flex items-center gap-2 px-4 py-3"
                          >
                            <button
                              type="button"
                              onClick={() => openOptionSheet(slot, opt)}
                              className="pressable-touch min-h-[44px] flex-1 cursor-pointer text-left"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                                  {opt.title}
                                </span>
                                {optMacros && optMacros.calories > 0 && (
                                  <span className="font-lcd rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                                    ~{optMacros.calories} kcal · {optMacros.proteinG}g P
                                  </span>
                                )}
                                {alreadySelected && (
                                  <span className="rounded-full bg-[var(--accent-mint-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-mint-text)]">
                                    Marcada
                                  </span>
                                )}
                              </div>

                              <ul className="mt-1 space-y-0.5">
                                {opt.items.map((item, idx) => (
                                  <li
                                    key={idx}
                                    className="text-[13px] leading-snug text-[var(--text-secondary)]"
                                  >
                                    • {item}
                                  </li>
                                ))}
                              </ul>
                            </button>

                            {data.isToday && data.paired && (
                              <button
                                type="button"
                                aria-label={`Registrar rápido ${opt.title}`}
                                onClick={() => void handleQuickLogOption(slot, opt)}
                                className={`pressable-touch flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors ${
                                  alreadySelected
                                    ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                                    : "border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-secondary)] hover:text-[var(--accent-mint-text)]"
                                }`}
                              >
                                <IconSwap
                                  name="checkCircle"
                                  filled={alreadySelected}
                                  size={20}
                                />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </GroupedSection>
                  </motion.div>
                );
              })
            )}
          </>
        ) : null}
      </div>

      {/* Recipe Detail Popup / Free Meal Sheet */}
      <SpringSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        initialDetent={sheetMode === "option" ? "large" : "medium"}
        detents={["medium", "large"]}
        title={
          sheetMode === "free"
            ? "Registrar Refeição Livre"
            : activeOption?.title ?? "Detalhes da Refeição"
        }
        subtitle={
          sheetMode === "free"
            ? "Conta para sua meta de hoje dentro do limite semanal"
            : activeSlot?.name
        }
      >
        <div className="space-y-4">
          {sheetMode === "option" && activeSlot && activeOption && (
            <>
              <div className="relative overflow-hidden rounded-[22px] border border-[var(--border-hairline)] bg-[var(--surface-3)]">
                {photoUrl ? (
                  <img
                    src={photoUrl}
                    alt={activeOption.title}
                    loading="lazy"
                    decoding="async"
                    className="aspect-[16/10] w-full object-cover"
                  />
                ) : activeVisual ? (
                  <picture>
                    <source srcSet={activeVisual.avif} type="image/avif" />
                    <source srcSet={activeVisual.webp} type="image/webp" />
                    <img
                      src={activeVisual.webp}
                      alt={activeOption.title}
                      loading="lazy"
                      decoding="async"
                      className="aspect-[16/10] w-full object-cover"
                    />
                  </picture>
                ) : null}

                {activeVisual && (
                  <div className="glass-surface absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-glass-highlight)] px-3 py-1 text-[11px] font-semibold text-[var(--text-primary)]">
                    <span>{photoUrl ? "Sua foto" : activeVisual.categoryLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-lcd">~{activeVisual.prepMinutes} min</span>
                  </div>
                )}
              </div>

              {(() => {
                const activeMacros = computeOptionMacros(activeOption);
                return (
                  <div className="space-y-1.5">
                    <div className="grid grid-cols-4 divide-x divide-[var(--border-hairline)] overflow-hidden rounded-[20px] border border-[var(--border-hairline)] bg-[var(--surface-2)]">
                      {[
                        {
                          label: "Calorias",
                          unit: "kcal",
                          value: activeMacros?.calories ?? null,
                        },
                        {
                          label: "Proteína",
                          unit: "g",
                          value: activeMacros?.proteinG ?? null,
                        },
                        {
                          label: "Carbo",
                          unit: "g",
                          value: activeMacros?.carbsG ?? null,
                        },
                        {
                          label: "Gordura",
                          unit: "g",
                          value: activeMacros?.fatG ?? null,
                        },
                      ].map((metric) => (
                        <div
                          key={metric.label}
                          className="flex flex-col items-center justify-center px-2 py-3 text-center"
                        >
                          <span className="text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                            {metric.label}
                          </span>
                          <span className="font-lcd mt-1 text-[16px] font-bold tabular-nums text-[var(--text-primary)]">
                            {metric.value !== null ? metric.value : "—"}
                          </span>
                          <span className="font-lcd text-[10px] tabular-nums text-[var(--text-muted)]">
                            {metric.unit}
                          </span>
                        </div>
                      ))}
                    </div>
                    {activeMacros?.fromIngredients && (
                      <p className="px-1 text-[11px] text-[var(--text-muted)]">
                        Macros calculados automaticamente pelos ingredientes desta receita.
                      </p>
                    )}
                  </div>
                );
              })()}

              <GroupedSection title="Ingredientes & Porções">
                {activeOption.items.length > 0 ? (
                  activeOption.items.map((item, idx) => {
                    const est = estimateIngredientMacros(item);
                    return (
                      <GroupedRow
                        key={`${activeOption.id}-item-${idx}`}
                        leading={
                          <AppIcon
                            name="check"
                            size={16}
                            className="text-[var(--accent-mint-text)]"
                          />
                        }
                        title={item}
                        trailing={
                          est ? (
                            <span className="font-lcd shrink-0 text-[11px] text-[var(--text-muted)]">
                              {est.calories} kcal · {est.proteinG}g P
                            </span>
                          ) : undefined
                        }
                      />
                    );
                  })
                ) : (
                  <GroupedRow title="Sem itens detalhados neste plano." />
                )}
              </GroupedSection>
            </>
          )}

          {sheetMode === "free" && (
            <GroupedSection title="O que você comeu?">
              <div className="grouped-input-row px-4 py-2">
                <input
                  type="text"
                  maxLength={160}
                  value={freeTitle}
                  onChange={(e) => setFreeTitle(e.target.value)}
                  placeholder="Ex: Hambúrguer artesanal, pizza..."
                  className="min-h-[44px] w-full bg-transparent text-[15px] text-[var(--text-primary)] focus-visible:outline-none"
                />
              </div>
            </GroupedSection>
          )}

          <GroupedSection title="Foto e legenda no Tandem">
            <div className="grouped-input-row px-4 py-2">
              <input
                type="text"
                maxLength={500}
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="Legenda opcional para o feed..."
                className="min-h-[44px] w-full bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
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
                      : "Adicionar foto"}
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
                  Remover
                </button>
              )}
            </div>

            {sheetMode === "free" && photoUrl && (
              <div className="px-4 pb-3">
                <img
                  src={photoUrl}
                  alt="Prévia da refeição"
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
              <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                Compartilhar no Tandem
              </span>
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
            disabled={
              submitting ||
              photoUploading ||
              !data?.isToday ||
              !data?.paired
            }
            onClick={() => {
              if (sheetMode === "free") {
                void handleLogFreeMeal();
              } else if (activeSlot && activeOption) {
                setSheetOpen(false);
                void handleQuickLogOption(activeSlot, activeOption, {
                  photoUrl,
                  shareToFeed,
                  caption: caption.trim() || null,
                });
              }
            }}
            className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold disabled:cursor-not-allowed disabled:opacity-60"
          >
            <AppIcon name="checkCircle" filled size={18} />
            <span>
              {submitting
                ? "Registrando..."
                : !data?.isToday
                  ? "Volte para Hoje para registrar"
                  : !data?.paired
                    ? "Conecte seu par para registrar"
                    : "Confirmar refeição"}
            </span>
            </button>
          </div>
        </SpringSheet>

      <DietSearchFoodSheet
        open={searchSheetOpen}
        initialMode={searchSheetInitialMode}
        onClose={() => setSearchSheetOpen(false)}
        slots={data?.plan?.slots ?? []}
        defaultSlotId={schedule.currentOrNextSlot?.id ?? null}
        canLog={Boolean(data?.isToday && data?.paired)}
        disabledReason={
          !data?.isToday
            ? "Volte para Hoje para registrar"
            : !data?.paired
              ? "Conecte seu par para registrar"
              : null
        }
        paired={Boolean(data?.paired)}
        onAddFood={handleLogSearchedFood}
      />

      <DietQuickActionFab
        hidden={sheetOpen || searchSheetOpen}
        canLogWater={Boolean(data?.isToday)}
        hasNextMeal={Boolean(
          schedule.currentOrNextSlot ?? data?.plan?.slots.length
        )}
        nextMealName={schedule.currentOrNextSlot?.name ?? null}
        onSearchFood={() => openSearchFoodSheet("search")}
        onCreateFood={() => openSearchFoodSheet("create")}
        onAddWater={() => void handleAddWaterQuick(250)}
        onFreeMeal={openFreeMealSheet}
        onNextMeal={handleJumpToNextMeal}
      />
    </div>
  );
}

