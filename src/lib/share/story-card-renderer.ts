import {
  STORY_ACCENT_SWATCHES,
  type StoryAccentColorId,
  normalizeStoryAccent,
  readStoredAppAccent,
} from "@/lib/theme/appearance";

export type ShareCardKind = "workout" | "diet" | "streak";

export type ShareCardTemplateId =
  | "workout-apollo"
  | "workout-ring"
  | "fitfolio-strip"
  | "hero-metric"
  | "workout-list"
  | "editorial-date"
  | "stamp-pill"
  | "workout-vertical"
  | "strava-flame"
  | "apollo-coach"
  | "active-dots";

export interface ShareCardExerciseLine {
  name: string;
  setsCount: number;
  bestWeightKg: number;
  totalReps: number;
}

export type ShareCardApolloState = "fire" | "flex" | "laugh_wave";

export interface ShareCardPayload {
  kind: ShareCardKind;
  title: string;
  subtitle: string;
  dateLabel: string;
  weekdayLabel: string;
  heroValue: string;
  heroUnit: string;
  metrics: Array<{ label: string; value: string }>;
  items?: string[];
  exercises?: ShareCardExerciseLine[];
  streakDays?: number;
  coupleStreak?: number;
  coupleDays?: number;
  weekActiveFlags?: boolean[];
  apolloState?: ShareCardApolloState;
  partnerName?: string;
  userName?: string;
  accentColor?: StoryAccentColorId;
}

export interface ShareCardTemplateMeta {
  id: ShareCardTemplateId;
  label: string;
  transparent: true;
}

const WORKOUT_TEMPLATES: ReadonlyArray<ShareCardTemplateMeta> = [
  { id: "workout-apollo", label: "Apollo Treino", transparent: true },
  { id: "workout-ring", label: "Anel & Métricas", transparent: true },
  { id: "fitfolio-strip", label: "Barra Minimalista", transparent: true },
  { id: "hero-metric", label: "Destaque Editorial", transparent: true },
  { id: "workout-list", label: "Treino Completo", transparent: true },
  { id: "editorial-date", label: "Assinatura", transparent: true },
  { id: "stamp-pill", label: "Sticker Balão", transparent: true },
  { id: "workout-vertical", label: "Vertical Limpo", transparent: true },
];

const STREAK_TEMPLATES: ReadonlyArray<ShareCardTemplateMeta> = [
  { id: "strava-flame", label: "Foguinho & Casal", transparent: true },
  { id: "apollo-coach", label: "Apollo Foguinho", transparent: true },
  { id: "active-dots", label: "Dias Ativos", transparent: true },
  { id: "stamp-pill", label: "Sticker Balão", transparent: true },
  { id: "hero-metric", label: "Destaque Editorial", transparent: true },
  { id: "editorial-date", label: "Assinatura", transparent: true },
  { id: "fitfolio-strip", label: "Barra Minimalista", transparent: true },
  { id: "workout-vertical", label: "Vertical Limpo", transparent: true },
];

const DIET_TEMPLATES: ReadonlyArray<ShareCardTemplateMeta> = [
  { id: "apollo-coach", label: "Apollo Dieta", transparent: true },
  { id: "fitfolio-strip", label: "Barra Minimalista", transparent: true },
  { id: "workout-list", label: "Refeição & Itens", transparent: true },
  { id: "hero-metric", label: "Destaque Editorial", transparent: true },
  { id: "editorial-date", label: "Assinatura", transparent: true },
  { id: "stamp-pill", label: "Sticker Balão", transparent: true },
  { id: "workout-vertical", label: "Vertical Limpo", transparent: true },
  { id: "active-dots", label: "Dias Ativos", transparent: true },
];

export const SHARE_CARD_TEMPLATES: ReadonlyArray<ShareCardTemplateMeta> = [
  ...WORKOUT_TEMPLATES,
  { id: "strava-flame", label: "Foguinho & Casal", transparent: true },
  { id: "apollo-coach", label: "Apollo Sticker", transparent: true },
  { id: "active-dots", label: "Dias Ativos", transparent: true },
];

/**
 * Returns the 8 dedicated transparent Story sticker templates for a given card kind.
 */
export function getTemplatesForKind(
  kind: ShareCardKind
): ReadonlyArray<ShareCardTemplateMeta> {
  if (kind === "streak") return STREAK_TEMPLATES;
  if (kind === "diet") return DIET_TEMPLATES;
  return WORKOUT_TEMPLATES;
}

const WEEK_LABELS = ["S", "T", "Q", "Q", "S", "S", "D"] as const;
const BRAND_LOGO_SRC = "/brand/tandem-wordmark.png";
const BRAND_LOGO_HEIGHT_RATIO = 172 / 710;

const FONT_DISPLAY =
  '-apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", "Inter", sans-serif';
const FONT_MONO = '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace';

interface StickerPalette {
  accent: string;
  accentLight: string;
  accentSoft: string;
  ink: string;
  muted: string;
  subtle: string;
  hairline: string;
  pillText: string;
  checkOnAccent: string;
}

const ACCENT_LIGHT_MAP: Record<StoryAccentColorId, string> = {
  mint: "rgb(140, 255, 221)",
  blue: "rgb(112, 186, 255)",
  red: "rgb(255, 134, 150)",
  orange: "rgb(255, 162, 102)",
  violet: "rgb(198, 176, 255)",
  gold: "rgb(253, 224, 92)",
  white: "rgb(255, 255, 255)",
};

function resolvePalette(colorId: StoryAccentColorId): StickerPalette {
  const swatch =
    STORY_ACCENT_SWATCHES.find((s) => s.id === colorId) ??
    STORY_ACCENT_SWATCHES[0];
  const accent = swatch.rgb;
  const accentSoft = swatch.softRgba;
  const accentLight = ACCENT_LIGHT_MAP[swatch.id] ?? accent;
  const isLightAccent =
    swatch.id === "white" || swatch.id === "gold" || swatch.id === "mint";

  return {
    accent,
    accentLight,
    accentSoft,
    ink: "rgb(255, 255, 255)",
    muted: "rgba(255, 255, 255, 0.84)",
    subtle: "rgba(255, 255, 255, 0.60)",
    hairline: "rgba(255, 255, 255, 0.36)",
    pillText: "rgb(12, 14, 18)",
    checkOnAccent: isLightAccent ? "rgb(12, 14, 18)" : "rgb(255, 255, 255)",
  };
}

