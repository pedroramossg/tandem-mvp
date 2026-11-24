import type { ReactNode } from "react";
import { WebVitalsReporter } from "@/components/pwa/WebVitalsReporter";
import { StreakCelebrationModal } from "@/components/streak/StreakCelebrationModal";
import { LiquidGlassTabBar } from "@/components/ui/LiquidGlassTabBar";

export default function AppShellLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell-root relative flex min-h-dvh w-full flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-[360px]"
        style={{ backgroundImage: "var(--halo-ambient)" }}
      />
      <WebVitalsReporter />
      <StreakCelebrationModal />
      <main className="relative mx-auto flex w-full max-w-xl flex-1 flex-col pb-28">
        {children}
      </main>
      <LiquidGlassTabBar />
    </div>
  );
}

