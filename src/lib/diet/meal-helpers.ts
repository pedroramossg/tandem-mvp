import type { MealLogItem, MealOptionItem, MealSlotItem } from "@/lib/types/app";

export interface RecipeVisualSpec {
  slug: string;
  webp: string;
  avif: string;
  categoryLabel: string;
  prepMinutes: number;
}

export interface NextMealScheduleSummary {
  currentOrNextSlot: MealSlotItem | null;
  scheduledHourLabel: string | null;
  completedSlotIds: Set<string>;
  remainingSlots: MealSlotItem[];
  allDone: boolean;
}

/**
 * Computes current local hour as decimal (e.g. 13.5 = 13:30) in the user's IANA timezone.
 */
export function getLocalHourDecimal(timezone?: string | null, refDate: Date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone || "America/Sao_Paulo",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(refDate);

    const hourPart = Number.parseInt(parts.find((p) => p.type === "hour")?.value ?? "12", 10);
    const minPart = Number.parseInt(parts.find((p) => p.type === "minute")?.value ?? "0", 10);
    if (!Number.isFinite(hourPart) || !Number.isFinite(minPart)) return 12;
    return (hourPart === 24 ? 0 : hourPart) + minPart / 60;
  } catch {
    return refDate.getHours() + refDate.getMinutes() / 60;
  }
}

/**
 * Parses a timeHint like "08:00", "12h30", or "19:30 - 21:00" into decimal hours.
 */
export function parseTimeHintHour(timeHint: string | null | undefined): number | null {
  if (!timeHint) return null;
  const match = timeHint.match(/(\d{1,2})\s*[:hH]\s*(\d{2})?/);
  if (!match) return null;
  const hour = Number.parseInt(match[1], 10);
  const minute = match[2] ? Number.parseInt(match[2], 10) : 0;
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return null;
  const safeMin = Number.isFinite(minute) && minute >= 0 && minute < 60 ? minute : 0;
  return hour + safeMin / 60;
}

/**
 * Infers a realistic meal hour in Brazil when timeHint is omitted by AI/plan text.
 */
export function inferSlotHour(slot: MealSlotItem, index: number, total: number): number {
  const hinted = parseTimeHintHour(slot.timeHint);
  if (hinted !== null) return hinted;

  const lower = slot.name.toLowerCase();
  if (lower.includes("café da manhã") || lower.includes("cafe da manha") || lower.includes("desjejum")) {
    return 8;
  }
  if (lower.includes("pré-treino") || lower.includes("pre-treino") || lower.includes("pre treino")) {
    return 17;
  }
  if (lower.includes("pós-treino") || lower.includes("pos-treino") || lower.includes("pos treino")) {
    return 19;
  }
  if (lower.includes("lanche da manhã") || lower.includes("colação")) {
    return 10.5;
  }
  if (lower.includes("almoço") || lower.includes("almoco")) {
    return 12.5;
  }
  if (lower.includes("lanche") || lower.includes("tarde")) {
    return 16;
  }
  if (lower.includes("jantar") || lower.includes("janta")) {
    return 20;
  }
  if (lower.includes("ceia")) {
    return 22;
  }

  if (total <= 1) return 12;
  const start = 8;
  const end = 21;
  return start + ((end - start) * index) / (total - 1);
}

