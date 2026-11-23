"use client";

import { motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { AppIcon } from "@/components/ui/AppIcon";
import { SpringSheet } from "@/components/ui/SpringSheet";
import { showApolloError, showApolloSuccess } from "@/lib/feedback-hud";
import { triggerHaptic } from "@/lib/haptics";
import {
  drawShareCardToCanvas,
  getTemplatesForKind,
  preloadApolloShareAssets,
  type ShareCardPayload,
  type ShareCardTemplateId,
} from "@/lib/share/story-card-renderer";
import {
  APPEARANCE_UPDATED_EVENT,
  STORY_ACCENT_SWATCHES,
  type StoryAccentColorId,
  normalizeStoryAccent,
  readStoredAppAccent,
} from "@/lib/theme/appearance";

const PREVIEW_WIDTH = 360;
const PREVIEW_HEIGHT = 450;

type PreviewBackdropMode = "dark" | "grid";

interface CanvasPreviewProps {
  payload: ShareCardPayload;
  templateId: ShareCardTemplateId;
  accentColor: StoryAccentColorId;
}

function getDefaultTemplateForPayload(
  payload: ShareCardPayload | null
): ShareCardTemplateId {
  if (!payload) return "workout-apollo";
  return getTemplatesForKind(payload.kind)[0]?.id ?? "workout-apollo";
}

function ShareCardCanvasPreview({
  payload,
  templateId,
  accentColor,
}: CanvasPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const targetCanvas = canvasRef.current;
    if (!targetCanvas) return;

    const offscreen = document.createElement("canvas");
    void drawShareCardToCanvas(
      offscreen,
      payload,
      templateId,
      PREVIEW_WIDTH,
      PREVIEW_HEIGHT,
      accentColor
    ).then(() => {
      if (cancelled || !canvasRef.current) return;
      const dest = canvasRef.current;
      dest.width = PREVIEW_WIDTH;
      dest.height = PREVIEW_HEIGHT;
      const ctx = dest.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
      ctx.drawImage(offscreen, 0, 0);
    });

    return () => {
      cancelled = true;
    };
  }, [payload, templateId, accentColor]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="block h-full w-full rounded-[16px] object-contain"
    />
  );
}

export interface ShareCardGallerySheetProps {
  open: boolean;
  onClose: () => void;
  payload: ShareCardPayload | null;
}

/**
 * 2-column gallery of 100%-transparent Strava/Fitfolio-style `.png` Story
 * stickers with dark/checkerboard preview toggle and native Web Share / download.
 */
