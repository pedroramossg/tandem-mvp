"use client";

import { motion, useReducedMotion } from "motion/react";

export interface TandemLogoProps {
  /** Rendered height in pixels; width scales proportionally (710:172 aspect ratio). */
  height?: number;
  /** Animate the two signature 4-point sparkles gently. */
  animated?: boolean;
  className?: string;
  label?: string;
}

const LOGO_ASPECT = 710 / 172;
const SPARKLE_COLOR = "var(--accent-mint)";

/**
 * Official Tandem wordmark (`/brand/tandem-wordmark.png`, zero-background)
 * paired with vector 4-point sparkles positioned at the exact brand coordinates.
 */
export function TandemLogo({
  height = 28,
  animated = true,
  className = "",
  label = "Tandem",
}: TandemLogoProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const width = Math.round(height * LOGO_ASPECT);
  const shouldAnimate = animated && !prefersReducedMotion;

  return (
    <span
      role="img"
      aria-label={label}
      style={{ width, height }}
      className={`relative inline-flex shrink-0 select-none items-center justify-center ${className}`.trim()}
    >
      <svg
        width={width}
        height={height}
        viewBox="0 0 710 172"
        fill="none"
        aria-hidden="true"
        className="h-full w-full overflow-visible"
      >
        <image
          href="/brand/tandem-wordmark.png"
          x="0"
          y="0"
          width="710"
          height="172"
          preserveAspectRatio="xMidYMid meet"
        />

        {/* Smaller top-left 4-point sparkle */}
        <motion.path
          d="M643.5 4 L648.5 20.5 L661 25.5 L648.5 30.5 L643.5 47 L638.5 30.5 L626 25.5 L638.5 20.5 Z"
          fill={SPARKLE_COLOR}
          style={{ transformOrigin: "643.5px 25.5px" }}
          initial={shouldAnimate ? { scale: 0.92, opacity: 0.86 } : false}
          animate={
            shouldAnimate
              ? {
                  scale: [0.9, 1.14, 0.9],
                  opacity: [0.82, 1, 0.82],
                  rotate: [0, 8, 0],
                }
              : undefined
          }
          transition={
            shouldAnimate
              ? {
                  duration: 2.8,
                  repeat: Infinity,
                  ease: "easeInOut",
                }
              : undefined
          }
        />

        {/* Larger lower-right 4-point sparkle */}
        <motion.path
          d="M675 25 L682.5 45.5 L703 53 L682.5 60.5 L675 81 L667.5 60.5 L647 53 L667.5 45.5 Z"
          fill={SPARKLE_COLOR}
          style={{ transformOrigin: "675px 53px" }}
          initial={shouldAnimate ? { scale: 0.94, opacity: 0.92 } : false}
          animate={
            shouldAnimate
              ? {
                  scale: [1, 1.12, 0.92, 1],
                  opacity: [0.9, 1, 0.85, 0.9],
                  rotate: [0, -6, 4, 0],
                }
              : undefined
          }
          transition={
            shouldAnimate
              ? {
                  duration: 3.2,
                  delay: 0.45,
                  repeat: Infinity,
                  ease: "easeInOut",
                }
              : undefined
          }
        />
      </svg>
    </span>
  );
}