export function formatHourDecimal(hourDecimal: number): string {
  const totalMins = Math.round(hourDecimal * 60);
  const h = Math.floor(totalMins / 60) % 24;
  const m = totalMins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Determines the current or next pending meal slot based on local hour and logged meals today.
 */
export function resolveNextMealSlot(
  slots: MealSlotItem[],
  logs: MealLogItem[],
  currentHourDecimal: number
): NextMealScheduleSummary {
  const completedSlotIds = new Set(
    logs.filter((l) => !l.isFreeMeal && Boolean(l.slotId)).map((l) => l.slotId as string)
  );
  const remainingSlots = slots.filter((s) => !completedSlotIds.has(s.id));

  if (slots.length === 0) {
    return {
      currentOrNextSlot: null,
      scheduledHourLabel: null,
      completedSlotIds,
      remainingSlots: [],
      allDone: false,
    };
  }

  if (remainingSlots.length === 0) {
    return {
      currentOrNextSlot: null,
      scheduledHourLabel: null,
      completedSlotIds,
      remainingSlots: [],
      allDone: true,
    };
  }

  const slotHours = new Map<string, number>();
  slots.forEach((slot, idx) => {
    slotHours.set(slot.id, inferSlotHour(slot, idx, slots.length));
  });

  // Prefer the earliest unlogged slot still in window (>= currentHour - 2.0h),
  // otherwise fall back to the first unlogged slot of the day (caught-up mode).
  const upcomingOrCurrent = remainingSlots.find((s) => {
    const h = slotHours.get(s.id) ?? 12;
    return h >= currentHourDecimal - 2.0;
  });

  const chosen = upcomingOrCurrent ?? remainingSlots[0];
  const chosenHour = slotHours.get(chosen.id) ?? 12;

  return {
    currentOrNextSlot: chosen,
    scheduledHourLabel: chosen.timeHint?.trim() || `~${formatHourDecimal(chosenHour)}`,
    completedSlotIds,
    remainingSlots,
    allDone: false,
  };
}

const VISUAL_CATALOG: Record<string, Omit<RecipeVisualSpec, "slug">> = {
  "pao-ovo": {
    webp: "/recipes/pao-ovo.webp",
    avif: "/recipes/pao-ovo.avif",
    categoryLabel: "Café & Ovos",
    prepMinutes: 8,
  },
  "rap10-carne": {
    webp: "/recipes/rap10-carne.webp",
    avif: "/recipes/rap10-carne.avif",
    categoryLabel: "Wrap Salgado",
    prepMinutes: 10,
  },
  "crepioca-doce": {
    webp: "/recipes/crepioca-doce.webp",
    avif: "/recipes/crepioca-doce.avif",
    categoryLabel: "Crepioca",
    prepMinutes: 8,
  },
  "cafe-manha": {
    webp: "/recipes/cafe-manha.webp",
    avif: "/recipes/cafe-manha.avif",
    categoryLabel: "Café da Manhã",
    prepMinutes: 10,
  },
  "lanche-iogurte": {
    webp: "/recipes/lanche-iogurte.webp",
    avif: "/recipes/lanche-iogurte.avif",
    categoryLabel: "Bowl Leve",
    prepMinutes: 4,
  },
  "yopro-maca": {
    webp: "/recipes/yopro-maca.webp",
    avif: "/recipes/yopro-maca.avif",
    categoryLabel: "Lanche Proteico",
    prepMinutes: 2,
  },
  "shake-whey": {
    webp: "/recipes/shake-whey.webp",
    avif: "/recipes/shake-whey.avif",
    categoryLabel: "Shake Proteico",
    prepMinutes: 3,
  },
  "frango-arroz": {
    webp: "/recipes/frango-arroz.webp",
    avif: "/recipes/frango-arroz.avif",
    categoryLabel: "Prato Fit",
    prepMinutes: 18,
  },
  "prato-ru": {
    webp: "/recipes/prato-ru.webp",
    avif: "/recipes/prato-ru.avif",
    categoryLabel: "Prato Completo",
    prepMinutes: 15,
  },
  "sanduiche-doce": {
    webp: "/recipes/sanduiche-doce.webp",
    avif: "/recipes/sanduiche-doce.avif",
    categoryLabel: "Sanduíche",
    prepMinutes: 6,
  },
  "wrap-frango": {
    webp: "/recipes/wrap-frango.webp",
    avif: "/recipes/wrap-frango.avif",
    categoryLabel: "Wrap de Frango",
    prepMinutes: 10,
  },
  "carne-legumes": {
    webp: "/recipes/carne-legumes.webp",
    avif: "/recipes/carne-legumes.avif",
    categoryLabel: "Jantar Proteico",
    prepMinutes: 18,
  },
  "pure-patinho": {
    webp: "/recipes/pure-patinho.webp",
    avif: "/recipes/pure-patinho.avif",
    categoryLabel: "Carne & Purê",
    prepMinutes: 16,
  },
  "refeicao-livre": {
    webp: "/recipes/refeicao-livre.webp",
    avif: "/recipes/refeicao-livre.avif",
    categoryLabel: "Refeição Livre",
    prepMinutes: 15,
  },
};

function visual(slug: keyof typeof VISUAL_CATALOG): RecipeVisualSpec {
  return { slug, ...VISUAL_CATALOG[slug] };
}

/**
 * Matches a meal option to one of 14 distinct local WebP/AVIF culinary photos in `public/recipes/`.
 * Prioritizes recipe title + specific dish ingredients BEFORE slot names so e.g. "Rap10 com carne"
 * in "Café da Manhã" never gets misclassified as eggs & toast.
 */
export function resolveRecipeVisual(
  slotName: string,
  option: Pick<MealOptionItem, "title" | "items">
): RecipeVisualSpec {
  const titleFold = option.title.toLowerCase();
  const itemsFold = option.items.join(" ").toLowerCase();
  const recipeText = `${titleFold} ${itemsFold}`;
  const slotFold = slotName.toLowerCase();

  // 1. Specific dish signatures (title + ingredients, ignoring generic "café preto/com leite" drink side)
  if (titleFold.includes("crepioca") || recipeText.includes("tapioca")) {
    return visual("crepioca-doce");
  }
  if (
    titleFold.includes("rap10") ||
    titleFold.includes("wrap salgado") ||
    recipeText.includes("rap10")
  ) {
    if (recipeText.includes("frango") && !recipeText.includes("patinho") && !recipeText.includes("carne")) {
      return visual("wrap-frango");
    }
    return visual("rap10-carne");
  }
  if (titleFold.includes("sanduíche") || titleFold.includes("sanduiche") || recipeText.includes("goiabada")) {
    return visual("sanduiche-doce");
  }
  if (
    titleFold.includes("pão com ovo") ||
    titleFold.includes("pao com ovo") ||
    (recipeText.includes("ovo") && (recipeText.includes("pão") || recipeText.includes("pao")))
  ) {
    return visual("pao-ovo");
  }
  if (titleFold.includes("purê") || titleFold.includes("pure") || recipeText.includes("purê") || recipeText.includes("pure de batata")) {
    return visual("pure-patinho");
  }
  if (titleFold.includes("macarrão") || titleFold.includes("macarrao") || recipeText.includes("macarrão") || recipeText.includes("macarrao")) {
    return visual("carne-legumes");
  }
  if (titleFold.includes("ru") || recipeText.includes("bandeij") || recipeText.includes("colheres de servir")) {
    return visual("prato-ru");
  }
  if (recipeText.includes("yopro") || recipeText.includes("leite fermentado") || recipeText.includes("castanha")) {
    return visual("yopro-maca");
  }
  if (recipeText.includes("whey") || recipeText.includes("hydroprotein") || recipeText.includes("shake") || recipeText.includes("smoothie")) {
    return visual("shake-whey");
  }
  if (recipeText.includes("iogurte") || recipeText.includes("morango") || recipeText.includes("uva") || recipeText.includes("granola")) {
    return visual("lanche-iogurte");
  }
  if (titleFold.includes("cookie") || titleFold.includes("livre") || recipeText.includes("hambúrguer") || recipeText.includes("pizza")) {
    return visual("refeicao-livre");
  }
  if (recipeText.includes("frango")) {
    return recipeText.includes("arroz") || recipeText.includes("feijão") || recipeText.includes("feijao")
      ? visual("frango-arroz")
      : visual("wrap-frango");
  }
  if (recipeText.includes("patinho") || recipeText.includes("carne") || recipeText.includes("bife") || recipeText.includes("salmão")) {
    return visual("carne-legumes");
  }
  if (recipeText.includes("ovo") || recipeText.includes("omelete") || slotFold.includes("café")) {
    return visual("cafe-manha");
  }

  return visual("frango-arroz");
}

