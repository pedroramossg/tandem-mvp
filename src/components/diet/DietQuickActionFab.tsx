"use client";

import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { AppIcon, type AppIconName } from "@/components/ui/AppIcon";
import { triggerHaptic } from "@/lib/haptics";

export interface DietQuickActionFabProps {
  hidden?: boolean;
  canLogWater?: boolean;
  hasNextMeal?: boolean;
  nextMealName?: string | null;
  onSearchFood: () => void;
  onCreateFood: () => void;
  onAddWater: () => void;
  onFreeMeal: () => void;
  onNextMeal: () => void;
}

interface FabActionItem {
  id: string;
  label: string;
  subtitle?: string;
  icon: AppIconName;
  accent?: "mint" | "peach";
  disabled?: boolean;
  onSelect: () => void;
}

export function DietQuickActionFab({
  hidden = false,
  canLogWater = true,
  hasNextMeal = true,
  nextMealName = null,
  onSearchFood,
  onCreateFood,
  onAddWater,
  onFreeMeal,
  onNextMeal,
}: DietQuickActionFabProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  useEffect(() => {
    if (hidden && open) {
      setOpen(false);
    }
  }, [hidden, open]);

  if (hidden) {
    return null;
  }

  const morphTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { type: "spring" as const, stiffness: 380, damping: 30 };

  const actions: FabActionItem[] = [
    {
      id: "search-food",
      label: "Pesquisar alimento",
      subtitle: "Buscar e substituir na dieta",
      icon: "search",
      accent: "mint",
      onSelect: onSearchFood,
    },
    {
      id: "create-food",
      label: "Criar alimento",
      subtitle: "Adicionar alimento próprio",
      icon: "plus",
      accent: "mint",
      onSelect: onCreateFood,
    },
    {
      id: "add-water",
      label: "Água (+250ml)",
      subtitle: canLogWater ? "Registrar copo rápido" : "Disponível em Hoje",
      icon: "drop",
      accent: "mint",
      disabled: !canLogWater,
      onSelect: onAddWater,
    },
    {
      id: "free-meal",
      label: "Refeição Livre",
      subtitle: "Registrar fora do plano",
      icon: "flame",
      accent: "peach",
      onSelect: onFreeMeal,
    },
    {
      id: "next-meal",
      label: "Próxima refeição",
      subtitle: nextMealName ?? "Ir para o plano de hoje",
      icon: "utensils",
      accent: "mint",
      disabled: !hasNextMeal,
      onSelect: onNextMeal,
    },
  ];

  const handleActionClick = (action: FabActionItem) => {
    if (action.disabled) {
      triggerHaptic("error");
      return;
    }
    triggerHaptic("light");
    setOpen(false);
    action.onSelect();
  };

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.button
            type="button"
            aria-label="Fechar ações rápidas"
            onClick={() => {
              triggerHaptic("light");
              setOpen(false);
            }}
            initial={prefersReducedMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0 }}
            transition={
              prefersReducedMotion ? { duration: 0.01 } : { duration: 0.18 }
            }
            className="fixed inset-0 z-20 cursor-default bg-[var(--surface-scrim)] backdrop-blur-[4px]"
          />
        )}
      </AnimatePresence>

      <div
        className="pointer-events-none fixed inset-x-0 bottom-24 z-30 mx-auto flex w-full max-w-xl justify-end px-4"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <LayoutGroup id="diet-quick-action-fab">
          <AnimatePresence mode="popLayout" initial={false}>
            {open ? (
              <motion.div
                key="fab-menu"
                layoutId="diet-fab-morph"
                role="menu"
                aria-label="Ações rápidas da dieta"
                transition={morphTransition}
                className="pointer-events-auto glass-surface w-68 overflow-hidden rounded-[28px] border border-[var(--border-glass-highlight)] bg-[var(--surface-glass-strong)] p-2 shadow-[var(--shadow-dock)]"
              >
                <div className="mb-1 flex items-center justify-between px-3 py-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                    Ações rápidas
                  </span>
                  <button
                    type="button"
                    aria-label="Fechar menu"
                    onClick={() => {
                      triggerHaptic("light");
                      setOpen(false);
                    }}
                    className="flex h-11 w-11 -mr-2 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-[transform,background-color,color] duration-150 hover:bg-[var(--surface-3)] hover:text-[var(--text-primary)] active:scale-[0.96]"
                  >
                    <AppIcon name="close" size={16} />
                  </button>
                </div>

                <div className="space-y-1">
                  {actions.map((action, idx) => {
                    const iconSurface =
                      action.accent === "peach"
                        ? "bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]"
                        : "bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]";

                    return (
                      <motion.button
                        key={action.id}
                        type="button"
                        role="menuitem"
                        disabled={action.disabled}
                        onClick={() => handleActionClick(action)}
                        initial={
                          prefersReducedMotion
                            ? false
                            : { opacity: 0, y: 6 }
                        }
                        animate={{ opacity: 1, y: 0 }}
                        transition={
                          prefersReducedMotion
                            ? { duration: 0.01 }
                            : {
                                duration: 0.16,
                                delay: idx * 0.025,
                                ease: [0.22, 1, 0.36, 1],
                              }
                        }
                        className="flex min-h-[48px] w-full cursor-pointer items-center gap-3 rounded-[20px] px-2.5 py-2 text-left transition-[transform,background-color] duration-150 hover:bg-[var(--surface-3)] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <span
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${iconSurface}`}
                        >
                          <AppIcon name={action.icon} size={18} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-semibold leading-tight text-[var(--text-primary)]">
                            {action.label}
                          </span>
                          {action.subtitle && (
                            <span className="mt-0.5 block truncate text-[11px] leading-tight text-[var(--text-secondary)]">
                              {action.subtitle}
                            </span>
                          )}
                        </span>
                      </motion.button>
                    );
                  })}
                </div>
              </motion.div>
            ) : (
              <motion.button
                key="fab-trigger"
                layoutId="diet-fab-morph"
                type="button"
                aria-label="Abrir ações rápidas da dieta"
                aria-expanded={open}
                onClick={() => {
                  triggerHaptic("light");
                  setOpen(true);
                }}
                transition={morphTransition}
                className="pointer-events-auto opal-bottom-lit-pill flex h-14 w-14 cursor-pointer items-center justify-center rounded-full border border-[var(--accent-mint-border)] shadow-[var(--shadow-glass)] transition-[transform,opacity] duration-150 active:scale-[0.96]"
              >
                <AppIcon
                  name="plus"
                  size={24}
                  className="text-[var(--accent-mint)]"
                />
              </motion.button>
            )}
          </AnimatePresence>
        </LayoutGroup>
      </div>
    </>
  );
}