export function ShareCardGallerySheet({
  open,
  onClose,
  payload,
}: ShareCardGallerySheetProps) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const templates = payload ? getTemplatesForKind(payload.kind) : [];
  const payloadKind = payload?.kind;
  const payloadAccentColor = payload?.accentColor;
  const [selectedTemplate, setSelectedTemplate] =
    useState<ShareCardTemplateId>(() => getDefaultTemplateForPayload(payload));
  const [selectedColor, setSelectedColor] = useState<StoryAccentColorId>(() =>
    normalizeStoryAccent(payloadAccentColor ?? readStoredAppAccent())
  );
  const [backdropMode, setBackdropMode] = useState<PreviewBackdropMode>("dark");
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    preloadApolloShareAssets();
  }, []);

  useEffect(() => {
    if (!open || !payloadKind) return;
    const nextTemplates = getTemplatesForKind(payloadKind);
    setSelectedTemplate(nextTemplates[0]?.id ?? "workout-apollo");
  }, [open, payloadKind]);

  useEffect(() => {
    if (!open) return;
    setSelectedColor(
      normalizeStoryAccent(payloadAccentColor ?? readStoredAppAccent())
    );
  }, [open, payloadAccentColor]);

  useEffect(() => {
    const handleAppearanceUpdated = () => {
      if (!payloadAccentColor) {
        setSelectedColor(normalizeStoryAccent(readStoredAppAccent()));
      }
    };
    window.addEventListener(APPEARANCE_UPDATED_EVENT, handleAppearanceUpdated);
    return () => {
      window.removeEventListener(
        APPEARANCE_UPDATED_EVENT,
        handleAppearanceUpdated
      );
    };
  }, [payloadAccentColor]);

  const handleExportPng = async () => {
    if (!payload || exporting) return;
    setExporting(true);
    triggerHaptic("confirm");

    try {
      const exportCanvas = document.createElement("canvas");
      await drawShareCardToCanvas(
        exportCanvas,
        payload,
        selectedTemplate,
        1080,
        1350,
        selectedColor
      );

      const blob = await new Promise<Blob | null>((resolve) =>
        exportCanvas.toBlob(resolve, "image/png")
      );
      if (!blob) {
        throw new Error("Não foi possível gerar a imagem PNG.");
      }

      const fileName = `tandem-${payload.kind}-${selectedTemplate}.png`;
      const pngFile = new File([blob], fileName, { type: "image/png" });

      if (
        typeof navigator !== "undefined" &&
        typeof navigator.canShare === "function" &&
        typeof navigator.share === "function" &&
        navigator.canShare({ files: [pngFile] })
      ) {
        try {
          await navigator.share({
            files: [pngFile],
            title: payload.title,
            text: `${payload.title} · Tandem`,
          });
          showApolloSuccess("Sticker PNG pronto para o Story!", "laugh_wave");
          return;
        } catch (err) {
          if ((err as Error).name === "AbortError") {
            return;
          }
          // Fall through to direct download
        }
      }

      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      showApolloSuccess("Sticker .PNG transparente baixado!", "laugh_wave");
    } catch {
      triggerHaptic("error");
      showApolloError("Erro ao exportar imagem PNG.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <SpringSheet
      open={open && Boolean(payload)}
      onClose={onClose}
      initialDetent="large"
      detents={["medium", "large"]}
      zIndexClass="z-[95]"
      title="Stickers para Story (.PNG)"
      subtitle="Fundo 100% transparente para colar sobre foto ou vídeo"
    >
      {payload && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-mint-text)]">
              <AppIcon name="checkCircle" size={13} />
              <span>Fundo 100% transparente no PNG</span>
            </span>

            <div
              role="group"
              aria-label="Fundo de pré-visualização"
              className="inline-flex rounded-full border border-[var(--border-hairline)] bg-[var(--surface-2)] p-0.5"
            >
              <button
                type="button"
                aria-pressed={backdropMode === "dark"}
                onClick={() => {
                  triggerHaptic("light");
                  setBackdropMode("dark");
                }}
                className={`min-h-[44px] cursor-pointer rounded-full px-3 text-[11px] font-semibold transition-colors ${
                  backdropMode === "dark"
                    ? "bg-[var(--accent-solid-bg)] text-[var(--accent-solid-fg)]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                Fundo Escuro
              </button>
              <button
                type="button"
                aria-pressed={backdropMode === "grid"}
                onClick={() => {
                  triggerHaptic("light");
                  setBackdropMode("grid");
                }}
                className={`min-h-[44px] cursor-pointer rounded-full px-3 text-[11px] font-semibold transition-colors ${
                  backdropMode === "grid"
                    ? "bg-[var(--accent-solid-bg)] text-[var(--accent-solid-fg)]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                Grade Transparente
              </button>
            </div>
          </div>

          <div
            role="radiogroup"
            aria-label="Cor do sticker"
            className="flex items-center justify-between gap-1 overflow-x-auto rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-2)] px-2 py-1"
          >
            {STORY_ACCENT_SWATCHES.map((swatch) => {
              const active = selectedColor === swatch.id;
              const darkCheck =
                swatch.id === "white" ||
                swatch.id === "gold" ||
                swatch.id === "mint";
              return (
                <button
                  key={swatch.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={`Cor ${swatch.label}`}
                  onClick={() => {
                    triggerHaptic("light");
                    setSelectedColor(swatch.id);
                  }}
                  className="pressable-touch relative flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform"
                >
                  <span
                    className={`flex h-[26px] w-[26px] items-center justify-center rounded-full transition-transform ${
                      active
                        ? "scale-110 ring-2 ring-white/90 ring-offset-2 ring-offset-[var(--surface-2)]"
                        : "border border-white/20 opacity-85 hover:opacity-100"
                    }`}
                    style={{ backgroundColor: swatch.rgb }}
                  >
                    {active && (
                      <AppIcon
                        name="check"
                        size={13}
                        strokeWidth={2.6}
                        className={
                          darkCheck ? "text-[rgb(12,14,18)]" : "text-white"
                        }
                      />
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-3">
            {templates.map((tpl) => {
              const selected = selectedTemplate === tpl.id;
              return (
                <motion.button
                  key={tpl.id}
                  type="button"
                  aria-pressed={selected}
                  whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                  onClick={() => {
                    triggerHaptic("light");
                    setSelectedTemplate(tpl.id);
                  }}
                  className={`pressable-touch group relative flex cursor-pointer flex-col overflow-hidden rounded-[22px] border p-1.5 text-left transition-colors ${
                    selected
                      ? "border-[var(--accent-mint-border)] bg-[var(--accent-mint-soft)] ring-1 ring-[var(--accent-mint-border)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-2)]"
                  }`}
                >
                  <div
                    className="relative aspect-[4/5] w-full overflow-hidden rounded-[16px]"
                    style={
                      backdropMode === "dark"
                        ? {
                            backgroundColor: "rgb(17, 19, 24)",
                          }
                        : {
                            backgroundColor: "rgb(36, 39, 46)",
                            backgroundImage:
                              "linear-gradient(45deg, rgba(255, 255, 255, 0.08) 25%, transparent 25%), linear-gradient(-45deg, rgba(255, 255, 255, 0.08) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(255, 255, 255, 0.08) 75%), linear-gradient(-45deg, transparent 75%, rgba(255, 255, 255, 0.08) 75%)",
                            backgroundSize: "18px 18px",
                            backgroundPosition: "0 0, 0 9px, 9px -9px, -9px 0",
                          }
                    }
                  >
                    <ShareCardCanvasPreview
                      payload={payload}
                      templateId={tpl.id}
                      accentColor={selectedColor}
                    />

                    {selected && (
                      <span className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--accent-solid-bg)] text-[var(--accent-solid-fg)] shadow-sm">
                        <AppIcon name="check" size={13} />
                      </span>
                    )}
                  </div>

                  <span className="mt-1.5 truncate px-1.5 pb-1 text-[11px] font-semibold text-[var(--text-primary)]">
                    {tpl.label}
                  </span>
                </motion.button>
              );
            })}
          </div>

          <div className="sticky bottom-0 z-10 -mx-1 bg-[var(--surface-1)]/90 px-1 pb-1 pt-2 backdrop-blur-md">
            <motion.button
              type="button"
              disabled={exporting}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
              onClick={() => void handleExportPng()}
              className="opal-bottom-lit-pill pressable-touch flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold disabled:opacity-50"
            >
              <AppIcon name="share" size={17} />
              <span>
                {exporting
                  ? "Gerando PNG transparente..."
                  : "Compartilhar / Baixar PNG"}
              </span>
            </motion.button>
          </div>
        </div>
      )}
    </SpringSheet>
  );
}
