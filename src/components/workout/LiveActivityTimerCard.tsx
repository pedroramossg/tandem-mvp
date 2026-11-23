"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { AppIcon } from "@/components/ui/AppIcon";
import { triggerHaptic } from "@/lib/haptics";
import { formatClockDisplay } from "@/lib/workouts/active-timer-storage";

export interface TimerPresetOption {
  label: string;
  seconds: number;
}

export const CARDIO_TIMER_PRESETS: ReadonlyArray<TimerPresetOption> = [
  { label: "Livre", seconds: 0 },
  { label: "15m", seconds: 15 * 60 },
  { label: "20m", seconds: 20 * 60 },
  { label: "30m", seconds: 30 * 60 },
  { label: "45m", seconds: 45 * 60 },
];

export interface LiveActivityTimerCardProps {
  badgeLabel: string;
  statusLabel: string;
  displaySeconds: number;
  elapsedSeconds: number;
  targetSeconds: number;
  progressFraction: number;
  running: boolean;
  isTargetReached?: boolean;
  estimatedEndLabel?: string | null;
  accent?: "mint" | "amber";
  presets?: ReadonlyArray<TimerPresetOption>;
  onSelectTargetSeconds?: (seconds: number) => void;
  onToggleRun: () => void;
  onFinishClick: () => void;
  onResetClick: () => void;
  onHeaderAction?: () => void;
  headerActionLabel?: string;
}

/**
 * Apple Live-Activity / Dynamic-Island inspired timer card with thick SVG progress
 * ring, tabular digits, wall-clock end-time cue, and tactile pause/play action.
 */
