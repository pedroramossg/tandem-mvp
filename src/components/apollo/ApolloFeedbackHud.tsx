"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useSyncExternalStore } from "react";
import { ApolloMascot } from "@/components/apollo/ApolloMascot";
import { AppIcon } from "@/components/ui/AppIcon";
import {
  dismissApolloHud,
  getApolloHudSnapshot,
  subscribeApolloHud,
} from "@/lib/feedback-hud";

const SERVER_SNAPSHOT = null;

function getServerSnapshot() {
  return SERVER_SNAPSHOT;
}

/** Floating iOS Dynamic Island / Liquid Glass status pill powered by feedback-hud. */
export function ApolloFeedbackHud() {
  const hud = useSyncExternalStore(
    subscribeApolloHud,
    getApolloHudSnapshot,
    getServerSnapshot
  );
  const prefersReducedMotion = Boolean(useReducedMotion());

  const isError = hud?.kind === "error";
  const isSuccess = hud?.kind === "success";
  const isThinking = hud?.kind === "thinking";

  const mascotState = isError
    ? "cry"
    : isSuccess
      ? hud.apolloState
      : "blink";

  const moodGlow = isError ? "danger" : isSuccess ? "mint" : "none";

  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-[60] flex justify-center px-4"
      style={{ top: "calc(env(safe-area-inset-top) + 8px)" }}
    >
      <AnimatePresence mode="wait">
        {hud && (
          <motion.div
            key={isError ? `error-${hud.id}` : "apollo-hud-pill"}
            role={isError ? "alert" : "status"}
            aria-live={isError ? "assertive" : "polite"}
            onClick={dismissApolloHud}
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, y: -16, scale: 0.92, filter: "blur(4px)" }
            }
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : { opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, y: -12, scale: 0.94, filter: "blur(4px)" }
            }
            transition={
              prefersReducedMotion
                ? { duration: 0.08 }
                : { type: "spring", stiffness: 440, damping: 30, mass: 0.7 }
            }
            className={`liquid-glass-lens pointer-events-auto flex max-w-[min(92vw,380px)] cursor-pointer items-center gap-2.5 rounded-full py-1.5 pl-2.5 pr-3.5 ${
              isError && !prefersReducedMotion ? "t-shake" : ""
            }`.trim()}
          >
            <ApolloMascot
              state={mascotState}
              size={36}
              priority
              decorative
              moodGlow={moodGlow}
            />

            <span
              className={`min-w-0 flex-1 truncate text-[13px] font-semibold leading-snug ${
                isThinking && !prefersReducedMotion
                  ? "t-shimmer-text"
                  : isError
                    ? "text-[var(--status-danger)]"
                    : "text-[var(--text-primary)]"
              }`}
            >
              {hud.message}
            </span>

            {isSuccess && (
              <span
                aria-hidden="true"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--status-success-soft)] text-[var(--status-success)]"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <motion.path
                    d="M5.5 12.5l4.2 4.2L18.5 7.5"
                    initial={
                      prefersReducedMotion
                        ? { pathLength: 1 }
                        : { pathLength: 0 }
                    }
                    animate={{ pathLength: 1 }}
                    transition={
                      prefersReducedMotion
                        ? { duration: 0 }
                        : { duration: 0.3, delay: 0.06, ease: [0.22, 1, 0.36, 1] }
                    }
                  />
                </svg>
              </span>
            )}

            {isError && (
              <button
                type="button"
                aria-label="Dispensar aviso"
                onClick={(event) => {
                  event.stopPropagation();
                  dismissApolloHud();
                }}
                className="-mr-1.5 flex min-h-[36px] min-w-[36px] shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text-primary)]"
              >
                <AppIcon name="close" size={14} />
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
