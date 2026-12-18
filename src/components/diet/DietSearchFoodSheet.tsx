"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AppIcon } from "@/components/ui/AppIcon";
import { GroupedSection } from "@/components/ui/GroupedSection";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { safeRandomUuid } from "@/lib/client-uuid";
import {
  computeDietSubstitutions,
  computeFoodMacrosForGrams,
  readCustomFoods,
  saveCustomFood,
  searchFoodCatalog,
  type ComputedFoodMacros,
  type FoodCatalogItem,
} from "@/lib/diet/food-catalog";
import { triggerHaptic } from "@/lib/haptics";
import type { MealSlotItem } from "@/lib/types/app";

type SheetViewMode = "search" | "create" | "detail";

const QUICK_PORTION_GRAMS = [50, 100, 150, 200] as const;
const FREE_MEAL_TARGET = "__free__";

export interface DietSearchFoodSubmission {
  food: FoodCatalogItem;
  grams: number;
  macros: ComputedFoodMacros;
  slotId: string | null;
  isFreeMeal: boolean;
  shareToFeed: boolean;
}

export interface DietSearchFoodSheetProps {
  open: boolean;
  initialMode?: "search" | "create";
  onClose: () => void;
  slots: MealSlotItem[];
  defaultSlotId?: string | null;
  canLog: boolean;
  disabledReason?: string | null;
  paired: boolean;
  onAddFood: (payload: DietSearchFoodSubmission) => Promise<boolean>;
}

