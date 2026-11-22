"use client";

import { AppIcon } from "@/components/ui/AppIcon";
import { triggerHaptic } from "@/lib/haptics";

export interface LcdRestTimerProps {
  remainingSeconds: number;
  totalSeconds: number;
  exerciseLabel?: string;
  onAdjust: (deltaSeconds: number) => void;
  onSkip: () => void;
}

export function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function LcdRestTimer({
  remainingSeconds,
  totalSeconds,
  exerciseLabel,
  onAdjust,
  onSkip,
}: LcdRestTimerProps) {
  const pct =
    totalSeconds > 0
      ? Math.max(0, Math.min(100, (remainingSeconds / totalSeconds) * 100))
      : 0;

  return (
    <div
      className="opal-lcd-bezel shadow-sm"
      role="region"
      aria-label="Cronômetro de descanso"
    >
      <div className="opal-lcd-screen px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="block text-[10px] font-bold uppercase tracking-[0.12em] opacity-75">
              Descanso LCD
            </span>
            {exerciseLabel && (
              <span className="block truncate text-[12px] font-semibold opacity-90">
                {exerciseLabel}
              </span>
            )}
          </div>
          <span className="font-lcd text-[30px] font-bold leading-none tracking-[0.04em]">
            {formatMmSs(remainingSeconds)}
          </span>
        </div>

        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-current/15">
          <div
            className="h-full rounded-full bg-current transition-[width] duration-300 ease-linear"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      <div className="mt-2 grid grid-cols-3 gap-1.5 px-1 pb-0.5">
        <button
          type="button"
          onClick={() => {
            triggerHaptic("light");
            onAdjust(-15);
          }}
          className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-2xl bg-[var(--surface-2)] px-3 text-[13px] font-semibold text-[var(--text-primary)]"
        >
          -15s
        </button>
        <button
          type="button"
          onClick={() => {
            triggerHaptic("light");
            onAdjust(15);
          }}
          className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-2xl bg-[var(--surface-2)] px-3 text-[13px] font-semibold text-[var(--text-primary)]"
        >
          +15s
        </button>
        <button
          type="button"
          onClick={() => {
            triggerHaptic("light");
            onSkip();
          }}
          className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-1 rounded-2xl bg-[var(--accent-solid-bg)] px-3 text-[13px] font-semibold text-[var(--accent-solid-fg)]"
        >
          <span>Pular</span>
          <AppIcon name="chevronRight" size={14} />
        </button>
      </div>
    </div>
  );
}

