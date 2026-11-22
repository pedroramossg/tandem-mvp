"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { triggerHaptic } from "@/lib/haptics";
import { AppIcon } from "./AppIcon";
import { SpringSheet } from "./SpringSheet";

const MIN_ZOOM = 1;
const MAX_ZOOM = 3.2;
const ZOOM_STEP = 0.2;
const OUTPUT_SIZE = 512;
const DEFAULT_STAGE_SIZE = 260;

interface Point {
  x: number;
  y: number;
}

interface NaturalSize {
  width: number;
  height: number;
}

interface PinchBaseline {
  distance: number;
  zoom: number;
  midX: number;
  midY: number;
  offsetX: number;
  offsetY: number;
}

interface DragBaseline {
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
}

export interface AvatarCropSheetProps {
  open: boolean;
  file: File | null;
  onCancel: () => void;
  onConfirm: (croppedFile: File) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

export function AvatarCropSheet({
  open,
  file,
  onCancel,
  onConfirm,
}: AvatarCropSheetProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<NaturalSize | null>(null);
  const [stageSize, setStageSize] = useState(DEFAULT_STAGE_SIZE);
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const activePointersRef = useRef<Map<number, Point>>(new Map());
  const dragBaselineRef = useRef<DragBaseline | null>(null);
  const pinchBaselineRef = useRef<PinchBaseline | null>(null);

  const zoomRef = useRef(zoom);
  const offsetRef = useRef(offset);
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  useEffect(() => {
    offsetRef.current = offset;
  }, [offset]);

  useEffect(() => {
    if (!open || !file) {
      setImageUrl(null);
      setNaturalSize(null);
      setZoom(MIN_ZOOM);
      setOffset({ x: 0, y: 0 });
      setLoadFailed(false);
      setIsExporting(false);
      activePointersRef.current.clear();
      dragBaselineRef.current = null;
      pinchBaselineRef.current = null;
      return;
    }

    const nextUrl = URL.createObjectURL(file);
    setImageUrl(nextUrl);
    setNaturalSize(null);
    setZoom(MIN_ZOOM);
    setOffset({ x: 0, y: 0 });
    setLoadFailed(false);
    setIsExporting(false);
    activePointersRef.current.clear();
    dragBaselineRef.current = null;
    pinchBaselineRef.current = null;

    return () => {
      URL.revokeObjectURL(nextUrl);
    };
  }, [open, file]);

  useEffect(() => {
    if (!open || !stageRef.current) return;
    const el = stageRef.current;

    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        setStageSize(Math.round(rect.width));
      }
    };
    syncSize();

    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(syncSize);
      observer.observe(el);
      return () => observer.disconnect();
    }
  }, [open]);

  const fitScale = naturalSize
    ? Math.max(stageSize / naturalSize.width, stageSize / naturalSize.height)
    : 1;

  const clampOffsets = useCallback(
    (nextX: number, nextY: number, nextZoom: number): Point => {
      if (!naturalSize) {
        return { x: 0, y: 0 };
      }
      const scaledWidth = naturalSize.width * fitScale * nextZoom;
      const scaledHeight = naturalSize.height * fitScale * nextZoom;
      const maxOffsetX = Math.max(0, (scaledWidth - stageSize) / 2);
      const maxOffsetY = Math.max(0, (scaledHeight - stageSize) / 2);
      return {
        x: clamp(nextX, -maxOffsetX, maxOffsetX),
        y: clamp(nextY, -maxOffsetY, maxOffsetY),
      };
    },
    [fitScale, naturalSize, stageSize]
  );

  useEffect(() => {
    if (!naturalSize) return;
    setOffset((prev) => clampOffsets(prev.x, prev.y, zoomRef.current));
  }, [naturalSize, stageSize, clampOffsets]);

  const applyZoom = useCallback(
    (rawNextZoom: number) => {
      const nextZoom = clamp(Number(rawNextZoom.toFixed(2)), MIN_ZOOM, MAX_ZOOM);
      const prevZoom = zoomRef.current;
      const ratio = prevZoom > 0 ? nextZoom / prevZoom : 1;
      const scaledOffset = clampOffsets(
        offsetRef.current.x * ratio,
        offsetRef.current.y * ratio,
        nextZoom
      );
      zoomRef.current = nextZoom;
      offsetRef.current = scaledOffset;
      setZoom(nextZoom);
      setOffset(scaledOffset);
    },
    [clampOffsets]
  );

  const handleReset = useCallback(() => {
    triggerHaptic("light");
    zoomRef.current = MIN_ZOOM;
    offsetRef.current = { x: 0, y: 0 };
    setZoom(MIN_ZOOM);
    setOffset({ x: 0, y: 0 });
  }, []);

  const beginSingleDrag = useCallback((pointer: Point) => {
    dragBaselineRef.current = {
      x: pointer.x,
      y: pointer.y,
      offsetX: offsetRef.current.x,
      offsetY: offsetRef.current.y,
    };
    pinchBaselineRef.current = null;
  }, []);

  const beginPinch = useCallback((p1: Point, p2: Point) => {
    const distance = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    pinchBaselineRef.current = {
      distance,
      zoom: zoomRef.current,
      midX: (p1.x + p2.x) / 2,
      midY: (p1.y + p2.y) / 2,
      offsetX: offsetRef.current.x,
      offsetY: offsetRef.current.y,
    };
    dragBaselineRef.current = null;
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!naturalSize || isExporting) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setIsDragging(true);

    const pointers = Array.from(activePointersRef.current.values());
    if (pointers.length === 1) {
      beginSingleDrag(pointers[0]);
    } else if (pointers.length >= 2) {
      beginPinch(pointers[0], pointers[1]);
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(e.pointerId) || !naturalSize) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const pointers = Array.from(activePointersRef.current.values());
    if (pointers.length >= 2 && pinchBaselineRef.current) {
      const [p1, p2] = pointers;
      const distance = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const baseline = pinchBaselineRef.current;
      const distanceRatio =
        baseline.distance > 0 ? distance / baseline.distance : 1;
      const nextZoom = clamp(baseline.zoom * distanceRatio, MIN_ZOOM, MAX_ZOOM);
      const zoomScaleRatio = baseline.zoom > 0 ? nextZoom / baseline.zoom : 1;

      const rawX =
        baseline.offsetX * zoomScaleRatio + (midX - baseline.midX);
      const rawY =
        baseline.offsetY * zoomScaleRatio + (midY - baseline.midY);
      const clamped = clampOffsets(rawX, rawY, nextZoom);

      zoomRef.current = nextZoom;
      offsetRef.current = clamped;
      setZoom(nextZoom);
      setOffset(clamped);
      return;
    }

    if (pointers.length === 1 && dragBaselineRef.current) {
      const [p] = pointers;
      const baseline = dragBaselineRef.current;
      const clamped = clampOffsets(
        baseline.offsetX + (p.x - baseline.x),
        baseline.offsetY + (p.y - baseline.y),
        zoomRef.current
      );
      offsetRef.current = clamped;
      setOffset(clamped);
    }
  };

  const handlePointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Safe no-op when pointer capture already ended
    }

    const pointers = Array.from(activePointersRef.current.values());
    if (pointers.length === 1) {
      beginSingleDrag(pointers[0]);
    } else if (pointers.length >= 2) {
      beginPinch(pointers[0], pointers[1]);
    } else {
      dragBaselineRef.current = null;
      pinchBaselineRef.current = null;
      setIsDragging(false);
    }
  };

  const handleConfirm = async () => {
    const img = imgRef.current;
    if (!img || !naturalSize || isExporting) return;

    setIsExporting(true);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = OUTPUT_SIZE;
      canvas.height = OUTPUT_SIZE;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        setIsExporting(false);
        return;
      }

      const dispW = naturalSize.width * fitScale * zoom;
      const dispH = naturalSize.height * fitScale * zoom;
      const imgLeft = stageSize / 2 + offset.x - dispW / 2;
      const imgTop = stageSize / 2 + offset.y - dispH / 2;
      const scaleToCanvas = OUTPUT_SIZE / stageSize;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(
        img,
        imgLeft * scaleToCanvas,
        imgTop * scaleToCanvas,
        dispW * scaleToCanvas,
        dispH * scaleToCanvas
      );

      let blob = await canvasToBlob(canvas, "image/webp", 0.92);
      if (!blob) {
        blob = await canvasToBlob(canvas, "image/jpeg", 0.92);
      }
      if (!blob) {
        setIsExporting(false);
        return;
      }

      const croppedFile = new File([blob], "avatar.webp", {
        type: blob.type || "image/webp",
      });
      triggerHaptic("confirm");
      onConfirm(croppedFile);
    } finally {
      setIsExporting(false);
    }
  };

  const isReady = Boolean(imageUrl && naturalSize && !loadFailed);

  return (
    <SpringSheet
      open={open}
      onClose={onCancel}
      title="Ajustar foto de perfil"
      subtitle="Arraste e dê zoom para enquadrar seu rosto"
      initialDetent="large"
      detents={["large"]}
    >
      <div className="flex flex-col items-center gap-5 pb-4">
        <div
          ref={stageRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          role="application"
          aria-label="Área de recorte da foto de perfil"
          className={`relative aspect-square w-[260px] min-[390px]:w-[280px] touch-none select-none overflow-hidden rounded-3xl border border-[var(--border-hairline-strong)] bg-[var(--surface-3)] ${
            isDragging ? "cursor-grabbing" : "cursor-grab"
          }`}
        >
          {imageUrl && !loadFailed ? (
            <img
              ref={imgRef}
              src={imageUrl}
              alt="Pré-visualização do recorte da foto"
              draggable={false}
              onLoad={(e) => {
                const target = e.currentTarget;
                if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                  setNaturalSize({
                    width: target.naturalWidth,
                    height: target.naturalHeight,
                  });
                } else {
                  setLoadFailed(true);
                }
              }}
              onError={() => setLoadFailed(true)}
              style={{
                width: naturalSize ? naturalSize.width : "100%",
                height: naturalSize ? naturalSize.height : "100%",
                transform: `translate3d(-50%, -50%, 0) translate3d(${offset.x}px, ${offset.y}px, 0) scale(${fitScale * zoom})`,
                transformOrigin: "center center",
              }}
              className="pointer-events-none absolute top-1/2 left-1/2 max-w-none select-none will-change-transform"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center text-[var(--text-secondary)]">
              <AppIcon name="camera" size={28} />
              <p className="text-sm font-medium">
                {loadFailed
                  ? "Não foi possível carregar essa imagem."
                  : "Carregando foto..."}
              </p>
            </div>
          )}

          {/* Circular aperture mask */}
          <div
            aria-hidden="true"
            style={{
              boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.56)",
            }}
            className="pointer-events-none absolute inset-0 rounded-full border-2 border-[var(--border-glass-highlight)]"
          />

          {/* Subtle alignment guides while dragging */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 rounded-full transition-opacity duration-150 ${
              isDragging ? "opacity-100" : "opacity-0"
            }`}
          >
            <span
              className="absolute top-0 bottom-0 left-1/3 w-px"
              style={{ backgroundColor: "rgba(255, 255, 255, 0.22)" }}
            />
            <span
              className="absolute top-0 bottom-0 left-2/3 w-px"
              style={{ backgroundColor: "rgba(255, 255, 255, 0.22)" }}
            />
            <span
              className="absolute right-0 left-0 top-1/3 h-px"
              style={{ backgroundColor: "rgba(255, 255, 255, 0.22)" }}
            />
            <span
              className="absolute right-0 left-0 top-2/3 h-px"
              style={{ backgroundColor: "rgba(255, 255, 255, 0.22)" }}
            />
          </div>
        </div>

        {/* Zoom and center controls */}
        <div className="w-full max-w-[340px] rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] p-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                applyZoom(zoom - ZOOM_STEP);
              }}
              disabled={!isReady || zoom <= MIN_ZOOM}
              aria-label="Diminuir zoom"
              className="pressable-touch inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-pill)] text-[var(--text-primary)] disabled:opacity-40"
            >
              <AppIcon name="minus" size={18} />
            </button>

            <input
              type="range"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={0.01}
              value={zoom}
              disabled={!isReady}
              aria-label="Zoom da foto"
              onChange={(e) => applyZoom(Number(e.target.value))}
              className="min-h-[44px] w-full cursor-pointer accent-[var(--accent-mint)] disabled:opacity-40"
            />

            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                applyZoom(zoom + ZOOM_STEP);
              }}
              disabled={!isReady || zoom >= MAX_ZOOM}
              aria-label="Aumentar zoom"
              className="pressable-touch inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-pill)] text-[var(--text-primary)] disabled:opacity-40"
            >
              <AppIcon name="plus" size={18} />
            </button>
          </div>

          <div className="mt-1 flex items-center justify-between px-1">
            <span className="font-lcd text-xs font-semibold text-[var(--text-secondary)]">
              {zoom.toFixed(1)}x
            </span>
            <button
              type="button"
              onClick={handleReset}
              disabled={!isReady || (zoom === MIN_ZOOM && offset.x === 0 && offset.y === 0)}
              className="pressable-touch inline-flex min-h-[44px] items-center justify-center rounded-xl px-3 text-xs font-semibold text-[var(--accent-mint-text)] disabled:opacity-40"
            >
              Centralizar
            </button>
          </div>
        </div>

        {/* Action buttons */}
        <div className="flex w-full max-w-[340px] flex-col gap-2.5">
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!isReady || isExporting}
            className="pressable-touch inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-[var(--accent-solid-bg)] px-5 text-sm font-semibold text-[var(--accent-solid-fg)] disabled:opacity-40"
          >
            <AppIcon name="check" size={18} />
            <span>{isExporting ? "Salvando foto..." : "Usar foto"}</span>
          </button>

          <button
            type="button"
            onClick={onCancel}
            disabled={isExporting}
            className="pressable-touch inline-flex min-h-[44px] w-full items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-5 text-sm font-medium text-[var(--text-secondary)] disabled:opacity-40"
          >
            Cancelar
          </button>
        </div>
      </div>
    </SpringSheet>
  );
}
