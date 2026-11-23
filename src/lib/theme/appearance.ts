export const APP_ACCENT_IDS = [
  "mint",
  "blue",
  "red",
  "orange",
  "violet",
  "gold",
] as const;

export type AppAccentId = (typeof APP_ACCENT_IDS)[number];

export const AVATAR_RING_COLOR_IDS = [
  "mint",
  "blue",
  "red",
  "orange",
  "violet",
  "pink",
  "gold",
] as const;

export type AvatarRingColorId = (typeof AVATAR_RING_COLOR_IDS)[number];
export type UserAvatarRingProp = AvatarRingColorId | "none";

export const STORY_ACCENT_COLOR_IDS = [
  "mint",
  "blue",
  "red",
  "orange",
  "violet",
  "gold",
  "white",
] as const;

export type StoryAccentColorId = (typeof STORY_ACCENT_COLOR_IDS)[number];

export interface AccentSwatchMeta {
  id: AppAccentId;
  label: string;
  swatchRgb: string;
  canvasDarkRgb: string;
  canvasSoftRgba: string;
}

export const APP_ACCENT_SWATCHES: ReadonlyArray<AccentSwatchMeta> = [
  {
    id: "mint",
    label: "Verde",
    swatchRgb: "rgb(140, 255, 221)",
    canvasDarkRgb: "rgb(110, 238, 192)",
    canvasSoftRgba: "rgba(110, 238, 192, 0.22)",
  },
  {
    id: "blue",
    label: "Azul",
    swatchRgb: "rgb(77, 166, 255)",
    canvasDarkRgb: "rgb(56, 152, 255)",
    canvasSoftRgba: "rgba(56, 152, 255, 0.22)",
  },
  {
    id: "red",
    label: "Vermelho",
    swatchRgb: "rgb(255, 92, 114)",
    canvasDarkRgb: "rgb(255, 86, 108)",
    canvasSoftRgba: "rgba(255, 86, 108, 0.22)",
  },
  {
    id: "orange",
    label: "Laranja",
    swatchRgb: "rgb(255, 138, 61)",
    canvasDarkRgb: "rgb(255, 120, 48)",
    canvasSoftRgba: "rgba(255, 120, 48, 0.22)",
  },
  {
    id: "violet",
    label: "Roxo",
    swatchRgb: "rgb(179, 154, 255)",
    canvasDarkRgb: "rgb(168, 138, 255)",
    canvasSoftRgba: "rgba(168, 138, 255, 0.22)",
  },
  {
    id: "gold",
    label: "Dourado",
    swatchRgb: "rgb(250, 204, 21)",
    canvasDarkRgb: "rgb(250, 204, 21)",
    canvasSoftRgba: "rgba(250, 204, 21, 0.22)",
  },
];

export interface RingSwatchMeta {
  id: AvatarRingColorId;
  label: string;
  swatchRgb: string;
}

export const AVATAR_RING_SWATCHES: ReadonlyArray<RingSwatchMeta> = [
  { id: "mint", label: "Verde", swatchRgb: "rgb(140, 255, 221)" },
  { id: "blue", label: "Azul", swatchRgb: "rgb(77, 166, 255)" },
  { id: "red", label: "Vermelho", swatchRgb: "rgb(255, 92, 114)" },
  { id: "orange", label: "Laranja", swatchRgb: "rgb(255, 138, 61)" },
  { id: "violet", label: "Roxo", swatchRgb: "rgb(179, 154, 255)" },
  { id: "pink", label: "Rosa", swatchRgb: "rgb(244, 114, 182)" },
  { id: "gold", label: "Dourado", swatchRgb: "rgb(250, 204, 21)" },
];

export const STORY_ACCENT_SWATCHES: ReadonlyArray<{
  id: StoryAccentColorId;
  label: string;
  rgb: string;
  softRgba: string;
}> = [
  ...APP_ACCENT_SWATCHES.map((s) => ({
    id: s.id as StoryAccentColorId,
    label: s.label,
    rgb: s.canvasDarkRgb,
    softRgba: s.canvasSoftRgba,
  })),
  {
    id: "white",
    label: "Branco",
    rgb: "rgb(248, 250, 252)",
    softRgba: "rgba(248, 250, 252, 0.2)",
  },
];

export const ACCENT_STORAGE_KEY = "tandem:accent-color";
export const APPEARANCE_UPDATED_EVENT = "tandem:appearance-updated";

export function normalizeAppAccent(value: unknown): AppAccentId {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if ((APP_ACCENT_IDS as readonly string[]).includes(trimmed)) {
      return trimmed as AppAccentId;
    }
  }
  return "mint";
}

export function normalizeAvatarRingColor(
  value: unknown,
  fallback: AvatarRingColorId = "mint"
): AvatarRingColorId {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if ((AVATAR_RING_COLOR_IDS as readonly string[]).includes(trimmed)) {
      return trimmed as AvatarRingColorId;
    }
  }
  return fallback;
}

export function normalizeStoryAccent(
  value: unknown,
  fallback: StoryAccentColorId = "mint"
): StoryAccentColorId {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if ((STORY_ACCENT_COLOR_IDS as readonly string[]).includes(trimmed)) {
      return trimmed as StoryAccentColorId;
    }
  }
  return fallback;
}

export function getRingRgb(color: AvatarRingColorId): string {
  return (
    AVATAR_RING_SWATCHES.find((c) => c.id === color)?.swatchRgb ??
    "rgb(140, 255, 221)"
  );
}

export function applyAppAccentToDocument(accent: AppAccentId): void {
  if (typeof document === "undefined") return;
  const resolved = normalizeAppAccent(accent);
  document.documentElement.dataset.accent = resolved;
  try {
    window.localStorage.setItem(ACCENT_STORAGE_KEY, resolved);
  } catch {
    // Ignore storage errors in private mode
  }
}

export function readStoredAppAccent(): AppAccentId {
  if (typeof document !== "undefined" && document.documentElement.dataset.accent) {
    return normalizeAppAccent(document.documentElement.dataset.accent);
  }
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(ACCENT_STORAGE_KEY);
      if (saved) return normalizeAppAccent(saved);
    } catch {
      // Ignore storage errors
    }
  }
  return "mint";
}

export function emitAppearanceUpdated(detail: {
  accentColor: AppAccentId;
  avatarRingColor?: AvatarRingColorId;
}): void {
  applyAppAccentToDocument(detail.accentColor);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(APPEARANCE_UPDATED_EVENT, { detail })
    );
  }
}

