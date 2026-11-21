export type SheetDetent = "medium" | "large";

/**
 * Apple Designing Fluid Interfaces exponential momentum projection.
 * Projects the resting displacement (px) from release velocity (px/s).
 */
export function projectMomentum(
  velocityPxPerSec: number,
  decelerationRate = 0.998
): number {
  if (!Number.isFinite(velocityPxPerSec)) {
    return 0;
  }
  if (decelerationRate <= 0 || decelerationRate >= 1) {
    return 0;
  }
  return (
    ((velocityPxPerSec / 1000) * decelerationRate) / (1 - decelerationRate)
  );
}

/**
 * Apple Designing Fluid Interfaces rubber-band damping past a boundary.
 * Progressively resists overshoot while preserving continuous physical feel.
 */
export function rubberbandOffset(
  overshoot: number,
  dimension: number,
  constant = 0.55
): number {
  if (
    !Number.isFinite(overshoot) ||
    !Number.isFinite(dimension) ||
    dimension <= 0
  ) {
    return 0;
  }
  return (
    (overshoot * dimension * constant) /
    (dimension + constant * Math.abs(overshoot))
  );
}

export function computeDetentTops(viewportHeight: number): {
  largeTop: number;
  mediumTop: number;
  dismissTop: number;
} {
  const safeHeight = Math.max(360, viewportHeight);
  const largeTop = Math.round(Math.max(24, safeHeight * 0.08));
  const mediumTop = Math.round(
    Math.max(largeTop + 120, Math.min(safeHeight - 240, safeHeight * 0.4))
  );
  return {
    largeTop,
    mediumTop,
    dismissTop: safeHeight,
  };
}

export type SheetReleaseDecision =
  | { action: "dismiss" }
  | { action: "snap"; detent: SheetDetent; targetY: number };

/**
 * Resolves the target sheet detent or dismissal from current Y position and release velocity,
 * using Apple momentum projection rather than naive release-point thresholding.
 */
export function resolveNextDetentFromGesture(params: {
  currentY: number;
  velocityY: number;
  mediumTop: number;
  largeTop: number;
  dismissTop: number;
  allowMedium?: boolean;
}): SheetReleaseDecision {
  const {
    currentY,
    velocityY,
    mediumTop,
    largeTop,
    dismissTop,
    allowMedium = true,
  } = params;

  const projectedY = currentY + projectMomentum(velocityY);
  const dismissThreshold = allowMedium
    ? (mediumTop + dismissTop) / 2
    : (largeTop + dismissTop) / 2;

  if (
    projectedY >= dismissThreshold ||
    (velocityY > 900 && currentY > (allowMedium ? mediumTop - 20 : largeTop + 40))
  ) {
    return { action: "dismiss" };
  }

  if (!allowMedium) {
    return { action: "snap", detent: "large", targetY: largeTop };
  }

  const distToLarge = Math.abs(projectedY - largeTop);
  const distToMedium = Math.abs(projectedY - mediumTop);

  if (distToLarge < distToMedium) {
    return { action: "snap", detent: "large", targetY: largeTop };
  }

  return { action: "snap", detent: "medium", targetY: mediumTop };
}
