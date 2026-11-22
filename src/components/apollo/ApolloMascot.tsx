"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { APOLLO_ASSETS, type ApolloState } from "./apollo-map";

export type { ApolloState } from "./apollo-map";

export type ApolloMoodGlow = "mint" | "amber" | "ice" | "danger" | "none";

export interface ApolloMascotProps {
  state: ApolloState;
  size?: number;
  priority?: boolean;
  alt?: string;
  className?: string;
  decorative?: boolean;
  moodGlow?: ApolloMoodGlow;
}

const ANIMATED_STATE_MAP: Partial<Record<ApolloState, ApolloState>> = {
  waving: "laugh_wave",
  idle: "blink",
  sad: "cry",
  strong: "flex",
};

const MOOD_GLOW_BACKGROUNDS: Record<Exclude<ApolloMoodGlow, "none">, string> = {
  mint: "radial-gradient(circle, color-mix(in srgb, var(--accent-mint) 26%, transparent) 0%, transparent 72%)",
  amber:
    "radial-gradient(circle, color-mix(in srgb, var(--accent-peach) 28%, transparent) 0%, transparent 72%)",
  ice: "radial-gradient(circle, color-mix(in srgb, var(--accent-violet) 26%, transparent) 0%, transparent 72%)",
  danger:
    "radial-gradient(circle, color-mix(in srgb, var(--status-danger) 24%, transparent) 0%, transparent 72%)",
};

export function ApolloMascot({
  state,
  size = 160,
  priority = false,
  alt,
  className = "",
  decorative = false,
  moodGlow = "none",
}: ApolloMascotProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const staticEntry = APOLLO_ASSETS[state];
  const animatedState = ANIMATED_STATE_MAP[state] ?? state;
  const activeState = prefersReducedMotion ? state : animatedState;
  const animatedEntry = APOLLO_ASSETS[activeState];

  const showStaticOnly = !animatedEntry.animated || prefersReducedMotion;
  const resolvedAlt = decorative ? "" : (alt ?? staticEntry.alt);
  const loading = priority ? "eager" : "lazy";
  const fetchPriority = priority ? "high" : undefined;

  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center select-none ${className}`.trim()}
      style={{ width: size, height: size }}
    >
      {moodGlow !== "none" && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -inset-2 rounded-full transition-opacity duration-300"
          style={{ background: MOOD_GLOW_BACKGROUNDS[moodGlow] }}
        />
      )}
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.picture
          key={activeState}
          initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.94 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={prefersReducedMotion ? undefined : { opacity: 0, scale: 0.94 }}
          transition={
            prefersReducedMotion
              ? { duration: 0 }
              : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
          }
          className="relative z-10 block h-full w-full select-none"
        >
          {showStaticOnly ? (
            <>
              <source srcSet={staticEntry.avif} type="image/avif" />
              <source srcSet={staticEntry.staticWebp} type="image/webp" />
            </>
          ) : (
            <>
              <source
                media="(prefers-reduced-motion: reduce)"
                srcSet={staticEntry.avif}
                type="image/avif"
              />
              <source
                media="(prefers-reduced-motion: reduce)"
                srcSet={staticEntry.staticWebp}
                type="image/webp"
              />
              <source srcSet={animatedEntry.webp} type="image/webp" />
            </>
          )}
          <img
            src={showStaticOnly ? staticEntry.staticWebp : animatedEntry.webp}
            alt={resolvedAlt}
            aria-hidden={decorative || undefined}
            width={size}
            height={size}
            loading={loading}
            decoding="async"
            fetchPriority={fetchPriority}
            draggable={false}
            className="h-full w-full object-contain"
          />
        </motion.picture>
      </AnimatePresence>
    </span>
  );
}