function loadCanvasImage(src: string): Promise<HTMLImageElement | null> {
  if (typeof window === "undefined" || typeof Image === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    let settled = false;
    const finish = (value: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    img.onload = () => {
      if (typeof img.decode === "function") {
        void img
          .decode()
          .then(() => finish(img))
          .catch(() => finish(img));
      } else {
        finish(img);
      }
    };
    img.onerror = () => finish(null);
    img.src = src;
  });
}

const apolloImageCache = new Map<
  ShareCardApolloState,
  Promise<HTMLImageElement | null>
>();

/**
 * Preloads and caches `/apollo/<state>.static.webp` cleanly for canvas drawing.
 * Resolves `null` gracefully in SSR/non-DOM environments or on load errors.
 */
export function loadApolloImage(
  state: ShareCardApolloState
): Promise<HTMLImageElement | null> {
  if (typeof window === "undefined" || typeof Image === "undefined") {
    return Promise.resolve(null);
  }
  const existing = apolloImageCache.get(state);
  if (existing) {
    return existing;
  }

  const pending = loadCanvasImage(`/apollo/${state}.static.webp`).then(
    (result) => {
      if (!result) {
        apolloImageCache.delete(state);
      }
      return result;
    }
  );

  apolloImageCache.set(state, pending);
  return pending;
}

let brandLogoCache: Promise<HTMLImageElement | null> | null = null;

/**
 * Preloads and caches the official transparent Tandem wordmark (`/brand/tandem-wordmark.png`).
 * Resolves `null` gracefully in SSR/non-DOM environments or on load errors.
 */
export function loadBrandLogo(): Promise<HTMLImageElement | null> {
  if (typeof window === "undefined" || typeof Image === "undefined") {
    return Promise.resolve(null);
  }
  if (brandLogoCache) {
    return brandLogoCache;
  }

  const pending = loadCanvasImage(BRAND_LOGO_SRC).then((result) => {
    if (!result) {
      brandLogoCache = null;
    }
    return result;
  });

  brandLogoCache = pending;
  return pending;
}

let apolloAssetsPreloaded = false;

/**
 * Warms `/apollo/*.static.webp` and `/brand/tandem-wordmark.png` once in memory
 * during browser idle/mount.
 */
export function preloadApolloShareAssets(): void {
  if (typeof window === "undefined" || apolloAssetsPreloaded) return;
  apolloAssetsPreloaded = true;

  const warm = () => {
    const states: ShareCardApolloState[] = ["fire", "flex", "laugh_wave"];
    for (const state of states) {
      void loadApolloImage(state);
    }
    void loadBrandLogo();
  };

  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(warm, { timeout: 600 });
  } else {
    window.setTimeout(warm, 0);
  }
}

function setDropShadow(
  ctx: CanvasRenderingContext2D,
  scale: number,
  blur = 18,
  offsetY = 6,
  alpha = 0.45
) {
  ctx.shadowColor = `rgba(0, 0, 0, ${alpha})`;
  ctx.shadowBlur = blur * scale;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = offsetY * scale;
}

function clearDropShadow(ctx: CanvasRenderingContext2D) {
  ctx.shadowColor = "rgba(0, 0, 0, 0)";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function truncateTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const clean = text.trim();
  if (!clean || ctx.measureText(clean).width <= maxWidth) {
    return clean;
  }
  let end = clean.length;
  while (end > 1 && ctx.measureText(`${clean.slice(0, end)}…`).width > maxWidth) {
    end -= 1;
  }
  return `${clean.slice(0, Math.max(1, end)).trimEnd()}…`;
}

