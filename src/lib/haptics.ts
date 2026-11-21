export type HapticKind = "light" | "confirm" | "error";

const HAPTIC_PATTERNS: Record<HapticKind, number | number[]> = {
  light: 10,
  confirm: [12, 28, 18],
  error: [24, 36, 24, 36, 36],
};

/**
 * Triggers tactile vibration feedback when supported by the browser,
 * degrading as a safe no-op on iOS Safari / desktop / SSR.
 */
export function triggerHaptic(kind: HapticKind = "light"): boolean {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") {
    return false;
  }

  try {
    return navigator.vibrate(HAPTIC_PATTERNS[kind]);
  } catch {
    return false;
  }
}
