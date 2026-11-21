"use client";

import { useEffect, useState } from "react";
import { APOLLO_ASSETS, type ApolloState } from "./apollo-map";

export type { ApolloState } from "./apollo-map";

export interface ApolloMascotProps {
  state: ApolloState;
  size?: number;
  priority?: boolean;
  alt?: string;
  className?: string;
  decorative?: boolean;
}

export function ApolloMascot({
  state,
  size = 160,
  priority = false,
  alt,
  className = "",
  decorative = false,
}: ApolloMascotProps) {
  const entry = APOLLO_ASSETS[state];
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    setPrefersReducedMotion(mediaQuery.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setPrefersReducedMotion(event.matches);
    };
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  const showStaticOnly = !entry.animated || prefersReducedMotion;
  const resolvedAlt = decorative ? "" : (alt ?? entry.alt);
  const loading = priority ? "eager" : "lazy";
  const fetchPriority = priority ? "high" : undefined;

  return (
    <picture
      className={`inline-block shrink-0 select-none ${className}`.trim()}
      style={{ width: size, height: size }}
    >
      {showStaticOnly ? (
        <>
          <source srcSet={entry.avif} type="image/avif" />
          <source srcSet={entry.staticWebp} type="image/webp" />
        </>
      ) : (
        <>
          <source
            media="(prefers-reduced-motion: reduce)"
            srcSet={entry.avif}
            type="image/avif"
          />
          <source
            media="(prefers-reduced-motion: reduce)"
            srcSet={entry.staticWebp}
            type="image/webp"
          />
          <source srcSet={entry.webp} type="image/webp" />
        </>
      )}
      <img
        src={showStaticOnly ? entry.staticWebp : entry.webp}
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
    </picture>
  );
}