function fitFontSize(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxFontPx: number,
  minFontPx: number,
  weight: string,
  family: string
): number {
  let size = maxFontPx;
  while (size > minFontPx) {
    ctx.font = `${weight} ${Math.round(size)}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth) {
      return size;
    }
    size -= 4;
  }
  return minFontPx;
}

function isZeroNoiseMetricValue(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === "—" || normalized === "-") return true;
  return /^0(?:[.,]0+)?\s*(?:kg|g|m|min|kcal|km|rounds)?$/i.test(normalized);
}

function getCleanMetrics(
  payload: ShareCardPayload,
  maxCount = 4
): Array<{ label: string; value: string }> {
  const nonZero = payload.metrics.filter(
    (m) => m.value.trim().length > 0 && !isZeroNoiseMetricValue(m.value)
  );
  if (nonZero.length > 0) {
    return nonZero.slice(0, maxCount);
  }
  const nonPlaceholder = payload.metrics.filter(
    (m) => m.value.trim().length > 0 && m.value.trim() !== "—"
  );
  if (nonPlaceholder.length > 0) {
    return nonPlaceholder.slice(0, maxCount);
  }
  return [
    {
      label:
        payload.kind === "diet"
          ? "Dieta"
          : payload.kind === "streak"
            ? "Sequência"
            : "Treino",
      value: payload.heroValue || "1",
    },
  ];
}

function resolveStreakDays(payload: ShareCardPayload): number {
  if (typeof payload.coupleDays === "number" && payload.coupleDays > 0) {
    return Math.round(payload.coupleDays);
  }
  if (typeof payload.coupleStreak === "number" && payload.coupleStreak > 0) {
    return Math.round(payload.coupleStreak);
  }
  if (typeof payload.streakDays === "number" && payload.streakDays > 0) {
    return Math.round(payload.streakDays);
  }
  return 1;
}

function resolveWeekFlags(
  payload: ShareCardPayload,
  streakNum: number
): boolean[] {
  if (payload.weekActiveFlags && payload.weekActiveFlags.length === 7) {
    return payload.weekActiveFlags.map(Boolean);
  }
  const count = Math.max(1, Math.min(7, streakNum));
  return WEEK_LABELS.map((_, idx) => idx < count);
}

function drawCheckIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  color: string,
  lineWidth: number
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.34, cy + size * 0.02);
  ctx.lineTo(cx - size * 0.08, cy + size * 0.28);
  ctx.lineTo(cx + size * 0.36, cy - size * 0.24);
  ctx.stroke();
  ctx.restore();
}

function drawFlameBadge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  accentColor: string,
  lightColor: string
) {
  ctx.save();
  ctx.translate(cx, cy);
  const s = size / 100;

  const grad = ctx.createLinearGradient(0, -48 * s, 0, 48 * s);
  grad.addColorStop(0, lightColor);
  grad.addColorStop(1, accentColor);

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(4 * s, -48 * s);
  ctx.bezierCurveTo(22 * s, -28 * s, 38 * s, -8 * s, 34 * s, 18 * s);
  ctx.bezierCurveTo(31 * s, 38 * s, 16 * s, 48 * s, 0, 48 * s);
  ctx.bezierCurveTo(-18 * s, 48 * s, -34 * s, 35 * s, -34 * s, 15 * s);
  ctx.bezierCurveTo(-34 * s, -2 * s, -22 * s, -16 * s, -15 * s, -24 * s);
  ctx.bezierCurveTo(-14 * s, -12 * s, -8 * s, -8 * s, -4 * s, -12 * s);
  ctx.bezierCurveTo(-6 * s, -26 * s, -2 * s, -38 * s, 4 * s, -48 * s);
  ctx.closePath();
  ctx.fill();

  const innerGrad = ctx.createLinearGradient(0, -6 * s, 0, 40 * s);
  innerGrad.addColorStop(0, "rgba(255, 255, 255, 0.92)");
  innerGrad.addColorStop(1, lightColor);
  ctx.fillStyle = innerGrad;
  ctx.beginPath();
  ctx.moveTo(2 * s, -6 * s);
  ctx.bezierCurveTo(13 * s, 6 * s, 16 * s, 18 * s, 13 * s, 29 * s);
  ctx.bezierCurveTo(10 * s, 38 * s, 5 * s, 41 * s, 0, 41 * s);
  ctx.bezierCurveTo(-9 * s, 41 * s, -16 * s, 33 * s, -15 * s, 22 * s);
  ctx.bezierCurveTo(-14 * s, 10 * s, -5 * s, 2 * s, 2 * s, -6 * s);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

function drawWorkoutCheckBadge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  palette: StickerPalette,
  scale: number
) {
  ctx.save();
  const grad = ctx.createLinearGradient(
    cx - radius,
    cy - radius,
    cx + radius,
    cy + radius
  );
  grad.addColorStop(0, palette.accent);
  grad.addColorStop(1, palette.accentLight);

  ctx.strokeStyle = grad;
  ctx.lineWidth = Math.max(3, 10 * scale);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();

  clearDropShadow(ctx);
  drawCheckIcon(
    ctx,
    cx,
    cy,
    radius * 0.9,
    palette.ink,
    Math.max(3, 8 * scale)
  );
  ctx.restore();
}

const SMALL_SPARKLE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [643.5, 4],
  [648.5, 20.5],
  [661, 25.5],
  [648.5, 30.5],
  [643.5, 47],
  [638.5, 30.5],
  [626, 25.5],
  [638.5, 20.5],
];

const LARGE_SPARKLE_POINTS: ReadonlyArray<readonly [number, number]> = [
  [675, 25],
  [682.5, 45.5],
  [703, 53],
  [682.5, 60.5],
  [675, 81],
  [667.5, 60.5],
  [647, 53],
  [667.5, 45.5],
];

function drawSparklePolygon(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<readonly [number, number]>,
  drawX: number,
  drawY: number,
  s: number
) {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(drawX + points[0][0] * s, drawY + points[0][1] * s);
  for (let i = 1; i < points.length; i += 1) {
    ctx.lineTo(drawX + points[i][0] * s, drawY + points[i][1] * s);
  }
  ctx.closePath();
  ctx.fill();
}

function drawTandemLogo(
  ctx: CanvasRenderingContext2D,
  wordmarkImg: HTMLImageElement | null,
  x: number,
  y: number,
  targetWidth: number,
  align: CanvasTextAlign = "center",
  scale = 1,
  sparkleColor = "rgb(110, 238, 192)"
) {
  const logoHeight = targetWidth * BRAND_LOGO_HEIGHT_RATIO;
  let drawX = x;
  if (align === "center") {
    drawX = x - targetWidth / 2;
  } else if (align === "right") {
    drawX = x - targetWidth;
  }
  const drawY = y - logoHeight / 2;

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = Math.max(4 * scale, targetWidth * 0.08);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(2 * scale, targetWidth * 0.025);

  if (
    wordmarkImg &&
    wordmarkImg.naturalWidth > 0 &&
    wordmarkImg.naturalHeight > 0
  ) {
    ctx.drawImage(wordmarkImg, drawX, drawY, targetWidth, logoHeight);
    const s = targetWidth / 710;
    ctx.fillStyle = sparkleColor;
    drawSparklePolygon(ctx, SMALL_SPARKLE_POINTS, drawX, drawY, s);
    drawSparklePolygon(ctx, LARGE_SPARKLE_POINTS, drawX, drawY, s);
  } else {
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgb(255, 255, 255)";
    ctx.font = `900 ${Math.round(logoHeight * 0.72)}px ${FONT_DISPLAY}`;
    ctx.fillText("TANDEM", x, y);
  }
  ctx.restore();
}

function drawMetricColumns(
  ctx: CanvasRenderingContext2D,
  items: Array<{ label: string; value: string }>,
  startX: number,
  spanW: number,
  valueY: number,
  labelY: number,
  align: "left" | "center",
  maxValueFontPx: number,
  minValueFontPx: number,
  labelFontPx: number,
  valueColor: string,
  labelColor: string,
  scale: number
) {
  const cols = Math.max(1, items.length);
  const colW = spanW / cols;

  items.forEach((m, idx) => {
    const x =
      align === "center"
        ? startX + idx * colW + colW / 2
        : startX + idx * colW;
    ctx.textAlign = align;
    const valFont = fitFontSize(
      ctx,
      m.value,
      colW - 22 * scale,
      maxValueFontPx,
      minValueFontPx,
      "800",
      FONT_MONO
    );
    ctx.fillStyle = valueColor;
    ctx.font = `800 ${Math.round(valFont)}px ${FONT_MONO}`;
    ctx.fillText(truncateTextToWidth(ctx, m.value, colW - 18 * scale), x, valueY);

    ctx.fillStyle = labelColor;
    ctx.font = `700 ${Math.round(labelFontPx)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, m.label.toUpperCase(), colW - 18 * scale),
      x,
      labelY
    );
  });
}