export function LiveActivityTimerCard({
  badgeLabel,
  statusLabel,
  displaySeconds,
  elapsedSeconds,
  targetSeconds,
  progressFraction,
  running,
  isTargetReached = false,
  estimatedEndLabel = null,
  accent = "mint",
  presets = CARDIO_TIMER_PRESETS,
  onSelectTargetSeconds,
  onToggleRun,
  onFinishClick,
  onResetClick,
  onHeaderAction,
  headerActionLabel,
}: LiveActivityTimerCardProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());

  const ringSize = 104;
  const strokeWidth = 9;
  const radius = (ringSize - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clampedFraction = Math.max(0, Math.min(1, progressFraction));
  const dashOffset = circumference * (1 - clampedFraction);

  const isAmber = accent === "amber";
  const ringBayBg = isAmber
    ? "bg-[var(--accent-peach-soft)] border-[var(--border-hairline-strong)]"
    : "bg-[var(--accent-mint-soft)] border-[var(--accent-mint-border)]";
  const ringStrokeVar = isAmber ? "var(--accent-peach)" : "var(--accent-mint)";
  const accentTextClass = isAmber
    ? "text-[var(--accent-peach)]"
    : "text-[var(--accent-mint-text)]";
  const activePresetClass = isAmber
    ? "border-[var(--accent-peach)] bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]"
    : "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]";

  return (
    <div className="space-y-3">
      {/* Floating Duration Preset Pills (Reference 2 style) */}
      {presets.length > 0 && onSelectTargetSeconds && (
        <div
          className="flex items-center justify-center gap-1.5"
          role="group"
          aria-label="Meta de duração do cronômetro"
        >
          {presets.map((preset) => {
            const active = targetSeconds === preset.seconds;
            return (
              <button
                key={preset.label}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  triggerHaptic("light");
                  onSelectTargetSeconds(preset.seconds);
                }}
                className={`pressable-touch font-lcd flex min-h-[44px] flex-1 cursor-pointer items-center justify-center rounded-full border px-2.5 text-[12px] font-bold transition-[background-color,border-color,color,transform] active:scale-[0.96] disabled:active:scale-100 ${
                  active
                    ? activePresetClass
                    : "border-[var(--border-hairline)] bg-[var(--surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Apple Live Activity Hero Container */}
      <div
        role="region"
        aria-label={`Cronômetro ${badgeLabel}`}
        className={`relative overflow-hidden rounded-[30px] border p-4 shadow-[var(--shadow-glass)] transition-colors ${
          running
            ? isAmber
              ? "border-[var(--accent-peach)] bg-[var(--surface-1)]"
              : "border-[var(--accent-mint-border)] bg-[var(--surface-1)]"
            : "border-[var(--border-hairline-strong)] bg-[var(--surface-1)]"
        }`}
      >
        {/* Subtle top rim highlight tracking progress */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-4 top-0 h-[3px] overflow-hidden rounded-full bg-[var(--surface-3)]"
        >
          <div
            className="h-full rounded-full transition-[width] duration-300 ease-linear"
            style={{
              width: `${Math.round(clampedFraction * 100)}%`,
              backgroundColor: ringStrokeVar,
            }}
          />
        </div>

        <div className="flex items-center justify-between gap-3 pt-1">
          {/* Left Readout & Controls */}
          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1.5 text-[12px] font-semibold ${accentTextClass}`}
              >
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 rounded-full ${
                    running
                      ? `${isAmber ? "bg-[var(--accent-peach)]" : "bg-[var(--accent-mint)]"} ${prefersReducedMotion ? "" : "animate-pulse"}`
                      : "bg-[var(--text-muted)]"
                  }`}
                />
                <span>{badgeLabel}</span>
              </span>

              {onHeaderAction && headerActionLabel && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("light");
                    onHeaderAction();
                  }}
                  className="inline-flex min-h-[28px] cursor-pointer items-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] active:scale-[0.96]"
                >
                  {headerActionLabel}
                </button>
              )}
            </div>

            <div>
              <div className="flex items-center gap-2 text-[11px] font-medium text-[var(--text-secondary)]">
                <span>
                  {isTargetReached
                    ? "Meta concluída!"
                    : running
                      ? statusLabel
                      : "Pausado"}
                </span>
                {estimatedEndLabel && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-2 py-0.5 font-semibold text-[var(--text-primary)]">
                    <AppIcon name="bell" size={11} />
                    <span className="font-lcd">{estimatedEndLabel}</span>
                  </span>
                )}
              </div>

              <p
                className={`font-lcd mt-0.5 text-[44px] font-bold leading-none tracking-[-0.03em] tabular-nums ${
                  isTargetReached
                    ? accentTextClass
                    : "text-[var(--text-primary)]"
                }`}
              >
                {formatClockDisplay(displaySeconds)}
              </p>

              {targetSeconds > 0 && (
                <p className="font-lcd mt-1 text-[11px] text-[var(--text-muted)]">
                  Decorrido: {formatClockDisplay(elapsedSeconds)}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("confirm");
                  onFinishClick();
                }}
                className="pressable-touch flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--surface-3)] px-4 text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-2)] active:scale-[0.96]"
              >
                <AppIcon name="check" size={15} />
                <span>Concluir</span>
              </button>

              <button
                type="button"
                aria-label="Zerar cronômetro"
                onClick={() => {
                  triggerHaptic("light");
                  onResetClick();
                }}
                className="pressable-touch flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] px-3 text-[12px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] active:scale-[0.96]"
              >
                Zerar
              </button>
            </div>
          </div>

          {/* Right Live Activity Ring Bay (Reference 2 style) */}
          <div
            className={`relative flex h-[126px] w-[126px] shrink-0 items-center justify-center rounded-[28px] border ${ringBayBg}`}
          >
            <svg
              width={ringSize}
              height={ringSize}
              viewBox={`0 0 ${ringSize} ${ringSize}`}
              className="-rotate-90"
              aria-hidden="true"
            >
              <circle
                cx={ringSize / 2}
                cy={ringSize / 2}
                r={radius}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.14}
                strokeWidth={strokeWidth}
              />
              <circle
                cx={ringSize / 2}
                cy={ringSize / 2}
                r={radius}
                fill="none"
                stroke={ringStrokeVar}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                className="transition-[stroke-dashoffset] duration-300 ease-linear"
              />
            </svg>

            <motion.button
              type="button"
              aria-label={running ? "Pausar cronômetro" : "Retomar cronômetro"}
              aria-pressed={running}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
              onClick={() => {
                triggerHaptic("light");
                onToggleRun();
              }}
              className="absolute flex h-[62px] w-[62px] cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-1)] text-[var(--text-primary)] shadow-md"
            >
              <AnimatePresence mode="popLayout" initial={false}>
                {running ? (
                  <motion.span
                    key="pause-glyph"
                    initial={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, scale: 0.4, filter: "blur(3px)" }
                    }
                    animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                    exit={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, scale: 0.4, filter: "blur(3px)" }
                    }
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    className="flex items-center gap-1.5"
                    aria-hidden="true"
                  >
                    <span className="h-5 w-1.5 rounded-full bg-current" />
                    <span className="h-5 w-1.5 rounded-full bg-current" />
                  </motion.span>
                ) : (
                  <motion.span
                    key="play-glyph"
                    initial={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, scale: 0.4, filter: "blur(3px)" }
                    }
                    animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                    exit={
                      prefersReducedMotion
                        ? { opacity: 0 }
                        : { opacity: 0, scale: 0.4, filter: "blur(3px)" }
                    }
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    className="ml-0.5 inline-flex items-center justify-center"
                    aria-hidden="true"
                  >
                    <svg width="20" height="22" viewBox="0 0 20 22" fill="currentColor">
                      <path d="M3 2.5a1.5 1.5 0 0 1 2.28-1.28l12.5 7.5a1.5 1.5 0 0 1 0 2.56l-12.5 7.5A1.5 1.5 0 0 1 3 17.5v-15z" />
                    </svg>
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface DynamicIslandTimerPillProps {
  label: string;
  displaySeconds: number;
  running: boolean;
  accent?: "mint" | "amber";
  onResume: () => void;
}

/**
 * Compact Apple Dynamic Island floating pill rendered when the user minimizes
 * an active Cardio or Jiu-Jitsu workout timer so they can monitor it at a glance.
 */
export function DynamicIslandTimerPill({
  label,
  displaySeconds,
  running,
  accent = "mint",
  onResume,
}: DynamicIslandTimerPillProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const isAmber = accent === "amber";

  return (
    <motion.button
      type="button"
      initial={
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, y: -12, scale: 0.94 }
      }
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={
        prefersReducedMotion
          ? { opacity: 0 }
          : { opacity: 0, y: -10, scale: 0.94 }
      }
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
      onClick={() => {
        triggerHaptic("light");
        onResume();
      }}
      aria-label={`Abrir cronômetro em andamento: ${label}`}
      className="pressable-touch mx-auto flex min-h-[44px] w-full max-w-[340px] cursor-pointer items-center justify-between gap-3 rounded-full border border-[var(--border-hairline-strong)] bg-[var(--surface-1)] px-4 py-2 shadow-[var(--shadow-glass)]"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
            isAmber
              ? "bg-[var(--accent-peach-soft)] text-[var(--accent-peach)]"
              : "bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)]"
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-2.5 w-2.5 rounded-full bg-current ${
              running && !prefersReducedMotion ? "animate-pulse" : ""
            }`}
          />
        </span>
        <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
          {label}
        </span>
      </div>

      <span
        className={`font-lcd shrink-0 text-[15px] font-bold tabular-nums ${
          isAmber ? "text-[var(--accent-peach)]" : "text-[var(--accent-mint-text)]"
        }`}
      >
        {formatClockDisplay(displaySeconds)}
      </span>
    </motion.button>
  );
}

