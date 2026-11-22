"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";

export interface AnimatedNumberProps {
  value: number | string;
  className?: string;
}

/** Displays tabular numeric metrics with a subtle cross-blur tick on change. */
export function AnimatedNumber({ value, className = "" }: AnimatedNumberProps) {
  const prefersReducedMotion = useReducedMotion();
  const display = String(value);

  if (prefersReducedMotion) {
    return (
      <span className={`font-lcd tabular-nums ${className}`.trim()}>
        {display}
      </span>
    );
  }

  return (
    <span
      className={`font-lcd relative inline-flex items-baseline tabular-nums ${className}`.trim()}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={display}
          initial={{ opacity: 0, y: 4, filter: "blur(2px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          exit={{ opacity: 0, y: -4, filter: "blur(2px)" }}
          transition={{
            type: "spring",
            stiffness: 420,
            damping: 32,
            mass: 0.6,
          }}
          className="inline-block"
        >
          {display}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
