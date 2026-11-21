"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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
  const [condensed, setCondensed] = useState(false);
  const lastScrollYRef = useRef(0);

  useEffect(() => {
    lastScrollYRef.current = window.scrollY;

    const onScroll = () => {
      const currentY = window.scrollY;
      const delta = currentY - lastScrollYRef.current;

      if (currentY <= 28) {
        setCondensed(false);
      } else if (delta > 8 && currentY > 56) {
        setCondensed(true);
      } else if (delta < -6) {
        setCondensed(false);
      }

      lastScrollYRef.current = currentY;
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4"
      style={{
        paddingBottom: "max(12px, env(safe-area-inset-bottom))",
      }}
    >
      <nav
        aria-label="Navegação principal"
        className={`glass-surface pointer-events-auto flex items-center gap-1 rounded-full border border-[var(--border-hairline)] shadow-[var(--shadow-glass)] transition-transform duration-200 ease-[var(--ease-out)] ${
          condensed ? "scale-[0.94] px-2 py-1.5" : "w-full max-w-[380px] px-2.5 py-2"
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
              aria-current={isActive ? "page" : undefined}
              onClick={() => triggerHaptic("light")}
              className={`pressable-touch flex min-h-[44px] flex-1 flex-col items-center justify-center rounded-full px-3 py-1.5 text-center transition-colors duration-150 ${
                isActive
                  ? "bg-[var(--surface-3)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              <AppIcon name={tab.icon} filled={isActive} size={20} />
              <span
                className={`mt-0.5 text-[11px] font-semibold leading-none tracking-[0.01em] transition-opacity duration-150 ${
                  condensed ? "sr-only" : "opacity-100"
                }`}
              >
                {tab.label}
              </span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
