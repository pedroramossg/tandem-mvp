"use client";

import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { triggerHaptic } from "@/lib/haptics";
import { AppIcon } from "./AppIcon";

export interface StickyHeaderProps {
  title: string;
  titleNode?: ReactNode;
  condensedTitle?: string;
  condensedTitleNode?: ReactNode;
  subtitle?: string;
  showBack?: boolean;
  backHref?: string;
  onBack?: () => void;
  leftAction?: ReactNode;
  rightAction?: ReactNode;
}

export function StickyHeader({
  title,
  titleNode,
  condensedTitle,
  condensedTitleNode,
  subtitle,
  showBack = false,
  backHref,
  onBack,
  leftAction,
  rightAction,
}: StickyHeaderProps) {
  const router = useRouter();
  const prefersReducedMotion = useReducedMotion();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 28);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const handleBack = () => {
    triggerHaptic("light");
    if (onBack) {
      onBack();
      return;
    }
    router.back();
  };

  const springTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { type: "spring" as const, duration: 0.32, bounce: 0.08 };

  return (
    <header
      className="sticky top-0 z-30"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <motion.div
        aria-hidden="true"
        initial={false}
        animate={{ opacity: scrolled ? 1 : 0 }}
        transition={
          prefersReducedMotion
            ? { duration: 0.01 }
            : { duration: 0.22, ease: "easeOut" }
        }
        className="pointer-events-none absolute inset-0 -z-10 border-b border-[var(--border-hairline)] bg-[var(--surface-glass-strong)] backdrop-blur-2xl backdrop-saturate-150"
      />
      <motion.div
        aria-hidden="true"
        initial={false}
        animate={{ opacity: scrolled ? 1 : 0 }}
        transition={
          prefersReducedMotion
            ? { duration: 0.01 }
            : { duration: 0.22, ease: "easeOut" }
        }
        className="pointer-events-none absolute inset-x-0 top-full -z-10 h-4 bg-gradient-to-b from-[var(--bg-canvas)]/75 to-transparent"
      />

      <div className="mx-auto flex h-14 max-w-xl items-center justify-between gap-2 px-4">
        <div className="flex min-w-[44px] items-center justify-start">
          {leftAction ? (
            leftAction
          ) : showBack || backHref || onBack ? (
            backHref ? (
              <Link
                href={backHref}
                aria-label="Voltar"
                onClick={() => triggerHaptic("light")}
                className="pressable-touch flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
              >
                <AppIcon name="chevronLeft" size={20} />
              </Link>
            ) : (
              <button
                type="button"
                aria-label="Voltar"
                onClick={handleBack}
                className="pressable-touch flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-primary)]"
              >
                <AppIcon name="chevronLeft" size={20} />
              </button>
            )
          ) : null}
        </div>

        <motion.div
          initial={false}
          aria-hidden={!scrolled}
          animate={
            scrolled ? { opacity: 1, y: 0 } : { opacity: 0, y: 4 }
          }
          transition={springTransition}
          className={`min-w-0 flex-1 text-center ${
            scrolled ? "" : "pointer-events-none"
          }`}
        >
          {condensedTitleNode ? (
            <span className="flex items-center justify-center">
              {condensedTitleNode}
            </span>
          ) : (
            <span className="block truncate text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              {condensedTitle ?? title}
            </span>
          )}
        </motion.div>

        <div className="flex min-w-[44px] items-center justify-end">
          {rightAction}
        </div>
      </div>

      <motion.div
        initial={false}
        aria-hidden={scrolled}
        animate={
          scrolled
            ? { height: 0, opacity: 0, y: -6 }
            : { height: "auto", opacity: 1, y: 0 }
        }
        transition={springTransition}
        className="mx-auto max-w-xl overflow-hidden px-4"
      >
        <div className="pb-3">
          <h1 className="text-[28px] font-bold leading-[1.12] tracking-[-0.04em] text-[var(--text-primary)]">
            {titleNode ?? title}
          </h1>
          {subtitle && (
            <p className="mt-1 text-[14px] leading-snug text-[var(--text-secondary)]">
              {subtitle}
            </p>
          )}
        </div>
      </motion.div>
    </header>
  );
}
