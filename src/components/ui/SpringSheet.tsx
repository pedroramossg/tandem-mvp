"use client";

import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
} from "motion/react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { triggerHaptic } from "@/lib/haptics";
import {
  computeDetentTops,
  resolveNextDetentFromGesture,
  rubberbandOffset,
  type SheetDetent,
} from "./sheet-physics";

interface PointerSample {
  y: number;
  t: number;
}

export interface SpringSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  initialDetent?: SheetDetent;
  detents?: SheetDetent[];
  headerAction?: ReactNode;
  zIndexClass?: string;
  children: ReactNode;
}

export function SpringSheet({
  open,
  onClose,
  title,
  subtitle,
  initialDetent = "medium",
  detents = ["medium", "large"],
  headerAction,
  zIndexClass = "z-50",
  children,
}: SpringSheetProps) {
  const titleId = useId();
  const prefersReducedMotion = useReducedMotion();
  const allowMedium = detents.includes("medium");
  const resolvedInitialDetent: SheetDetent =
    initialDetent === "medium" && !allowMedium ? "large" : initialDetent;

  const [viewportHeight, setViewportHeight] = useState(844);
  const [headerHeight, setHeaderHeight] = useState(
    title || subtitle || headerAction ? 96 : 44
  );
  const [activeDetent, setActiveDetent] = useState<SheetDetent>(
    resolvedInitialDetent
  );

  const y = useMotionValue(844);
  const activeAnimRef = useRef<{ stop: () => void } | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const grabOffsetRef = useRef(0);
  const movedSignificantlyRef = useRef(false);
  const dragStartYRef = useRef(0);
  const samplesRef = useRef<PointerSample[]>([]);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const grabberRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const prevOverflowRef = useRef("");
  const wasOpenRef = useRef(false);

  const onCloseRef = useRef(onClose);
  const prefersReducedMotionRef = useRef(prefersReducedMotion);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    prefersReducedMotionRef.current = prefersReducedMotion;
  }, [prefersReducedMotion]);

  const { largeTop, mediumTop, dismissTop } = computeDetentTops(viewportHeight);

  const targetForDetent = useCallback(
    (detent: SheetDetent) => (detent === "large" ? largeTop : mediumTop),
    [largeTop, mediumTop]
  );

  useEffect(() => {
    const syncViewport = () => {
      if (typeof window !== "undefined") {
        setViewportHeight(window.innerHeight);
      }
    };
    syncViewport();
    window.addEventListener("resize", syncViewport);
    return () => window.removeEventListener("resize", syncViewport);
  }, []);

  useEffect(() => {
    if (!open || !headerRef.current) {
      return;
    }
    const headerEl = headerRef.current;
    const syncHeaderHeight = () => {
      if (headerEl.offsetHeight > 0) {
        setHeaderHeight(headerEl.offsetHeight);
      }
    };
    syncHeaderHeight();

    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(syncHeaderHeight);
      observer.observe(headerEl);
      return () => observer.disconnect();
    }
  }, [open, title, subtitle, headerAction]);

  const snapToY = useCallback(
    (targetY: number, velocity = 0, onComplete?: () => void) => {
      activeAnimRef.current?.stop();

      if (prefersReducedMotionRef.current) {
        y.set(targetY);
        onComplete?.();
        return;
      }

      const hasMomentum = Math.abs(velocity) > 160;
      const controls = animate(y, targetY, {
        type: "spring",
        bounce: hasMomentum ? 0.14 : 0,
        duration: 0.36,
        velocity,
        onComplete,
      });
      activeAnimRef.current = controls;
    },
    [y]
  );

  // Transition effect: only runs entrance animation + detent reset when open changes false -> true
  useEffect(() => {
    if (!open) {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        document.body.style.overflow = prevOverflowRef.current;
        activeAnimRef.current?.stop();
        const restoreTarget = previousFocusRef.current;
        previousFocusRef.current = null;
        if (
          restoreTarget &&
          typeof restoreTarget.focus === "function" &&
          restoreTarget.isConnected
        ) {
          requestAnimationFrame(() => {
            restoreTarget.focus({ preventScroll: true });
          });
        }
      }
      return;
    }

    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      prevOverflowRef.current = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      requestAnimationFrame(() => {
        grabberRef.current?.focus({ preventScroll: true });
      });

      const startDetent: SheetDetent =
        initialDetent === "medium" && !allowMedium ? "large" : initialDetent;
      setActiveDetent(startDetent);

      const currentViewport =
        typeof window !== "undefined" ? window.innerHeight : 844;
      const tops = computeDetentTops(currentViewport);
      const restingY =
        startDetent === "large" ? tops.largeTop : tops.mediumTop;

      if (prefersReducedMotionRef.current) {
        y.set(restingY);
      } else {
        y.set(tops.dismissTop);
        snapToY(restingY, 0);
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, allowMedium, initialDetent, snapToY, y]);

  // Safety cleanup on unmount
  useEffect(() => {
    return () => {
      if (wasOpenRef.current) {
        document.body.style.overflow = prevOverflowRef.current;
      }
      activeAnimRef.current?.stop();
    };
  }, []);

  const computeVelocityPxPerSec = (): number => {
    const samples = samplesRef.current;
    if (samples.length < 2) {
      return 0;
    }
    const latest = samples[samples.length - 1];
    const cutoff = latest.t - 110;
    let baseline = samples[0];
    for (let i = samples.length - 2; i >= 0; i -= 1) {
      baseline = samples[i];
      if (samples[i].t <= cutoff) {
        break;
      }
    }
    const dtSeconds = (latest.t - baseline.t) / 1000;
    if (dtSeconds <= 0.004) {
      return 0;
    }
    return (latest.y - baseline.y) / dtSeconds;
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== null) {
      return;
    }
    activeAnimRef.current?.stop();
    pointerIdRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);

    const currentY = y.get();
    grabOffsetRef.current = event.clientY - currentY;
    dragStartYRef.current = event.clientY;
    movedSignificantlyRef.current = false;
    samplesRef.current = [{ y: currentY, t: performance.now() }];
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== event.pointerId) {
      return;
    }
    const rawY = event.clientY - grabOffsetRef.current;
    if (Math.abs(event.clientY - dragStartYRef.current) > 8) {
      movedSignificantlyRef.current = true;
    }

    const nextY =
      rawY < largeTop
        ? largeTop + rubberbandOffset(rawY - largeTop, viewportHeight)
        : rawY;

    y.set(nextY);
    const now = performance.now();
    samplesRef.current.push({ y: nextY, t: now });
    if (samplesRef.current.length > 10) {
      samplesRef.current.shift();
    }
  };

  const handlePointerFinish = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pointerIdRef.current !== event.pointerId) {
      return;
    }
    pointerIdRef.current = null;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (!movedSignificantlyRef.current) {
      if (allowMedium && detents.includes("large")) {
        const nextDetent: SheetDetent =
          activeDetent === "medium" ? "large" : "medium";
        setActiveDetent(nextDetent);
        triggerHaptic("light");
        snapToY(targetForDetent(nextDetent), 0);
      }
      return;
    }

    const currentY = y.get();
    const velocityY = computeVelocityPxPerSec();
    const decision = resolveNextDetentFromGesture({
      currentY,
      velocityY,
      mediumTop,
      largeTop,
      dismissTop,
      allowMedium,
    });

    if (decision.action === "dismiss") {
      triggerHaptic("light");
      if (prefersReducedMotionRef.current) {
        onCloseRef.current();
      } else {
        snapToY(dismissTop, velocityY, () => {
          onCloseRef.current();
        });
      }
      return;
    }

    setActiveDetent(decision.detent);
    triggerHaptic("light");
    snapToY(decision.targetY, velocityY);
  };

  const currentDetentTop = activeDetent === "medium" ? mediumTop : largeTop;
  const maxScrollableHeight = Math.max(
    140,
    viewportHeight - currentDetentTop - headerHeight
  );

  return (
    <AnimatePresence>
      {open && (
        <div
          className={`fixed inset-0 ${zIndexClass}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
        >
          <motion.button
            type="button"
            aria-label="Fechar painel"
            tabIndex={-1}
            onClick={() => {
              triggerHaptic("light");
              onCloseRef.current();
            }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { duration: 0.24, ease: [0.32, 0.72, 0, 1] }
            }
            className="fixed inset-0 h-full w-full cursor-default bg-[var(--surface-scrim)] backdrop-blur-[3px]"
          />

          <motion.div
            ref={sheetRef}
            style={{
              y,
              height: viewportHeight - largeTop + 80,
              transformOrigin: "50% 100%",
            }}
            initial={prefersReducedMotion ? { opacity: 0 } : { scale: 0.985 }}
            animate={
              prefersReducedMotion
                ? { opacity: 1 }
                : {
                    scale: 1,
                    transition: { type: "spring", duration: 0.34, bounce: 0.08 },
                  }
            }
            exit={
              prefersReducedMotion
                ? { opacity: 0, transition: { duration: 0.16 } }
                : {
                    y: dismissTop,
                    scale: 0.985,
                    transition: { duration: 0.24, ease: [0.32, 0.72, 0, 1] },
                  }
            }
            className="fixed inset-x-0 top-0 mx-auto flex w-full max-w-xl flex-col overflow-hidden rounded-t-[32px] border-t border-x border-[var(--border-hairline)] bg-[var(--surface-1)] shadow-[var(--shadow-sheet),inset_0_1px_0_var(--border-glass-highlight)]"
          >
            {/* Drag-to-dismiss touch handle scoped strictly to grabber/header */}
            <div
              ref={headerRef}
              onPointerDown={(e) => {
                if (
                  e.target instanceof HTMLElement &&
                  e.target.closest("button, a, input, textarea, select")
                ) {
                  return;
                }
                handlePointerDown(e);
              }}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerFinish}
              onPointerCancel={handlePointerFinish}
              className="glass-surface shrink-0 touch-none select-none"
            >
              <div
                ref={grabberRef}
                role="button"
                tabIndex={0}
                aria-label="Arrastar ou tocar para ajustar altura do painel"
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && allowMedium) {
                    e.preventDefault();
                    const nextDetent: SheetDetent =
                      activeDetent === "medium" ? "large" : "medium";
                    setActiveDetent(nextDetent);
                    snapToY(targetForDetent(nextDetent), 0);
                  }
                }}
                className="flex min-h-[44px] w-full cursor-grab flex-col items-center justify-center px-4 pt-2 pb-1 active:cursor-grabbing"
              >
                <span className="h-1 w-9 rounded-full bg-[var(--border-hairline-strong)]/90" />
              </div>

              {(title || subtitle || headerAction) && (
                <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 pb-3">
                  <div className="min-w-0 flex-1">
                    {title && (
                      <h2
                        id={titleId}
                        className="truncate text-[18px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
                      >
                        {title}
                      </h2>
                    )}
                    {subtitle && (
                      <p className="mt-0.5 truncate text-[13px] text-[var(--text-secondary)]">
                        {subtitle}
                      </p>
                    )}
                  </div>
                  {headerAction && (
                    <div className="shrink-0">{headerAction}</div>
                  )}
                </div>
              )}
            </div>

            {/* Scrollable body constrained to visible detent viewport so bottom items remain reachable */}
            <div
              className="touch-pan-y overflow-y-auto overscroll-y-contain px-5 pt-4"
              style={{
                maxHeight: maxScrollableHeight,
                paddingBottom: "max(28px, env(safe-area-inset-bottom))",
              }}
            >
              {children}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
