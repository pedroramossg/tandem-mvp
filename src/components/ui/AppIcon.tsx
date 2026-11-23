"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { SVGProps } from "react";

export type AppIconName =
  | "home"
  | "utensils"
  | "dumbbell"
  | "chat"
  | "flame"
  | "drop"
  | "check"
  | "checkCircle"
  | "close"
  | "chevronLeft"
  | "chevronRight"
  | "plus"
  | "minus"
  | "camera"
  | "timer"
  | "settings"
  | "bell"
  | "snowflake"
  | "trendUp"
  | "send"
  | "heart"
  | "clap"
  | "flex"
  | "lock"
  | "bolt"
  | "trash"
  | "edit"
  | "user"
  | "logout"
  | "copy"
  | "eye"
  | "eyeOff"
  | "search"
  | "calendar"
  | "share"
  | "activity"
  | "kimono";

export interface AppIconProps extends Omit<SVGProps<SVGSVGElement>, "name"> {
  name: AppIconName;
  filled?: boolean;
  size?: number;
  label?: string;
}

export function AppIcon({
  name,
  filled = false,
  size = 22,
  strokeWidth = 1.9,
  label,
  className = "",
  ...rest
}: AppIconProps) {
  const a11yProps = label
    ? ({ role: "img", "aria-label": label } as const)
    : ({ "aria-hidden": true } as const);

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`.trim()}
      {...a11yProps}
      {...rest}
    >
      {renderIconPaths(name, filled)}
    </svg>
  );
}

export interface IconSwapProps extends AppIconProps {
  /** Override transition key when swapping between states. */
  swapKey?: string;
}

/** Smoothly cross-fades and scales between icon states on the GPU (respects reduced motion). */
export function IconSwap({
  name,
  filled = false,
  swapKey,
  size = 22,
  className = "",
  ...rest
}: IconSwapProps) {
  const prefersReducedMotion = useReducedMotion();
  const resolvedKey = swapKey ?? `${name}-${filled ? "filled" : "outline"}`;

  if (prefersReducedMotion) {
    return (
      <AppIcon
        name={name}
        filled={filled}
        size={size}
        className={className}
        {...rest}
      />
    );
  }

  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={resolvedKey}
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          transition={{ duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
          className="inline-flex items-center justify-center"
        >
          <AppIcon
            name={name}
            filled={filled}
            size={size}
            className={className}
            {...rest}
          />
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

function renderIconPaths(name: AppIconName, filled: boolean) {
  switch (name) {
    case "home":
      return filled ? (
        <path
          d="M3.5 10.6L12 3.5l8.5 7.1V20a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5.75a2.5 2.5 0 0 0-5 0v5.75H5A1.5 1.5 0 0 1 3.5 20v-9.4z"
          fill="currentColor"
          stroke="none"
        />
      ) : (
        <path d="M3.5 10.6L12 3.5l8.5 7.1V19.5a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5.5a2.5 2.5 0 0 0-5 0V21H5a1.5 1.5 0 0 1-1.5-1.5v-8.9z" />
      );

    case "utensils":
      return filled ? (
        <>
          <path d="M5.75 3v6.8a2.75 2.75 0 0 0 5.5 0V3" strokeWidth={2.3} />
          <path d="M8.5 3v18" strokeWidth={2.3} />
          <path
            d="M15.2 3c2.4 1.6 3.3 4.5 3.3 8.2v.3a1 1 0 0 1-1 1h-1.3V21a1 1 0 0 1-2 0V4a1 1 0 0 1 1-1z"
            fill="currentColor"
            stroke="none"
          />
        </>
      ) : (
        <>
          <path d="M6 3v7.5a2.5 2.5 0 0 0 5 0V3" />
          <path d="M8.5 3v18" />
          <path d="M16 3c1.9 1.6 2.5 4.4 2.5 7.5H16V21" />
        </>
      );

    case "dumbbell":
      return filled ? (
        <>
          <rect
            x="2.2"
            y="8"
            width="2.6"
            height="8"
            rx="1.1"
            fill="currentColor"
            stroke="none"
          />
          <rect
            x="5.4"
            y="5.7"
            width="3.1"
            height="12.6"
            rx="1.3"
            fill="currentColor"
            stroke="none"
          />
          <rect
            x="15.5"
            y="5.7"
            width="3.1"
            height="12.6"
            rx="1.3"
            fill="currentColor"
            stroke="none"
          />
          <rect
            x="19.2"
            y="8"
            width="2.6"
            height="8"
            rx="1.1"
            fill="currentColor"
            stroke="none"
          />
          <path d="M8.5 12h7" strokeWidth={2.8} />
        </>
      ) : (
        <>
          <path d="M6.5 6.5v11" />
          <path d="M17.5 6.5v11" />
          <path d="M3.5 8.5v7" />
          <path d="M20.5 8.5v7" />
          <path d="M6.5 12h11" strokeWidth={2} />
        </>
      );

    case "chat":
      return filled ? (
        <path
          d="M12 3.75c-4.97 0-9 3.45-9 7.7 0 2.13 1.01 4.05 2.65 5.44-.18 1.28-.66 2.58-1.45 3.6 1.72-.16 3.33-.76 4.62-1.66.99.27 2.06.42 3.18.42 4.97 0 9-3.45 9-7.7s-4.03-7.8-9-7.8z"
          fill="currentColor"
          stroke="none"
        />
      ) : (
        <path d="M12 4C7.03 4 3 7.36 3 11.5c0 2.08 1.02 3.96 2.66 5.32-.17 1.24-.63 2.48-1.38 3.45 1.66-.16 3.22-.74 4.48-1.6 1 .27 2.1.43 3.24.43 4.97 0 9-3.36 9-7.5S16.97 4 12 4z" />
      );

    case "flame":
      return filled ? (
        <path
          d="M12.6 2.6c.4 2.8-1.1 4.6-2.8 6.1-1.6 1.4-2.8 3.1-2.8 5.4a5 5 0 0 0 10 0c0-2.5-1.3-4.6-2.5-6.1-.4 1.2-1.1 2-2.1 2.2.8-2.3.7-5-.2-7.6h.4z"
          fill="currentColor"
          stroke="none"
        />
      ) : (
        <path d="M12.5 2.8c.4 2.7-1.1 4.5-2.7 5.9-1.6 1.4-2.8 3.1-2.8 5.4a5 5 0 0 0 10 0c0-2.5-1.3-4.6-2.5-6.1-.4 1.2-1.1 2-2.1 2.2.7-2.2.6-4.9-.1-7.4z" />
      );

    case "drop":
      return filled ? (
        <path
          d="M12 3.2C9.1 7.1 6.2 10.6 6.2 14.3a5.8 5.8 0 0 0 11.6 0c0-3.7-2.9-7.2-5.8-11.1z"
          fill="currentColor"
          stroke="none"
        />
      ) : (
        <path d="M12 3.5C9.2 7.2 6.5 10.6 6.5 14.2a5.5 5.5 0 0 0 11 0c0-3.6-2.7-7-5.5-10.7z" />
      );

    case "check":
      return <path d="M5.5 12.5l4.2 4.2L18.5 7.5" />;

    case "checkCircle":
      return filled ? (
        <>
          <circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none" />
          <path
            d="M8.2 12.4l2.5 2.5 5.2-5.3"
            stroke="var(--accent-solid-fg)"
            strokeWidth={2.2}
          />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="9.5" />
          <path d="M8.5 12.3l2.4 2.4 4.8-4.9" />
        </>
      );

    case "close":
      return (
        <>
          <path d="M6.5 6.5l11 11" />
          <path d="M17.5 6.5l-11 11" />
        </>
      );

    case "chevronLeft":
      return <path d="M15 5.5L8.5 12 15 18.5" />;

    case "chevronRight":
      return <path d="M9.5 5.5L16 12l-6.5 6.5" />;

    case "plus":
      return (
        <>
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </>
      );

    case "minus":
      return <path d="M5 12h14" />;

    case "camera":
      return (
        <>
          <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.2-1.8a1.5 1.5 0 0 1 1.25-.7h2.1a1.5 1.5 0 0 1 1.25.7L15.5 6h2A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5v-9z" />
          <circle
            cx="12"
            cy="13"
            r="3.5"
            fill={filled ? "currentColor" : "none"}
          />
        </>
      );

    case "timer":
      return (
        <>
          <path d="M9.5 2.5h5" />
          <path d="M12 13V8.5" />
          <circle cx="12" cy="13.5" r="7.5" />
        </>
      );

    case "settings":
      return (
        <>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.26.59.84.99 1.49 1H21a2 2 0 1 1 0 4h-.09c-.65.01-1.23.41-1.51 1z" />
        </>
      );

    case "bell":
      return filled ? (
        <>
          <path
            d="M12 3a6 6 0 0 0-6 6v3.7l-1.35 2.25A1 1 0 0 0 5.5 16.5h13a1 1 0 0 0 .85-1.55L18 12.7V9a6 6 0 0 0-6-6z"
            fill="currentColor"
            stroke="none"
          />
          <path d="M9.5 18.5a2.5 2.5 0 0 0 5 0" />
        </>
      ) : (
        <>
          <path d="M18 9a6 6 0 1 0-12 0c0 3.7-1.4 5.5-2 6.5h16c-.6-1-2-2.8-2-6.5z" />
          <path d="M9.5 18.5a2.5 2.5 0 0 0 5 0" />
        </>
      );

    case "snowflake":
      return filled ? (
        <>
          <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
          <path d="M12 3v18" strokeWidth={2.35} />
          <path d="M4.2 7.5l15.6 9" strokeWidth={2.35} />
          <path d="M19.8 7.5l-15.6 9" strokeWidth={2.35} />
          <path d="M9.5 5L12 7l2.5-2" strokeWidth={2.3} />
          <path d="M9.5 19l2.5-2 2.5 2" strokeWidth={2.3} />
        </>
      ) : (
        <>
          <path d="M12 3v18" />
          <path d="M4.2 7.5l15.6 9" />
          <path d="M19.8 7.5l-15.6 9" />
          <path d="M9.5 5L12 7l2.5-2" />
          <path d="M9.5 19l2.5-2 2.5 2" />
        </>
      );

    case "trendUp":
      return (
        <>
          <path d="M3.5 17l6-6 4 4 7-7" />
          <path d="M15.5 8h5v5" />
        </>
      );

    case "send":
      return filled ? (
        <path
          d="M21.2 3.3a.9.9 0 0 0-.96-.17L3.1 10.6a.9.9 0 0 0 .06 1.68l6.26 2.15 2.15 6.26a.9.9 0 0 0 1.68.06l7.47-17.14a.9.9 0 0 0-.52-.31z"
          fill="currentColor"
          stroke="none"
        />
      ) : (
        <>
          <path d="M21 3L10 14" />
          <path d="M21 3l-7 18-4-7-7-4 18-7z" />
        </>
      );

    case "heart":
      return filled ? (
        <path
          d="M12 20.5s-7.5-4.7-9-9.4A5.1 5.1 0 0 1 12 6.8a5.1 5.1 0 0 1 9 4.3c-1.5 4.7-9 9.4-9 9.4z"
          fill="currentColor"
          stroke="none"
        />
      ) : (
        <path d="M12 20.2s-7.2-4.5-8.7-9A4.9 4.9 0 0 1 12 7.1a4.9 4.9 0 0 1 8.7 4.1c-1.5 4.5-8.7 9-8.7 9z" />
      );

    case "clap":
      return filled ? (
        <>
          <path
            d="M10.5 4.2c.6 4.7 2.5 6.6 7.2 7.2-4.7.6-6.6 2.5-7.2 7.2-.6-4.7-2.5-6.6-7.2-7.2 4.7-.6 6.6-2.5 7.2-7.2z"
            fill="currentColor"
            stroke="none"
          />
          <path
            d="M18.4 2.4c.3 2 1.2 2.9 3.2 3.2-2 .3-2.9 1.2-3.2 3.2-.3-2-1.2-2.9-3.2-3.2 2-.3 2.9-1.2 3.2-3.2z"
            fill="currentColor"
            stroke="none"
          />
          <path d="M18.4 16v3.2" strokeWidth={1.9} />
          <path d="M16.8 17.6H20" strokeWidth={1.9} />
        </>
      ) : (
        <>
          <path d="M10.5 4.5c.6 4.5 2.4 6.3 6.9 6.9-4.5.6-6.3 2.4-6.9 6.9-.6-4.5-2.4-6.3-6.9-6.9 4.5-.6 6.3-2.4 6.9-6.9z" />
          <path d="M18.4 2.8c.3 1.7 1.1 2.5 2.8 2.8-1.7.3-2.5 1.1-2.8 2.8-.3-1.7-1.1-2.5-2.8-2.8 1.7-.3 2.5-1.1 2.8-2.8z" />
          <path d="M18.4 16.2V19" />
          <path d="M17 17.6h2.8" />
        </>
      );

    case "flex":
      return filled ? (
        <path
          d="M7 19.5h9.2a4.3 4.3 0 0 0 4.3-4.3c0-2.2-1.6-4-3.7-4.3a4.6 4.6 0 0 0-3.2 1.2l-1-3.2.9-.4a1.7 1.7 0 0 0 1.1-1.6V6a1.7 1.7 0 0 0-1.7-1.7h-2.1a1.7 1.7 0 0 0-1.6 1.2L7.7 10a5.2 5.2 0 0 0-3.2 4.8A4.7 4.7 0 0 0 7 19.5z"
          fill="currentColor"
          stroke="none"
        />
      ) : (
        <>
          <path d="M7 19.5h9.2a4.3 4.3 0 0 0 4.3-4.3c0-2.2-1.6-4-3.7-4.3a4.6 4.6 0 0 0-3.2 1.2l-1-3.2.9-.4a1.7 1.7 0 0 0 1.1-1.6V6a1.7 1.7 0 0 0-1.7-1.7h-2.1a1.7 1.7 0 0 0-1.6 1.2L7.7 10a5.2 5.2 0 0 0-3.2 4.8A4.7 4.7 0 0 0 7 19.5z" />
          <path d="M9.6 14.8c1.1-1.4 3-2.1 4.8-1.8" />
        </>
      );

    case "lock":
      return (
        <>
          <rect
            x="4.5"
            y="10.5"
            width="15"
            height="10"
            rx="2.5"
            fill={filled ? "currentColor" : "none"}
          />
          <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
        </>
      );

    case "bolt":
      return filled ? (
        <path
          d="M13.5 2.5L5.2 13h6.1l-1 8.5L18.8 11h-6.1l.8-8.5z"
          fill="currentColor"
          stroke="none"
        />
      ) : (
        <path d="M13.5 2.8L5.5 13h6l-1 8.2L18.5 11h-6l1-8.2z" />
      );

    case "trash":
      return filled ? (
        <>
          <path d="M4.5 6.5h15" strokeWidth={2.3} />
          <path d="M9.5 6.5V4.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2" strokeWidth={2.3} />
          <path
            d="M6.8 8h10.4l-.8 11.2a1.6 1.6 0 0 1-1.6 1.5H9.2a1.6 1.6 0 0 1-1.6-1.5L6.8 8z"
            fill="currentColor"
            stroke="none"
          />
        </>
      ) : (
        <>
          <path d="M4.5 6.5h15" />
          <path d="M9.5 6.5V4.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2" />
          <path d="M7 6.5l.8 12.5a1.5 1.5 0 0 0 1.5 1.4h5.4a1.5 1.5 0 0 0 1.5-1.4L17 6.5" />
        </>
      );

    case "edit":
      return filled ? (
        <>
          <path
            d="M14.2 6.1l3.7 3.7-9.1 9.1-4.5.9.9-4.5 9-9.2z"
            fill="currentColor"
            stroke="none"
          />
          <path
            d="M15.8 4.5l1.1-1.1a1.6 1.6 0 0 1 2.3 0l1.4 1.4a1.6 1.6 0 0 1 0 2.3l-1.1 1.1-3.7-3.7z"
            fill="currentColor"
            stroke="none"
          />
        </>
      ) : (
        <>
          <path d="M16.5 4.2l3.3 3.3L8.2 19.1l-4.1.8.8-4.1L16.5 4.2z" />
          <path d="M14.2 6.5l3.3 3.3" />
        </>
      );

    case "user":
      return filled ? (
        <>
          <circle cx="12" cy="8" r="4" fill="currentColor" stroke="none" />
          <path
            d="M4.5 20a7.5 7.5 0 0 1 15 0"
            fill="currentColor"
            stroke="none"
          />
        </>
      ) : (
        <>
          <circle cx="12" cy="8" r="3.8" />
          <path d="M4.8 19.8a7.4 7.4 0 0 1 14.4 0" />
        </>
      );

    case "logout":
      return (
        <>
          <path d="M14 4.5H6.5A2 2 0 0 0 4.5 6.5v11a2 2 0 0 0 2 2H14" />
          <path d="M10.5 12h9" />
          <path d="M16.5 8.5L20 12l-3.5 3.5" />
        </>
      );

    case "copy":
      return (
        <>
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15H4a1.5 1.5 0 0 1-1.5-1.5V4A1.5 1.5 0 0 1 4 2.5h9.5A1.5 1.5 0 0 1 15 4v1" />
        </>
      );

    case "eye":
      return (
        <>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
          <circle cx="12" cy="12" r="2.8" />
        </>
      );

    case "eyeOff":
      return (
        <>
          <path d="M3 3l18 18" />
          <path d="M10.6 6.2A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a16.8 16.8 0 0 1-3.2 4" />
          <path d="M6.4 8.2A16.5 16.5 0 0 0 2.5 12s3.5 6 9.5 6c1.5 0 2.9-.3 4.1-.9" />
        </>
      );

    case "search":
      return filled ? (
        <>
          <circle
            cx="11"
            cy="11"
            r="6.5"
            fill="currentColor"
            fillOpacity={0.18}
            strokeWidth={2.4}
          />
          <path d="M15.8 15.8L20.5 20.5" strokeWidth={2.5} />
        </>
      ) : (
        <>
          <circle cx="11" cy="11" r="6.5" />
          <path d="M16 16l4.5 4.5" />
        </>
      );

    case "calendar":
      return filled ? (
        <>
          <path
            d="M3.5 7.5A2.5 2.5 0 0 1 6 5h12a2.5 2.5 0 0 1 2.5 2.5V10h-17V7.5z"
            fill="currentColor"
            stroke="none"
          />
          <rect
            x="3.5"
            y="5"
            width="17"
            height="15.5"
            rx="2.5"
            strokeWidth={2.3}
          />
          <path d="M8 2.8v3.6" strokeWidth={2.3} />
          <path d="M16 2.8v3.6" strokeWidth={2.3} />
        </>
      ) : (
        <>
          <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
          <path d="M8 3v4" />
          <path d="M16 3v4" />
          <path d="M3.5 9.5h17" />
        </>
      );

    case "share":
      return (
        <>
          <path d="M12 3v12" />
          <path d="m8 7 4-4 4 4" />
          <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
        </>
      );

    case "activity":
      return filled ? (
        <path
          d="M3 12h3.5l2.5-6.5 4 13 3-8.5 2 2H21"
          strokeWidth={2.5}
        />
      ) : (
        <path d="M3 12h3.5l2.5-6.5 4 13 3-8.5 2 2H21" />
      );

    case "kimono":
      return filled ? (
        <>
          <path
            d="M5.5 5.5 9.5 3.5 12 8.5 14.5 3.5 18.5 5.5 20 9.5l-2.8 1.4-.7 9.6H7.5l-.7-9.6L4 9.5l1.5-4z"
            fill="currentColor"
            fillOpacity={0.22}
            strokeWidth={2.1}
          />
          <path d="M7.5 14.5h9" strokeWidth={2.4} />
        </>
      ) : (
        <>
          <path d="M5.5 5.5 9.5 3.5 12 8.5 14.5 3.5 18.5 5.5 20 9.5l-2.8 1.4-.7 9.6H7.5l-.7-9.6L4 9.5l1.5-4z" />
          <path d="M7.8 14.5h8.4" />
        </>
      );
  }
}