export function DietSearchFoodSheet({
  open,
  initialMode = "search",
  onClose,
  slots,
  defaultSlotId = null,
  canLog,
  disabledReason = null,
  paired,
  onAddFood,
}: DietSearchFoodSheetProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());

  const [mode, setMode] = useState<SheetViewMode>(initialMode);
  const [query, setQuery] = useState("");
  const [customFoods, setCustomFoods] = useState<FoodCatalogItem[]>([]);
  const [selectedFood, setSelectedFood] = useState<FoodCatalogItem | null>(null);

  // Portion & meal target state (Mode C)
  const [gramsInput, setGramsInput] = useState("100");
  const [selectedTarget, setSelectedTarget] = useState<string>(FREE_MEAL_TARGET);
  const [shareToFeed, setShareToFeed] = useState(paired);
  const [submitting, setSubmitting] = useState(false);

  // Custom food form state (Mode B)
  const [customName, setCustomName] = useState("");
  const [customDefaultGrams, setCustomDefaultGrams] = useState("100");
  const [customKcal, setCustomKcal] = useState("");
  const [customProtein, setCustomProtein] = useState("");
  const [customCarbs, setCustomCarbs] = useState("");
  const [customFat, setCustomFat] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCustomFoods(readCustomFoods());
    setMode(initialMode);
    setQuery("");
    setSelectedFood(null);
    setGramsInput("100");
    setCreateError(null);
    setCustomName("");
    setCustomDefaultGrams("100");
    setCustomKcal("");
    setCustomProtein("");
    setCustomCarbs("");
    setCustomFat("");
    setShareToFeed(paired);

    const resolvedDefault =
      defaultSlotId && slots.some((s) => s.id === defaultSlotId)
        ? defaultSlotId
        : (slots[0]?.id ?? FREE_MEAL_TARGET);
    setSelectedTarget(resolvedDefault);
  }, [open, initialMode, defaultSlotId, slots, paired]);

  const filteredFoods = useMemo(
    () => searchFoodCatalog(query, customFoods),
    [query, customFoods]
  );

  const parsedGrams = useMemo(() => {
    const normalized = gramsInput.replace(",", ".");
    const num = Number.parseFloat(normalized);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.min(2500, Math.round(num * 10) / 10);
  }, [gramsInput]);

  const computedMacros = useMemo(() => {
    if (!selectedFood) return null;
    return computeFoodMacrosForGrams(selectedFood, parsedGrams);
  }, [selectedFood, parsedGrams]);

  const substitutions = useMemo(() => {
    if (!selectedFood) return [];
    return computeDietSubstitutions(selectedFood, parsedGrams, slots);
  }, [selectedFood, parsedGrams, slots]);

  const panelTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { duration: 0.22, ease: [0.22, 1, 0.36, 1] as const };

  const selectFoodForDetail = (food: FoodCatalogItem) => {
    triggerHaptic("light");
    setSelectedFood(food);
    setGramsInput(String(food.defaultGrams));
    setMode("detail");
  };

  const openCreateFromSearch = (prefillName = "") => {
    triggerHaptic("light");
    setCreateError(null);
    setCustomName(prefillName);
    setCustomDefaultGrams("100");
    setCustomKcal("");
    setCustomProtein("");
    setCustomCarbs("");
    setCustomFat("");
    setMode("create");
  };

  const handleCreateCustomFood = (event: FormEvent) => {
    event.preventDefault();
    setCreateError(null);

    const trimmedName = customName.trim();
    if (!trimmedName) {
      triggerHaptic("error");
      setCreateError("Informe o nome do alimento.");
      return;
    }

    const kcal = Number.parseFloat(customKcal.replace(",", "."));
    if (!Number.isFinite(kcal) || kcal < 0 || kcal > 950) {
      triggerHaptic("error");
      setCreateError("Informe as calorias por 100g (entre 0 e 950 kcal).");
      return;
    }

    const defaultGramsRaw = Number.parseFloat(
      customDefaultGrams.replace(",", ".")
    );
    const defaultGrams =
      Number.isFinite(defaultGramsRaw) && defaultGramsRaw > 0
        ? Math.min(2500, Math.round(defaultGramsRaw))
        : 100;

    const parseMacro = (raw: string) => {
      if (!raw.trim()) return 0;
      const val = Number.parseFloat(raw.replace(",", "."));
      return Number.isFinite(val) && val >= 0 ? Math.min(100, val) : 0;
    };

    const newFood: FoodCatalogItem = {
      id: `custom-${safeRandomUuid()}`,
      name: trimmedName,
      aliases: [trimmedName.toLowerCase()],
      category: "Personalizado",
      defaultGrams,
      kcalPer100g: Math.round(kcal),
      proteinPer100g: Math.round(parseMacro(customProtein) * 10) / 10,
      carbsPer100g: Math.round(parseMacro(customCarbs) * 10) / 10,
      fatPer100g: Math.round(parseMacro(customFat) * 10) / 10,
    };

    const updated = saveCustomFood(newFood);
    setCustomFoods(updated);
    triggerHaptic("confirm");
    selectFoodForDetail(newFood);
  };

  const handleConfirmAddFood = async () => {
    if (!selectedFood || !computedMacros || parsedGrams <= 0 || submitting) {
      return;
    }
    if (!canLog) {
      triggerHaptic("error");
      return;
    }

    const isFreeMeal = selectedTarget === FREE_MEAL_TARGET;
    const slotId = isFreeMeal ? null : selectedTarget;

    setSubmitting(true);
    try {
      const ok = await onAddFood({
        food: selectedFood,
        grams: parsedGrams,
        macros: computedMacros,
        slotId,
        isFreeMeal,
        shareToFeed,
      });
      if (ok) {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const sheetTitle =
    mode === "create"
      ? "Criar alimento"
      : mode === "detail" && selectedFood
        ? selectedFood.name
        : "Buscar alimentos";

  const sheetSubtitle =
    mode === "create"
      ? "Valores nutricionais por 100g para calcular porções"
      : mode === "detail" && selectedFood
        ? `${selectedFood.category} · ${selectedFood.kcalPer100g} kcal por 100g`
        : "Busque no catálogo ou compare trocas na sua dieta";

  return (
    <SpringSheet
      open={open}
      onClose={onClose}
      initialDetent="large"
      detents={["medium", "large"]}
      title={sheetTitle}
      subtitle={sheetSubtitle}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {mode === "search" && (
          <motion.div
            key="mode-search"
            initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: -6 }}
            transition={panelTransition}
            className="space-y-4"
          >
            {/* Search Input */}
            <div className="flex min-h-[48px] items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-4">
              <AppIcon
                name="search"
                size={18}
                className="text-[var(--text-secondary)]"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar banana, frango, arroz, pão..."
                aria-label="Buscar alimento"
                className="min-h-[44px] w-full bg-transparent text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
              />
              {query.length > 0 && (
                <button
                  type="button"
                  aria-label="Limpar busca"
                  onClick={() => {
                    triggerHaptic("light");
                    setQuery("");
                  }}
                  className="-mr-2 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-[transform,background-color] duration-150 hover:bg-[var(--surface-3)] active:scale-[0.96]"
                >
                  <AppIcon name="close" size={16} />
                </button>
              )}
            </div>

            {/* Prominent + Criar alimento morph pill */}
            <button
              type="button"
              onClick={() => openCreateFromSearch(query.trim())}
              className="flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-3 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 py-2 text-left transition-[transform,background-color] duration-150 active:scale-[0.97]"
            >
              <span className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--accent-mint)] text-[var(--accent-solid-fg)]">
                  <AppIcon name="plus" size={15} />
                </span>
                <span className="text-[14px] font-semibold text-[var(--accent-mint-text)]">
                  Criar alimento
                </span>
              </span>
              <span className="text-[12px] font-medium text-[var(--accent-mint-text)]">
                Personalizado
              </span>
            </button>

            {/* Food Catalog List */}
            {filteredFoods.length > 0 ? (
              <GroupedSection
                title={
                  query.trim()
                    ? `Resultados (${filteredFoods.length})`
                    : "Alimentos frequentes"
                }
              >
                {filteredFoods.map((food) => {
                  const defaultMacros = computeFoodMacrosForGrams(
                    food,
                    food.defaultGrams
                  );
                  const subtitle = `${food.defaultGrams}g · ${defaultMacros.calories} kcal · P ${defaultMacros.proteinG}g · C ${defaultMacros.carbsG}g`;

                  return (
                    <div
                      key={food.id}
                      className="flex min-h-[60px] items-center justify-between gap-3 px-4 py-2.5"
                    >
                      <button
                        type="button"
                        onClick={() => selectFoodForDetail(food)}
                        className="min-h-[44px] min-w-0 flex-1 cursor-pointer text-left transition-[opacity] duration-150 active:opacity-75"
                      >
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                            {food.name}
                          </span>
                          {food.category === "Personalizado" && (
                            <span className="shrink-0 rounded-full bg-[var(--accent-mint-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-mint-text)]">
                              Meu
                            </span>
                          )}
                        </div>
                        <p className="font-lcd mt-0.5 truncate text-[12px] text-[var(--text-secondary)]">
                          {subtitle}
                        </p>
                      </button>

                      <button
                        type="button"
                        aria-label={`Selecionar ${food.name}`}
                        onClick={() => selectFoodForDetail(food)}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-primary)] transition-[transform,background-color,border-color,color] duration-150 hover:border-[var(--accent-mint-border)] hover:bg-[var(--accent-mint-soft)] hover:text-[var(--accent-mint-text)] active:scale-[0.96]"
                      >
                        <AppIcon name="plus" size={18} />
                      </button>
                    </div>
                  );
                })}
              </GroupedSection>
            ) : (
              <div className="rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)] p-6 text-center">
                <p className="text-[14px] font-medium text-[var(--text-secondary)]">
                  Nenhum alimento encontrado para &ldquo;{query.trim()}&rdquo;.
                </p>
                <button
                  type="button"
                  onClick={() => openCreateFromSearch(query.trim())}
                  className="mt-3 inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-4 text-[13px] font-semibold text-[var(--accent-mint-text)] transition-[transform] duration-150 active:scale-[0.97]"
                >
                  <AppIcon name="plus" size={15} />
                  <span>Criar &ldquo;{query.trim()}&rdquo;</span>
                </button>
              </div>
            )}

            <p className="px-4 text-center text-[12px] text-[var(--text-secondary)]">
              Dados de produtos industrializados: Open Food Facts (licença ODbL)
            </p>
          </motion.div>
        )}

        {mode === "create" && (
          <motion.form
            key="mode-create"
            onSubmit={handleCreateCustomFood}
            initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: -6 }}
            transition={panelTransition}
            className="space-y-4"
          >
            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                setMode("search");
              }}
              className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)] transition-[transform,background-color] duration-150 hover:bg-[var(--surface-3)] active:scale-[0.97]"
            >
              <AppIcon name="chevronLeft" size={16} />
              <span>Voltar para busca</span>
            </button>

            {createError && (
              <div
                role="alert"
                className="rounded-2xl border border-[var(--status-danger-border)] bg-[var(--status-danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--status-danger)]"
              >
                {createError}
              </div>
            )}

            <GroupedSection title="Dados do alimento">
              <div className="grouped-input-row px-4 py-2">
                <label className="block">
                  <span className="block pt-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                    Nome
                  </span>
                  <input
                    type="text"
                    maxLength={100}
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="Ex: Bolo de banana fit"
                    className="min-h-[44px] w-full bg-transparent text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
                  />
                </label>
              </div>

              <div className="grouped-input-row px-4 py-2">
                <label className="block">
                  <span className="block pt-1 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                    Porção padrão (g)
                  </span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={1}
                    max={2500}
                    step="1"
                    value={customDefaultGrams}
                    onChange={(e) => setCustomDefaultGrams(e.target.value)}
                    placeholder="100"
                    className="font-lcd min-h-[44px] w-full bg-transparent text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
                  />
                </label>
              </div>
            </GroupedSection>

            <GroupedSection title="Nutrição por 100g">
              <div className="grid grid-cols-2 divide-x divide-y divide-[var(--border-hairline)]">
                <label className="grouped-input-row px-4 py-2.5">
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                    Kcal
                  </span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={950}
                    step="1"
                    value={customKcal}
                    onChange={(e) => setCustomKcal(e.target.value)}
                    placeholder="Ex: 165"
                    className="font-lcd min-h-[44px] w-full bg-transparent text-[16px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
                  />
                </label>

                <label className="grouped-input-row px-4 py-2.5">
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                    Proteína (g)
                  </span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={100}
                    step="0.1"
                    value={customProtein}
                    onChange={(e) => setCustomProtein(e.target.value)}
                    placeholder="0"
                    className="font-lcd min-h-[44px] w-full bg-transparent text-[16px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
                  />
                </label>

                <label className="grouped-input-row px-4 py-2.5">
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                    Carboidratos (g)
                  </span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={100}
                    step="0.1"
                    value={customCarbs}
                    onChange={(e) => setCustomCarbs(e.target.value)}
                    placeholder="0"
                    className="font-lcd min-h-[44px] w-full bg-transparent text-[16px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
                  />
                </label>

                <label className="grouped-input-row px-4 py-2.5">
                  <span className="block text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-secondary)]">
                    Gordura (g)
                  </span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={100}
                    step="0.1"
                    value={customFat}
                    onChange={(e) => setCustomFat(e.target.value)}
                    placeholder="0"
                    className="font-lcd min-h-[44px] w-full bg-transparent text-[16px] font-semibold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
                  />
                </label>
              </div>
            </GroupedSection>

            <button
              type="submit"
              className="opal-bottom-lit-pill flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold transition-[transform,opacity] duration-150 active:scale-[0.97]"
            >
              <AppIcon name="checkCircle" filled size={18} />
              <span>Salvar e usar alimento</span>
            </button>
          </motion.form>
        )}

        {mode === "detail" && selectedFood && computedMacros && (
          <motion.div
            key={`mode-detail-${selectedFood.id}`}
            initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: -6 }}
            transition={panelTransition}
            className="space-y-4"
          >
            {/* Header back pill */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  setMode("search");
                }}
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3.5 text-[13px] font-semibold text-[var(--text-primary)] transition-[transform,background-color] duration-150 hover:bg-[var(--surface-3)] active:scale-[0.97]"
              >
                <AppIcon name="chevronLeft" size={16} />
                <span>Voltar para busca</span>
              </button>

              <span className="font-lcd rounded-full bg-[var(--surface-3)] px-3 py-1 text-[11px] font-semibold text-[var(--text-secondary)]">
                Padrão {selectedFood.defaultGrams}g
              </span>
            </div>

            {/* Portion Selector */}
            <GroupedSection title="Quantidade (gramas)">
              <div className="space-y-3 p-4">
                <div className="grid grid-cols-4 gap-2">
                  {QUICK_PORTION_GRAMS.map((preset) => {
                    const isActive = Math.round(parsedGrams) === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setGramsInput(String(preset));
                        }}
                        className={`font-lcd flex min-h-[44px] cursor-pointer items-center justify-center rounded-full border text-[13px] font-semibold transition-[transform,background-color,border-color,color] duration-150 active:scale-[0.96] ${
                          isActive
                            ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                            : "border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-primary)] hover:bg-[var(--surface-1)]"
                        }`}
                      >
                        {preset}g
                      </button>
                    );
                  })}
                </div>

                <label className="grouped-input-row flex min-h-[48px] items-center justify-between gap-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-1)] px-4">
                  <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                    Quantidade exata
                  </span>
                  <span className="flex items-center gap-1.5">
                    <input
                      type="number"
                      inputMode="decimal"
                      min={1}
                      max={2500}
                      step="1"
                      value={gramsInput}
                      onChange={(e) => setGramsInput(e.target.value)}
                      aria-label="Quantidade em gramas"
                      className="font-lcd min-h-[44px] w-24 bg-transparent text-right text-[17px] font-bold text-[var(--text-primary)] focus-visible:outline-none"
                    />
                    <span className="font-lcd text-[13px] font-semibold text-[var(--text-secondary)]">
                      g
                    </span>
                  </span>
                </label>
              </div>
            </GroupedSection>

            {/* Live 4-card Macros Grid */}
            <div className="grid grid-cols-4 divide-x divide-[var(--border-hairline)] overflow-hidden rounded-[20px] border border-[var(--border-hairline)] bg-[var(--surface-2)]">
              {[
                {
                  label: "Calorias",
                  unit: "kcal",
                  value: computedMacros.calories,
                },
                {
                  label: "Proteína",
                  unit: "g",
                  value: computedMacros.proteinG,
                },
                {
                  label: "Carbo",
                  unit: "g",
                  value: computedMacros.carbsG,
                },
                {
                  label: "Gordura",
                  unit: "g",
                  value: computedMacros.fatG,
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
                    {metric.value}
                  </span>
                  <span className="font-lcd text-[10px] tabular-nums text-[var(--text-muted)]">
                    {metric.unit}
                  </span>
                </div>
              ))}
            </div>

            {/* Substituição Inteligente */}
            {substitutions.length > 0 && (
              <GroupedSection title="Substituição na sua dieta">
                {substitutions.map((sub) => (
                  <div
                    key={sub.slotId}
                    className="flex items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                          {sub.slotName}
                        </span>
                        <span className="font-lcd rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                          {sub.targetCalories} kcal
                        </span>
                      </div>
                      <p className="mt-1 text-[12px] leading-snug text-[var(--text-secondary)]">
                        {sub.swapSummary}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic("light");
                        setGramsInput(String(sub.equivalentGrams));
                        setSelectedTarget(sub.slotId);
                      }}
                      className="font-lcd flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-3 text-[12px] font-semibold text-[var(--accent-mint-text)] transition-[transform,background-color] duration-150 active:scale-[0.96]"
                    >
                      Usar {sub.equivalentGrams}g
                    </button>
                  </div>
                ))}
              </GroupedSection>
            )}

            {/* Slot Selector + Share Switch */}
            <GroupedSection title="Qual refeição registrar?">
              <div className="flex flex-wrap gap-2 p-4">
                {slots.map((slot) => {
                  const isSelected = selectedTarget === slot.id;
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      onClick={() => {
                        triggerHaptic("light");
                        setSelectedTarget(slot.id);
                      }}
                      className={`flex min-h-[44px] cursor-pointer items-center rounded-full border px-3.5 text-[13px] font-semibold transition-[transform,background-color,border-color,color] duration-150 active:scale-[0.96] ${
                        isSelected
                          ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                          : "border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-primary)] hover:bg-[var(--surface-1)]"
                      }`}
                    >
                      {slot.name}
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("light");
                    setSelectedTarget(FREE_MEAL_TARGET);
                  }}
                  className={`flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-semibold transition-[transform,background-color,border-color,color] duration-150 active:scale-[0.96] ${
                    selectedTarget === FREE_MEAL_TARGET
                      ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-3)] text-[var(--text-primary)] hover:bg-[var(--surface-1)]"
                  }`}
                >
                  <AppIcon name="flame" size={14} />
                  <span>Extra / Livre</span>
                </button>
              </div>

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
                  className={`flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-[background-color] duration-150 ${
                    shareToFeed
                      ? "justify-end bg-[var(--accent-mint)]"
                      : "justify-start bg-[var(--surface-3)]"
                  }`}
                >
                  <span className="h-5 w-5 rounded-full bg-[var(--surface-1)] shadow-sm" />
                </span>
              </button>
            </GroupedSection>

            {/* Primary CTA */}
            <button
              type="button"
              disabled={!canLog || submitting || parsedGrams <= 0}
              onClick={() => void handleConfirmAddFood()}
              className="opal-bottom-lit-pill flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold transition-[transform,opacity] duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-55"
            >
              <AppIcon name="checkCircle" filled size={18} />
              <span>
                {submitting
                  ? "Adicionando..."
                  : !canLog && disabledReason
                    ? disabledReason
                    : parsedGrams <= 0
                      ? "Informe a quantidade em gramas"
                      : "Adicionar na dieta"}
              </span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </SpringSheet>
  );
}
