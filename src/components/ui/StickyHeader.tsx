"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { triggerHaptic } from "@/lib/haptics";
import { AppIcon } from "./AppIcon";

export interface StickyHeaderProps {
  title: string;
  condensedTitle?: string;
  subtitle?: string;
  showBack?: boolean;
  backHref?: string;
  onBack?: () => void;
  leftAction?: ReactNode;
  rightAction?: ReactNode;
}

export function StickyHeader({
  title,
  condensedTitle,
  subtitle,
  showBack = false,
  backHref,
  onBack,
  leftAction,
  rightAction,
}: StickyHeaderProps) {
  const router = useRouter();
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

  return (
    <header
      className={`sticky top-0 z-30 transition-colors duration-200 ${
        scrolled ? "glass-surface" : "bg-transparent"
      }`}
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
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

        <div
          className={`min-w-0 flex-1 text-center transition-opacity duration-200 ${
            scrolled ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
        >
          <span className="block truncate text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
            {condensedTitle ?? title}
          </span>
        </div>

        <div className="flex min-w-[44px] items-center justify-end">
          {rightAction}
        </div>
      </div>

      <div
        className={`mx-auto max-w-xl overflow-hidden px-4 transition-all duration-200 ease-[var(--ease-out)] ${
          scrolled
            ? "max-h-0 pb-0 opacity-0"
            : "max-h-28 pb-3 opacity-100"
        }`}
      >
        <h1 className="text-[28px] font-bold leading-[1.12] tracking-[-0.04em] text-[var(--text-primary)]">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-1 text-[14px] leading-snug text-[var(--text-secondary)]">
            {subtitle}
          </p>
        )}
      </div>

      {scrolled && (
        <div
          aria-hidden="true"
          className="pointer-events-none h-3 w-full bg-gradient-to-b from-[var(--bg-canvas)]/60 to-transparent"
        />
      )}
    </header>
  );
}
