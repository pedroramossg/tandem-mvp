"use client";

import {
  getRingRgb,
  normalizeAvatarRingColor,
  type UserAvatarRingProp,
} from "@/lib/theme/appearance";
import { AppIcon } from "./AppIcon";

export interface UserAvatarProps {
  src?: string | null;
  name?: string | null;
  size?: number;
  ring?: UserAvatarRingProp;
  className?: string;
}

export function UserAvatar({
  src,
  name,
  size = 40,
  ring = "none",
  className = "",
}: UserAvatarProps) {
  const initial = (name?.trim().slice(0, 1) || "T").toUpperCase();
  const hasRing = ring !== "none";
  const resolvedRingColor = hasRing
    ? getRingRgb(normalizeAvatarRingColor(ring, "mint"))
    : null;
  const ringClass = hasRing
    ? ""
    : "border border-[var(--border-hairline)]";

  return (
    <span
      style={{
        width: size,
        height: size,
        ...(resolvedRingColor
          ? {
              boxShadow: `0 0 0 2px var(--bg-canvas), 0 0 0 4px ${resolvedRingColor}`,
            }
          : {}),
      }}
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--accent-mint-soft)] text-[var(--accent-mint-text)] ${ringClass} ${className}`.trim()}
    >
      {src ? (
        <img
          src={src}
          alt={name ? `Foto de perfil de ${name}` : "Foto de perfil"}
          loading="eager"
          decoding="sync"
          className="h-full w-full object-cover"
        />
      ) : initial ? (
        <span
          className="font-bold select-none"
          style={{ fontSize: Math.max(12, Math.round(size * 0.4)) }}
        >
          {initial}
        </span>
      ) : (
        <AppIcon name="user" size={Math.round(size * 0.5)} />
      )}
    </span>
  );
}