function formatWorkoutHeroHeadline(payload: ShareCardPayload): {
  primary: string;
  secondary: string;
} {
  const unitClean = payload.heroUnit.trim();
  const isMinutes = /^min\b/i.test(unitClean);
  if (isMinutes && payload.heroValue.trim().length > 0) {
    return {
      primary: `${payload.heroValue.trim().toUpperCase()} MIN`,
      secondary: payload.title.toUpperCase(),
    };
  }
  return {
    primary: payload.heroValue.trim().toUpperCase(),
    secondary: (unitClean || payload.title).toUpperCase(),
  };
}

/**
 * Renders a crisp high-DPI transparent `.PNG` Story sticker onto `canvas`.
 * Always clears the canvas alpha (`rgba(0,0,0,0)`) with zero opaque card backgrounds
 * so stickers overlay seamlessly on photos and videos in Instagram Stories.
 */
export async function drawShareCardToCanvas(
  canvas: HTMLCanvasElement,
  payload: ShareCardPayload,
  templateId: ShareCardTemplateId,
  width = 1080,
  height = 1350,
  colorOverride?: StoryAccentColorId
): Promise<void> {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);
  ctx.textBaseline = "middle";

  const scale = width / 1080;
  const resolvedColorId = normalizeStoryAccent(
    colorOverride ?? payload.accentColor ?? readStoredAppAccent()
  );
  const palette = resolvePalette(resolvedColorId);
  const metrics = getCleanMetrics(payload, 4);
  const brandLogo = await loadBrandLogo();

  if (templateId === "workout-apollo") {
    const apolloState: ShareCardApolloState = payload.apolloState ?? "flex";
    const apolloImg = await loadApolloImage(apolloState);

    setDropShadow(ctx, scale, 28, 12, 0.5);
    if (apolloImg && apolloImg.naturalWidth > 0 && apolloImg.naturalHeight > 0) {
      const maxBox = 430 * scale;
      const ratio = Math.min(
        maxBox / apolloImg.naturalWidth,
        maxBox / apolloImg.naturalHeight
      );
      const drawW = apolloImg.naturalWidth * ratio;
      const drawH = apolloImg.naturalHeight * ratio;
      ctx.drawImage(
        apolloImg,
        (width - drawW) / 2,
        142 * scale + (maxBox - drawH) / 2,
        drawW,
        drawH
      );
    } else {
      drawWorkoutCheckBadge(ctx, width / 2, 355 * scale, 112 * scale, palette, scale);
    }

    setDropShadow(ctx, scale, 18, 6, 0.48);
    ctx.textAlign = "center";
    ctx.fillStyle = palette.accent;
    ctx.font = `800 ${Math.round(28 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(
        ctx,
        (payload.weekdayLabel || payload.subtitle).toUpperCase(),
        width - 160 * scale
      ),
      width / 2,
      630 * scale
    );

    const headline = formatWorkoutHeroHeadline(payload);
    const heroFontPx = fitFontSize(
      ctx,
      headline.primary,
      width - 140 * scale,
      142 * scale,
      64 * scale,
      "900",
      FONT_MONO
    );
    ctx.fillStyle = palette.ink;
    ctx.font = `900 ${Math.round(heroFontPx)}px ${FONT_MONO}`;
    ctx.fillText(headline.primary, width / 2, 732 * scale);

    ctx.fillStyle = palette.muted;
    ctx.font = `700 ${Math.round(32 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, headline.secondary, width - 160 * scale),
      width / 2,
      826 * scale
    );

    drawMetricColumns(
      ctx,
      metrics.slice(0, 3),
      90 * scale,
      width - 180 * scale,
      952 * scale,
      1006 * scale,
      "center",
      46 * scale,
      28 * scale,
      22 * scale,
      palette.ink,
      palette.accent,
      scale
    );

    drawTandemLogo(
      ctx,
      brandLogo,
      width / 2,
      1138 * scale,
      224 * scale,
      "center",
      scale,
      palette.accent
    );
    clearDropShadow(ctx);
    return;
  }

  if (templateId === "workout-ring") {
    setDropShadow(ctx, scale, 18, 6, 0.48);
    ctx.textAlign = "center";

    ctx.fillStyle = palette.accent;
    ctx.font = `800 ${Math.round(25 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(
        ctx,
        [payload.weekdayLabel, payload.dateLabel].filter(Boolean).join(" · ").toUpperCase(),
        width - 160 * scale
      ),
      width / 2,
      178 * scale
    );

    const titleFont = fitFontSize(
      ctx,
      payload.title,
      width - 160 * scale,
      50 * scale,
      32 * scale,
      "800",
      FONT_DISPLAY
    );
    ctx.fillStyle = palette.ink;
    ctx.font = `800 ${Math.round(titleFont)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.title, width - 160 * scale),
      width / 2,
      244 * scale
    );

    const ringCx = width / 2;
    const ringCy = 516 * scale;
    const ringR = 182 * scale;

    ctx.strokeStyle = palette.accentSoft;
    ctx.lineWidth = Math.max(4, 12 * scale);
    ctx.beginPath();
    ctx.arc(ringCx, ringCy, ringR, 0, Math.PI * 2);
    ctx.stroke();

    const ringGrad = ctx.createLinearGradient(
      ringCx - ringR,
      ringCy - ringR,
      ringCx + ringR,
      ringCy + ringR
    );
    ringGrad.addColorStop(0, palette.accent);
    ringGrad.addColorStop(1, palette.accentLight);

    ctx.strokeStyle = ringGrad;
    ctx.lineWidth = Math.max(5, 16 * scale);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(ringCx, ringCy, ringR, -Math.PI * 0.5, Math.PI * 1.44);
    ctx.stroke();

    const numStr = payload.heroValue.trim().toUpperCase();
    const numFont = fitFontSize(
      ctx,
      numStr,
      ringR * 1.48,
      144 * scale,
      72 * scale,
      "900",
      FONT_MONO
    );
    ctx.fillStyle = palette.ink;
    ctx.font = `900 ${Math.round(numFont)}px ${FONT_MONO}`;
    ctx.fillText(numStr, ringCx, ringCy - 18 * scale);

    ctx.fillStyle = palette.accent;
    ctx.font = `800 ${Math.round(25 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(
        ctx,
        (payload.heroUnit || "min de treino").toUpperCase(),
        ringR * 1.56
      ),
      ringCx,
      ringCy + 78 * scale
    );

    drawMetricColumns(
      ctx,
      metrics.slice(0, 3),
      90 * scale,
      width - 180 * scale,
      826 * scale,
      882 * scale,
      "center",
      48 * scale,
      28 * scale,
      22 * scale,
      palette.ink,
      palette.muted,
      scale
    );

    ctx.strokeStyle = palette.hairline;
    ctx.lineWidth = Math.max(1, 2 * scale);
    ctx.beginPath();
    ctx.moveTo(180 * scale, 972 * scale);
    ctx.lineTo(width - 180 * scale, 972 * scale);
    ctx.stroke();

    drawTandemLogo(
      ctx,
      brandLogo,
      width / 2,
      1068 * scale,
      224 * scale,
      "center",
      scale,
      palette.accent
    );
    clearDropShadow(ctx);
    return;
  }

  if (templateId === "workout-vertical") {
    setDropShadow(ctx, scale, 18, 6, 0.48);
    ctx.textAlign = "center";

    ctx.fillStyle = palette.accent;
    ctx.font = `800 ${Math.round(26 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(
        ctx,
        (payload.weekdayLabel || payload.dateLabel).toUpperCase(),
        width - 160 * scale
      ),
      width / 2,
      200 * scale
    );

    const titleFont = fitFontSize(
      ctx,
      payload.title,
      width - 160 * scale,
      46 * scale,
      30 * scale,
      "800",
      FONT_DISPLAY
    );
    ctx.fillStyle = palette.ink;
    ctx.font = `800 ${Math.round(titleFont)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.title, width - 160 * scale),
      width / 2,
      268 * scale
    );

    const heroLine = formatWorkoutHeroHeadline(payload);
    const heroFont = fitFontSize(
      ctx,
      heroLine.primary,
      width - 160 * scale,
      142 * scale,
      68 * scale,
      "900",
      FONT_MONO
    );
    ctx.fillStyle = palette.ink;
    ctx.font = `900 ${Math.round(heroFont)}px ${FONT_MONO}`;
    ctx.fillText(heroLine.primary, width / 2, 405 * scale);

    ctx.fillStyle = palette.muted;
    ctx.font = `700 ${Math.round(28 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.heroUnit.toUpperCase(), width - 180 * scale),
      width / 2,
      494 * scale
    );

    ctx.strokeStyle = palette.hairline;
    ctx.lineWidth = Math.max(1, 2 * scale);
    ctx.beginPath();
    ctx.moveTo(width / 2 - 120 * scale, 562 * scale);
    ctx.lineTo(width / 2 + 120 * scale, 562 * scale);
    ctx.stroke();

    const stackMetrics = metrics.slice(0, 3);
    stackMetrics.forEach((m, idx) => {
      const baseY = 648 * scale + idx * 144 * scale;
      const valFont = fitFontSize(
        ctx,
        m.value,
        width - 220 * scale,
        66 * scale,
        38 * scale,
        "900",
        FONT_MONO
      );
      ctx.fillStyle = idx === 0 ? palette.accent : palette.ink;
      ctx.font = `900 ${Math.round(valFont)}px ${FONT_MONO}`;
      ctx.fillText(m.value, width / 2, baseY);

      ctx.fillStyle = palette.subtle;
      ctx.font = `700 ${Math.round(24 * scale)}px ${FONT_DISPLAY}`;
      ctx.fillText(
        truncateTextToWidth(ctx, m.label.toUpperCase(), width - 200 * scale),
        width / 2,
        baseY + 52 * scale
      );
    });

    drawTandemLogo(
      ctx,
      brandLogo,
      width / 2,
      1126 * scale,
      220 * scale,
      "center",
      scale,
      palette.accent
    );
    clearDropShadow(ctx);
    return;
  }

  if (templateId === "strava-flame") {
    const coupleNum = payload.coupleDays ?? payload.coupleStreak;
    const streakNum = payload.coupleStreak ?? payload.streakDays ?? 1;
    const flags = resolveWeekFlags(payload, streakNum);

    setDropShadow(ctx, scale, 18, 6, 0.48);
    ctx.textAlign = "center";
    ctx.fillStyle = palette.muted;
    ctx.font = `800 ${Math.round(28 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      coupleNum !== undefined || payload.kind === "streak"
        ? "OPERAÇÃO FOGUINHO"
        : "SEQUÊNCIA ATIVA",
      width / 2,
      205 * scale
    );

    const ringCx = width / 2;
    const ringCy = 495 * scale;
    const ringR = 166 * scale;
    const ringGrad = ctx.createLinearGradient(
      ringCx - ringR,
      ringCy - ringR,
      ringCx + ringR,
      ringCy + ringR
    );
    ringGrad.addColorStop(0, palette.accent);
    ringGrad.addColorStop(1, palette.accentLight);

    ctx.strokeStyle = ringGrad;
    ctx.lineWidth = Math.max(4, 14 * scale);
    ctx.beginPath();
    ctx.arc(ringCx, ringCy, ringR, -Math.PI * 0.34, Math.PI * 1.34);
    ctx.stroke();

    drawFlameBadge(
      ctx,
      ringCx,
      ringCy - ringR + 4 * scale,
      86 * scale,
      palette.accent,
      palette.accentLight
    );

    const numStr = `${streakNum}`;
    const numSize = fitFontSize(
      ctx,
      numStr,
      ringR * 1.48,
      146 * scale,
      78 * scale,
      "900",
      FONT_MONO
    );
    ctx.fillStyle = palette.ink;
    ctx.font = `900 ${Math.round(numSize)}px ${FONT_MONO}`;
    ctx.fillText(numStr, ringCx, ringCy - 8 * scale);

    ctx.fillStyle = palette.accent;
    ctx.font = `800 ${Math.round(30 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(streakNum === 1 ? "DIA" : "DIAS", ringCx, ringCy + 96 * scale);

    const rowWidth = 740 * scale;
    const cellW = rowWidth / 7;
    const startX = (width - rowWidth) / 2;

    WEEK_LABELS.forEach((lbl, idx) => {
      const cx = startX + idx * cellW + cellW / 2;
      ctx.fillStyle = palette.subtle;
      ctx.font = `700 ${Math.round(24 * scale)}px ${FONT_DISPLAY}`;
      ctx.fillText(lbl, cx, 742 * scale);

      const active = Boolean(flags[idx]);
      ctx.beginPath();
      ctx.arc(cx, 815 * scale, 34 * scale, 0, Math.PI * 2);
      if (active) {
        const dotGrad = ctx.createLinearGradient(
          cx,
          781 * scale,
          cx,
          849 * scale
        );
        dotGrad.addColorStop(0, palette.accentLight);
        dotGrad.addColorStop(1, palette.accent);
        ctx.fillStyle = dotGrad;
        ctx.fill();
        clearDropShadow(ctx);
        drawCheckIcon(
          ctx,
          cx,
          815 * scale,
          34 * scale,
          palette.checkOnAccent,
          Math.max(2, 5 * scale)
        );
        setDropShadow(ctx, scale, 18, 6, 0.48);
      } else {
        ctx.fillStyle = palette.accentSoft;
        ctx.fill();
        ctx.strokeStyle = palette.hairline;
        ctx.lineWidth = Math.max(1.5, 3.5 * scale);
        ctx.stroke();
      }
    });

    let statusLine = payload.subtitle;
    if (
      typeof payload.streakDays === "number" &&
      coupleNum !== undefined &&
      coupleNum > 0
    ) {
      const leftLabel = payload.userName ? payload.userName.split(" ")[0] : "Você";
      const rightLabel = payload.partnerName
        ? `Casal (${payload.partnerName.split(" ")[0]})`
        : "Casal";
      statusLine = `${leftLabel} ${payload.streakDays}d · ${rightLabel} ${coupleNum}d`;
    } else if (coupleNum !== undefined && coupleNum > 0) {
      statusLine = `Casal ${coupleNum}d em sequência`;
    }

    ctx.fillStyle = palette.muted;
    ctx.font = `700 ${Math.round(30 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, statusLine, width - 160 * scale),
      width / 2,
      935 * scale
    );

    drawTandemLogo(
      ctx,
      brandLogo,
      width / 2,
      1038 * scale,
      224 * scale,
      "center",
      scale,
      palette.accent
    );
    clearDropShadow(ctx);
    return;
  }

  if (templateId === "apollo-coach") {
    const apolloState: ShareCardApolloState =
      payload.apolloState ??
      (payload.kind === "workout"
        ? "flex"
        : payload.kind === "diet"
          ? "laugh_wave"
          : "fire");
    const apolloImg = await loadApolloImage(apolloState);

    setDropShadow(ctx, scale, 28, 12, 0.5);
    if (apolloImg && apolloImg.naturalWidth > 0 && apolloImg.naturalHeight > 0) {
      const maxBox = 430 * scale;
      const ratio = Math.min(
        maxBox / apolloImg.naturalWidth,
        maxBox / apolloImg.naturalHeight
      );
      const drawW = apolloImg.naturalWidth * ratio;
      const drawH = apolloImg.naturalHeight * ratio;
      ctx.drawImage(
        apolloImg,
        (width - drawW) / 2,
        150 * scale + (maxBox - drawH) / 2,
        drawW,
        drawH
      );
    } else {
      drawFlameBadge(
        ctx,
        width / 2,
        365 * scale,
        180 * scale,
        palette.accent,
        palette.accentLight
      );
    }

    setDropShadow(ctx, scale, 18, 6, 0.48);
    ctx.textAlign = "center";
    ctx.fillStyle = palette.accent;
    ctx.font = `800 ${Math.round(28 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(
        ctx,
        (payload.weekdayLabel || payload.subtitle).toUpperCase(),
        width - 160 * scale
      ),
      width / 2,
      648 * scale
    );

    const heroText = payload.heroValue.toUpperCase();
    const heroFontPx = fitFontSize(
      ctx,
      heroText,
      width - 140 * scale,
      144 * scale,
      64 * scale,
      "900",
      FONT_MONO
    );
    ctx.fillStyle = palette.ink;
    ctx.font = `900 ${Math.round(heroFontPx)}px ${FONT_MONO}`;
    ctx.fillText(heroText, width / 2, 748 * scale);

    ctx.fillStyle = palette.muted;
    ctx.font = `700 ${Math.round(34 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(
        ctx,
        payload.heroUnit.toUpperCase(),
        width - 160 * scale
      ),
      width / 2,
      840 * scale
    );

    drawMetricColumns(
      ctx,
      metrics.slice(0, 3),
      90 * scale,
      width - 180 * scale,
      965 * scale,
      1018 * scale,
      "center",
      46 * scale,
      28 * scale,
      22 * scale,
      palette.ink,
      palette.accent,
      scale
    );

    drawTandemLogo(
      ctx,
      brandLogo,
      width / 2,
      1132 * scale,
      224 * scale,
      "center",
      scale,
      palette.accent
    );
    clearDropShadow(ctx);
    return;
  }

  if (templateId === "fitfolio-strip") {
    setDropShadow(ctx, scale, 18, 6, 0.48);

    drawTandemLogo(
      ctx,
      brandLogo,
      92 * scale,
      536 * scale,
      204 * scale,
      "left",
      scale,
      palette.accent
    );

    ctx.textAlign = "right";
    ctx.fillStyle = palette.accent;
    ctx.font = `600 ${Math.round(24 * scale)}px ${FONT_MONO}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.dateLabel, 420 * scale),
      width - 92 * scale,
      538 * scale
    );

    drawMetricColumns(
      ctx,
      metrics.slice(0, 4),
      92 * scale,
      width - 184 * scale,
      648 * scale,
      712 * scale,
      "left",
      60 * scale,
      32 * scale,
      22 * scale,
      palette.ink,
      palette.muted,
      scale
    );

    ctx.textAlign = "left";
    ctx.fillStyle = palette.subtle;
    ctx.font = `600 ${Math.round(26 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.title, width - 184 * scale),
      92 * scale,
      804 * scale
    );

    clearDropShadow(ctx);
    return;
  }

  if (templateId === "hero-metric") {
    setDropShadow(ctx, scale, 20, 7, 0.5);
    ctx.textAlign = "left";

    ctx.fillStyle = palette.accent;
    ctx.font = `800 ${Math.round(30 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(
        ctx,
        (payload.weekdayLabel || payload.subtitle).toUpperCase(),
        width - 184 * scale
      ),
      92 * scale,
      320 * scale
    );

    const heroText = payload.heroValue.toUpperCase();
    const heroFontPx = fitFontSize(
      ctx,
      heroText,
      width - 180 * scale,
      192 * scale,
      84 * scale,
      "900",
      FONT_MONO
    );
    ctx.fillStyle = palette.ink;
    ctx.font = `900 ${Math.round(heroFontPx)}px ${FONT_MONO}`;
    ctx.fillText(heroText, 88 * scale, 470 * scale);

    ctx.fillStyle = palette.muted;
    ctx.font = `800 ${Math.round(44 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(
        ctx,
        payload.heroUnit.toUpperCase(),
        width - 184 * scale
      ),
      92 * scale,
      598 * scale
    );

    drawMetricColumns(
      ctx,
      metrics.slice(0, 3),
      92 * scale,
      width - 184 * scale,
      765 * scale,
      822 * scale,
      "left",
      48 * scale,
      30 * scale,
      22 * scale,
      palette.accent,
      palette.muted,
      scale
    );

    ctx.strokeStyle = palette.hairline;
    ctx.lineWidth = Math.max(1, 2 * scale);
    ctx.beginPath();
    ctx.moveTo(92 * scale, 920 * scale);
    ctx.lineTo(width - 92 * scale, 920 * scale);
    ctx.stroke();

    drawTandemLogo(
      ctx,
      brandLogo,
      92 * scale,
      992 * scale,
      214 * scale,
      "left",
      scale,
      palette.accent
    );

    ctx.textAlign = "right";
    ctx.fillStyle = palette.subtle;
    ctx.font = `600 ${Math.round(26 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.title, 540 * scale),
      width - 92 * scale,
      992 * scale
    );

    clearDropShadow(ctx);
    return;
  }

  if (templateId === "workout-list") {
    setDropShadow(ctx, scale, 18, 6, 0.48);
    ctx.textAlign = "left";

    const titleFont = fitFontSize(
      ctx,
      payload.title,
      width - 184 * scale,
      48 * scale,
      32 * scale,
      "800",
      FONT_DISPLAY
    );
    ctx.fillStyle = palette.ink;
    ctx.font = `800 ${Math.round(titleFont)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.title, width - 184 * scale),
      92 * scale,
      195 * scale
    );

    drawMetricColumns(
      ctx,
      metrics.slice(0, 3),
      92 * scale,
      width - 184 * scale,
      286 * scale,
      334 * scale,
      "left",
      38 * scale,
      26 * scale,
      20 * scale,
      palette.accent,
      palette.subtle,
      scale
    );

    ctx.strokeStyle = palette.hairline;
    ctx.lineWidth = Math.max(1, 2 * scale);
    ctx.beginPath();
    ctx.moveTo(92 * scale, 392 * scale);
    ctx.lineTo(width - 92 * scale, 392 * scale);
    ctx.stroke();

    const rows: Array<{ left: string; right: string }> =
      payload.exercises && payload.exercises.length > 0
        ? payload.exercises.slice(0, 7).map((ex) => ({
            left: `${ex.setsCount}× ${ex.name}`,
            right:
              ex.bestWeightKg > 0 ? `${ex.bestWeightKg} kg` : `${ex.totalReps} reps`,
          }))
        : (payload.items ?? []).slice(0, 7).map((line) => ({
            left: line,
            right: "",
          }));

    if (rows.length === 0) {
      rows.push({
        left: payload.subtitle,
        right: `${payload.heroValue} ${payload.heroUnit}`.trim(),
      });
    }

    let ry = 472 * scale;
    rows.forEach((r) => {
      ctx.textAlign = "left";
      ctx.fillStyle = palette.ink;
      ctx.font = `700 ${Math.round(34 * scale)}px ${FONT_DISPLAY}`;
      const maxLeftW = r.right ? width - 380 * scale : width - 184 * scale;
      ctx.fillText(truncateTextToWidth(ctx, r.left, maxLeftW), 92 * scale, ry);

      if (r.right) {
        ctx.textAlign = "right";
        ctx.fillStyle = palette.accent;
        ctx.font = `700 ${Math.round(30 * scale)}px ${FONT_MONO}`;
        ctx.fillText(r.right, width - 92 * scale, ry);
      }
      ry += 92 * scale;
    });

    drawTandemLogo(
      ctx,
      brandLogo,
      width / 2,
      Math.max(ry + 44 * scale, height - 130 * scale),
      220 * scale,
      "center",
      scale,
      palette.accent
    );

    clearDropShadow(ctx);
    return;
  }

  if (templateId === "editorial-date") {
    setDropShadow(ctx, scale, 18, 6, 0.48);

    ctx.textAlign = "left";
    ctx.fillStyle = palette.subtle;
    ctx.font = `700 ${Math.round(25 * scale)}px ${FONT_MONO}`;
    const dateLine = [payload.weekdayLabel, payload.dateLabel]
      .filter(Boolean)
      .join(" · ")
      .toUpperCase();
    ctx.fillText(
      truncateTextToWidth(ctx, dateLine, width - 184 * scale),
      92 * scale,
      482 * scale
    );

    ctx.textAlign = "right";
    const heroFontPx = fitFontSize(
      ctx,
      payload.heroValue,
      360 * scale,
      110 * scale,
      58 * scale,
      "900",
      FONT_MONO
    );
    ctx.fillStyle = palette.accent;
    ctx.font = `900 ${Math.round(heroFontPx)}px ${FONT_MONO}`;
    ctx.fillText(payload.heroValue, width - 92 * scale, 585 * scale);

    ctx.fillStyle = palette.muted;
    ctx.font = `600 ${Math.round(26 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.heroUnit, 340 * scale),
      width - 92 * scale,
      664 * scale
    );

    ctx.textAlign = "left";
    ctx.fillStyle = palette.ink;
    ctx.font = `italic 700 ${Math.round(44 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.title, 520 * scale),
      92 * scale,
      595 * scale
    );

    ctx.strokeStyle = palette.hairline;
    ctx.lineWidth = Math.max(1, 2 * scale);
    ctx.beginPath();
    ctx.moveTo(92 * scale, 738 * scale);
    ctx.lineTo(width - 92 * scale, 738 * scale);
    ctx.stroke();

    drawTandemLogo(
      ctx,
      brandLogo,
      92 * scale,
      812 * scale,
      214 * scale,
      "left",
      scale,
      palette.accent
    );

    ctx.textAlign = "right";
    ctx.fillStyle = palette.muted;
    ctx.font = `600 ${Math.round(26 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.subtitle, 540 * scale),
      width - 92 * scale,
      812 * scale
    );

    clearDropShadow(ctx);
    return;
  }

  if (templateId === "stamp-pill") {
    const pillW = width - 176 * scale;
    const pillH = 290 * scale;
    const px = 88 * scale;
    const py = 440 * scale;

    setDropShadow(ctx, scale, 32, 14, 0.45);
    const pillGrad = ctx.createLinearGradient(px, py, px + pillW, py + pillH);
    pillGrad.addColorStop(0, palette.accentLight);
    pillGrad.addColorStop(1, palette.accent);
    ctx.fillStyle = pillGrad;
    drawRoundedRect(ctx, px, py, pillW, pillH, 54 * scale);
    ctx.fill();
    clearDropShadow(ctx);

    const statusBadge =
      payload.kind === "diet"
        ? "Dieta na meta"
        : payload.kind === "streak"
          ? "Foguinho ativo"
          : "Treino pago";

    ctx.textAlign = "left";
    ctx.fillStyle = palette.pillText;
    ctx.font = `800 ${Math.round(38 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(statusBadge, px + 52 * scale, py + 90 * scale);
    const badgeW = ctx.measureText(statusBadge).width;
    drawCheckIcon(
      ctx,
      px + 52 * scale + badgeW + 30 * scale,
      py + 90 * scale,
      36 * scale,
      palette.pillText,
      Math.max(2, 5.5 * scale)
    );

    const secondaryStat = metrics.find(
      (m) =>
        m.value !== payload.heroValue &&
        !m.value.toLowerCase().startsWith(payload.heroValue.toLowerCase())
    );
    const compactHeroUnit =
      payload.heroUnit.toLowerCase() === "min de treino"
        ? "min"
        : payload.heroUnit;
    const pillMainLine = secondaryStat
      ? `${payload.heroValue} ${compactHeroUnit} · ${secondaryStat.value}`.trim()
      : `${payload.heroValue} ${compactHeroUnit}`.trim();

    const pillMainFont = fitFontSize(
      ctx,
      pillMainLine,
      pillW - 104 * scale,
      78 * scale,
      40 * scale,
      "900",
      FONT_MONO
    );
    ctx.fillStyle = palette.pillText;
    ctx.font = `900 ${Math.round(pillMainFont)}px ${FONT_MONO}`;
    ctx.fillText(pillMainLine, px + 52 * scale, py + 196 * scale);

    setDropShadow(ctx, scale, 18, 6, 0.5);
    ctx.textAlign = "center";
    ctx.fillStyle = palette.ink;
    ctx.font = `700 ${Math.round(34 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(
      truncateTextToWidth(ctx, payload.title, width - 176 * scale),
      width / 2,
      py + pillH + 74 * scale
    );

    drawTandemLogo(
      ctx,
      brandLogo,
      width / 2,
      py + pillH + 154 * scale,
      220 * scale,
      "center",
      scale,
      palette.accent
    );

    clearDropShadow(ctx);
    return;
  }

  // "active-dots"
  const streakNum = resolveStreakDays(payload);
  const flags = resolveWeekFlags(payload, streakNum);
  const activeCount = flags.filter(Boolean).length;

  setDropShadow(ctx, scale, 18, 6, 0.48);
  ctx.textAlign = "center";

  ctx.fillStyle = palette.muted;
  ctx.font = `800 ${Math.round(30 * scale)}px ${FONT_DISPLAY}`;
  ctx.fillText("DIAS ATIVOS", width / 2, 355 * scale);

  const countHeadline =
    payload.kind === "streak" && streakNum > 7
      ? `${streakNum} dias`
      : `${activeCount}/7 dias`;
  const countFont = fitFontSize(
    ctx,
    countHeadline,
    width - 180 * scale,
    126 * scale,
    72 * scale,
    "900",
    FONT_MONO
  );
  ctx.fillStyle = palette.ink;
  ctx.font = `900 ${Math.round(countFont)}px ${FONT_MONO}`;
  ctx.fillText(countHeadline, width / 2, 472 * scale);

  const rowW = 760 * scale;
  const cellW = rowW / 7;
  const rowStartX = (width - rowW) / 2;

  WEEK_LABELS.forEach((lbl, idx) => {
    const cx = rowStartX + idx * cellW + cellW / 2;
    const active = Boolean(flags[idx]);

    ctx.fillStyle = palette.subtle;
    ctx.font = `700 ${Math.round(24 * scale)}px ${FONT_DISPLAY}`;
    ctx.fillText(lbl, cx, 610 * scale);

    ctx.beginPath();
    ctx.arc(cx, 690 * scale, 38 * scale, 0, Math.PI * 2);
    if (active) {
      ctx.fillStyle = palette.accent;
      ctx.fill();
    } else {
      ctx.fillStyle = palette.accentSoft;
      ctx.fill();
      ctx.strokeStyle = palette.hairline;
      ctx.lineWidth = Math.max(2, 3.5 * scale);
      ctx.stroke();
    }
  });

  ctx.fillStyle = palette.muted;
  ctx.font = `700 ${Math.round(28 * scale)}px ${FONT_DISPLAY}`;
  ctx.fillText(
    truncateTextToWidth(ctx, payload.title, width - 180 * scale),
    width / 2,
    820 * scale
  );

  drawTandemLogo(
    ctx,
    brandLogo,
    width / 2,
    916 * scale,
    220 * scale,
    "center",
    scale,
    palette.accent
  );
  clearDropShadow(ctx);
}
