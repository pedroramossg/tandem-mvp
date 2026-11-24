"use client";

import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { triggerHaptic } from "@/lib/haptics";
import { AppIcon, type AppIconName } from "./AppIcon";

interface NavTabItem {
  href: string;
  label: string;
  icon: AppIconName;
}

const NAV_TABS: readonly NavTabItem[] = [
  { href: "/", label: "Hoje", icon: "home" },
  { href: "/dieta", label: "Dieta", icon: "utensils" },
  { href: "/treino", label: "Treino", icon: "dumbbell" },
  { href: "/tandem", label: "Tandem", icon: "chat" },
] as const;

export function LiquidGlassTabBar() {
  const pathname = usePathname() || "/";
  const prefersReducedMotion = useReducedMotion();
  const [condensed, setCondensed] = useState(false);
  const anchorYRef = useRef(0);
  const lastRawYRef = useRef(0);
  const lastDirectionRef = useRef<1 | -1 | 0>(0);

  const expandDock = useCallback(() => {
    setCondensed(false);
    if (typeof window !== "undefined") {
      const y = Math.max(0, window.scrollY);
      anchorYRef.current = y;
      lastRawYRef.current = y;
    }
    lastDirectionRef.current = 0;
  }, []);

  useEffect(() => {
    const SCROLL_DEADZONE_PX = 8;
    const initialY = Math.max(0, window.scrollY);
    anchorYRef.current = initialY;
    lastRawYRef.current = initialY;

    const onScroll = () => {
      const currentY = window.scrollY;
      if (currentY <= 28) {
        setCondensed(false);
        anchorYRef.current = Math.max(0, currentY);
        lastRawYRef.current = Math.max(0, currentY);
        lastDirectionRef.current = 0;
        return;
      }

      const maxScrollY =
        document.documentElement.scrollHeight - window.innerHeight;
      if (maxScrollY > 0 && currentY >= maxScrollY - 4) {
        return;
      }

      const stepDelta = currentY - lastRawYRef.current;
      if (stepDelta !== 0) {
        const nextDir: 1 | -1 = stepDelta > 0 ? 1 : -1;
        if (
          lastDirectionRef.current !== 0 &&
          nextDir !== lastDirectionRef.current
        ) {
          anchorYRef.current = lastRawYRef.current;
        }
        lastDirectionRef.current = nextDir;
        lastRawYRef.current = currentY;
      }

      const deltaFromAnchor = currentY - anchorYRef.current;
      if (Math.abs(deltaFromAnchor) < SCROLL_DEADZONE_PX) {
        return;
      }

      if (deltaFromAnchor > 0 && currentY > 56) {
        setCondensed(true);
      } else if (deltaFromAnchor < 0) {
        setCondensed(false);
      }

      anchorYRef.current = currentY;
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const springTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { type: "spring" as const, duration: 0.34, bounce: 0.14 };

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4"
      style={{
        paddingBottom: "max(12px, env(safe-area-inset-bottom))",
      }}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-[var(--bg-canvas)]/92 via-[var(--bg-canvas)]/55 to-transparent"
      />
      <LayoutGroup id="tandem-liquid-dock">
        <motion.nav
          aria-label="Navegação principal"
          initial={false}
          animate={{
            maxWidth: condensed ? 236 : 380,
          }}
          transition={springTransition}
          onClickCapture={() => {
            if (condensed) {
              expandDock();
            }
          }}
          className={`glass-surface relative z-10 pointer-events-auto flex w-full items-center rounded-full border border-[var(--border-hairline)] shadow-[var(--shadow-glass)] transition-[padding,gap] duration-200 ease-[var(--ease-out)] ${
            condensed ? "gap-0.5 px-2 py-1.5" : "gap-1 px-2.5 py-2"
          }`}
        >
          {NAV_TABS.map((tab) => {
            const isActive =
              tab.href === "/"
                ? pathname === "/"
                : pathname === tab.href || pathname.startsWith(`${tab.href}/`);

            return (
              <Link
                key={tab.href}
                href={tab.href}
                aria-label={tab.label}
                aria-current={isActive ? "page" : undefined}
                onClick={() => triggerHaptic("light")}
                className={`pressable-touch relative flex min-h-[44px] flex-1 flex-col items-center justify-center rounded-full text-center transition-colors duration-150 ${
                  condensed ? "px-2 py-1" : "px-3 py-1.5"
                } ${
                  isActive
                    ? "text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId="tandem-dock-active-pill"
                    aria-hidden="true"
                    transition={springTransition}
                    className="pointer-events-none absolute inset-0 rounded-full border border-[var(--border-glass-highlight)] bg-[var(--surface-3)]/90 shadow-[0_1px_3px_var(--border-hairline)]"
                  />
                )}
                <span className="relative z-10 flex flex-col items-center justify-center">
                  <AppIcon name={tab.icon} filled={isActive} size={20} />
                  <motion.span
                    initial={false}
                    aria-hidden={condensed}
                    animate={
                      condensed
                        ? { height: 0, marginTop: 0, opacity: 0 }
                        : { height: "auto", marginTop: 2, opacity: 1 }
                    }
                    transition={
                      prefersReducedMotion
                        ? { duration: 0.01 }
                        : { type: "spring", duration: 0.28, bounce: 0 }
                    }
                    className="overflow-hidden text-[11px] font-semibold leading-none tracking-[0.01em]"
                  >
                    {tab.label}
                  </motion.span>
                </span>
              </Link>
            );
          })}
        </motion.nav>
      </LayoutGroup>
    </div>
  );
}
