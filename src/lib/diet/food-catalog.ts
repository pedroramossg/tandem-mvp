import { computeOptionMacros } from "@/lib/diet/macro-analyzer";
import type { MealSlotItem } from "@/lib/types/app";

export interface FoodCatalogItem {
  id: string;
  name: string;
  aliases: string[];
  category: "Frutas" | "Carboidratos" | "Proteínas" | "Laticínios" | "Gorduras" | "Personalizado";
  defaultGrams: number;
  kcalPer100g: number;
  proteinPer100g: number;
  carbsPer100g: number;
  fatPer100g: number;
}

export interface ComputedFoodMacros {
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

export interface DietSubstitutionSuggestion {
  slotId: string;
  slotName: string;
  optionTitle: string;
  targetCalories: number;
  equivalentGrams: number;
  portionPctOfMeal: number;
  swapSummary: string;
}

const CUSTOM_FOODS_KEY = "tandem:custom-foods:v1";

/**
 * TACO / IBGE aligned Brazilian everyday food catalog (per 100g/100ml).
 */
export const FOOD_SEARCH_CATALOG: ReadonlyArray<FoodCatalogItem> = [
  {
    id: "banana",
    name: "Banana prata",
    aliases: ["banana", "fruta"],
    category: "Frutas",
    defaultGrams: 118,
    kcalPer100g: 89,
    proteinPer100g: 1.3,
    carbsPer100g: 22.8,
    fatPer100g: 0.3,
  },
  {
    id: "maca",
    name: "Maçã",
    aliases: ["maca", "apple", "fruta"],
    category: "Frutas",
    defaultGrams: 150,
    kcalPer100g: 52,
    proteinPer100g: 0.3,
    carbsPer100g: 13.8,
    fatPer100g: 0.2,
  },
  {
    id: "laranja",
    name: "Laranja",
    aliases: ["laranja", "orange", "fruta"],
    category: "Frutas",
    defaultGrams: 140,
    kcalPer100g: 47,
    proteinPer100g: 0.9,
    carbsPer100g: 11.8,
    fatPer100g: 0.1,
  },
  {
    id: "acai",
    name: "Açaí puro (sem xarope)",
    aliases: ["acai", "açaí"],
    category: "Frutas",
    defaultGrams: 100,
    kcalPer100g: 58,
    proteinPer100g: 0.8,
    carbsPer100g: 6.2,
    fatPer100g: 3.9,
  },
  {
    id: "abacaxi",
    name: "Abacaxi",
    aliases: ["abacaxi", "pineapple", "fruta"],
    category: "Frutas",
    defaultGrams: 100,
    kcalPer100g: 50,
    proteinPer100g: 0.5,
    carbsPer100g: 13.1,
    fatPer100g: 0.1,
  },
  {
    id: "manga",
    name: "Manga",
    aliases: ["manga", "mango", "fruta"],
    category: "Frutas",
    defaultGrams: 140,
    kcalPer100g: 60,
    proteinPer100g: 0.8,
    carbsPer100g: 15.0,
    fatPer100g: 0.4,
  },
  {
    id: "mamao",
    name: "Mamão papaya",
    aliases: ["mamao", "papaya", "fruta"],
    category: "Frutas",
    defaultGrams: 150,
    kcalPer100g: 43,
    proteinPer100g: 0.5,
    carbsPer100g: 10.8,
    fatPer100g: 0.3,
  },
  {
    id: "morango",
    name: "Morango",
    aliases: ["morango", "strawberry", "fruta"],
    category: "Frutas",
    defaultGrams: 120,
    kcalPer100g: 32,
    proteinPer100g: 0.7,
    carbsPer100g: 7.7,
    fatPer100g: 0.3,
  },
  {
    id: "uva",
    name: "Uva sem semente",
    aliases: ["uva", "uvas", "grape", "fruta"],
    category: "Frutas",
    defaultGrams: 100,
    kcalPer100g: 69,
    proteinPer100g: 0.7,
    carbsPer100g: 18.1,
    fatPer100g: 0.2,
  },
  {
    id: "abacate",
    name: "Abacate",
    aliases: ["abacate", "avocado"],
    category: "Gorduras",
    defaultGrams: 100,
    kcalPer100g: 96,
    proteinPer100g: 1.2,
    carbsPer100g: 6.0,
    fatPer100g: 8.4,
  },
  {
    id: "arroz-branco",
    name: "Arroz branco cozido",
    aliases: ["arroz", "rice"],
    category: "Carboidratos",
    defaultGrams: 150,
    kcalPer100g: 128,
    proteinPer100g: 2.5,
    carbsPer100g: 28.1,
    fatPer100g: 0.2,
  },
  {
    id: "feijao",
    name: "Feijão carioca cozido",
    aliases: ["feijao", "beans"],
    category: "Carboidratos",
    defaultGrams: 100,
    kcalPer100g: 76,
    proteinPer100g: 4.8,
    carbsPer100g: 13.6,
    fatPer100g: 0.5,
  },
  {
    id: "batata-doce",
    name: "Batata doce cozida",
    aliases: ["batata doce", "batata"],
    category: "Carboidratos",
    defaultGrams: 150,
    kcalPer100g: 77,
    proteinPer100g: 0.6,
    carbsPer100g: 18.4,
    fatPer100g: 0.1,
  },
  {
    id: "macarrao",
    name: "Macarrão cozido",
    aliases: ["macarrao", "massa", "pasta"],
    category: "Carboidratos",
    defaultGrams: 150,
    kcalPer100g: 131,
    proteinPer100g: 4.5,
    carbsPer100g: 26.8,
    fatPer100g: 0.9,
  },
  {
    id: "pao-frances",
    name: "Pão francês",
    aliases: ["pao", "pao frances", "bread"],
    category: "Carboidratos",
    defaultGrams: 50,
    kcalPer100g: 270,
    proteinPer100g: 8.4,
    carbsPer100g: 56.0,
    fatPer100g: 1.6,
  },
  {
    id: "pao-forma",
    name: "Pão de forma integral",
    aliases: ["pao integral", "pao de forma", "fatia"],
    category: "Carboidratos",
    defaultGrams: 50,
    kcalPer100g: 253,
    proteinPer100g: 9.4,
    carbsPer100g: 47.0,
    fatPer100g: 3.2,
  },
  {
    id: "tapioca",
    name: "Goma de tapioca",
    aliases: ["tapioca", "goma"],
    category: "Carboidratos",
    defaultGrams: 60,
    kcalPer100g: 240,
    proteinPer100g: 0.0,
    carbsPer100g: 60.0,
    fatPer100g: 0.0,
  },
  {
    id: "aveia",
    name: "Aveia em flocos",
    aliases: ["aveia", "oats"],
    category: "Carboidratos",
    defaultGrams: 40,
    kcalPer100g: 389,
    proteinPer100g: 13.9,
    carbsPer100g: 66.6,
    fatPer100g: 8.5,
  },
  {
    id: "rap10",
    name: "Rap10 Integral (1 disco)",
    aliases: ["rap10", "wrap", "tortilha"],
    category: "Carboidratos",
    defaultGrams: 40,
    kcalPer100g: 330,
    proteinPer100g: 9.5,
    carbsPer100g: 52.5,
    fatPer100g: 8.0,
  },
  {
    id: "peito-frango",
    name: "Peito de frango grelhado",
    aliases: ["frango", "peito de frango", "chicken"],
    category: "Proteínas",
    defaultGrams: 150,
    kcalPer100g: 159,
    proteinPer100g: 32.0,
    carbsPer100g: 0.0,
    fatPer100g: 2.5,
  },
  {
    id: "patinho",
    name: "Patinho moído grelhado",
    aliases: ["patinho", "carne", "carne moida", "beef"],
    category: "Proteínas",
    defaultGrams: 150,
    kcalPer100g: 186,
    proteinPer100g: 28.0,
    carbsPer100g: 0.0,
    fatPer100g: 7.3,
  },
  {
    id: "ovo",
    name: "Ovo inteiro cozido / mexido",
    aliases: ["ovo", "ovos", "egg"],
    category: "Proteínas",
    defaultGrams: 100,
    kcalPer100g: 148,
    proteinPer100g: 12.6,
    carbsPer100g: 1.2,
    fatPer100g: 10.0,
  },
  {
    id: "tilapia",
    name: "Filé de tilápia grelhado",
    aliases: ["tilapia", "peixe", "fish"],
    category: "Proteínas",
    defaultGrams: 150,
    kcalPer100g: 128,
    proteinPer100g: 26.2,
    carbsPer100g: 0.0,
    fatPer100g: 2.6,
  },
  {
    id: "salmao",
    name: "Salmão grelhado",
    aliases: ["salmao", "peixe"],
    category: "Proteínas",
    defaultGrams: 150,
    kcalPer100g: 208,
    proteinPer100g: 22.0,
    carbsPer100g: 0.0,
    fatPer100g: 13.0,
  },
  {
    id: "whey",
    name: "Whey Protein (dose 30g)",
    aliases: ["whey", "proteina", "scoop"],
    category: "Proteínas",
    defaultGrams: 30,
    kcalPer100g: 400,
    proteinPer100g: 80.0,
    carbsPer100g: 10.0,
    fatPer100g: 5.0,
  },
  {
    id: "iogurte-natural",
    name: "Iogurte natural / grego zero",
    aliases: ["iogurte", "yogurt"],
    category: "Laticínios",
    defaultGrams: 170,
    kcalPer100g: 61,
    proteinPer100g: 5.5,
    carbsPer100g: 7.0,
    fatPer100g: 1.2,
  },
  {
    id: "queijo-minas",
    name: "Queijo minas frescal",
    aliases: ["queijo minas", "queijo", "frescal"],
    category: "Laticínios",
    defaultGrams: 50,
    kcalPer100g: 200,
    proteinPer100g: 15.2,
    carbsPer100g: 2.8,
    fatPer100g: 14.0,
  },
  {
    id: "mussarela",
    name: "Queijo muçarela",
    aliases: ["mussarela", "mucarela", "queijo"],
    category: "Laticínios",
    defaultGrams: 40,
    kcalPer100g: 320,
    proteinPer100g: 22.5,
    carbsPer100g: 3.0,
    fatPer100g: 24.0,
  },
  {
    id: "leite-desnatado",
    name: "Leite desnatado",
    aliases: ["leite", "milk"],
    category: "Laticínios",
    defaultGrams: 200,
    kcalPer100g: 35,
    proteinPer100g: 3.4,
    carbsPer100g: 5.0,
    fatPer100g: 0.2,
  },
  {
    id: "pasta-amendoim",
    name: "Pasta de amendoim integral",
    aliases: ["pasta de amendoim", "amendoim", "peanut"],
    category: "Gorduras",
    defaultGrams: 20,
    kcalPer100g: 588,
    proteinPer100g: 25.0,
    carbsPer100g: 20.0,
    fatPer100g: 50.0,
  },
  {
    id: "chocolate-70",
    name: "Chocolate 70% cacau",
    aliases: ["chocolate", "cacau"],
    category: "Gorduras",
    defaultGrams: 20,
    kcalPer100g: 540,
    proteinPer100g: 7.0,
    carbsPer100g: 46.0,
    fatPer100g: 36.0,
  },
];

function foldQuery(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function searchFoodCatalog(
  query: string,
  customFoods: ReadonlyArray<FoodCatalogItem> = []
): FoodCatalogItem[] {
  const combined = [...customFoods, ...FOOD_SEARCH_CATALOG];
  const normalized = foldQuery(query);
  if (!normalized) {
    return combined;
  }

  return combined.filter((item) => {
    if (foldQuery(item.name).includes(normalized)) return true;
    return item.aliases.some((alias) => foldQuery(alias).includes(normalized));
  });
}

export function computeFoodMacrosForGrams(
  food: FoodCatalogItem,
  grams: number
): ComputedFoodMacros {
  const safeGrams = Math.max(0, Math.min(2500, grams));
  const factor = safeGrams / 100;
  return {
    calories: Math.round(food.kcalPer100g * factor),
    proteinG: Math.round(food.proteinPer100g * factor * 10) / 10,
    carbsG: Math.round(food.carbsPer100g * factor * 10) / 10,
    fatG: Math.round(food.fatPer100g * factor * 10) / 10,
  };
}

/**
 * Compares a searched food & portion against the user's active diet slots so they
 * can see both: (1) how many grams of this food match a meal in their diet, and
 * (2) what % of that meal their current portion substitutes.
 */
export function computeDietSubstitutions(
  food: FoodCatalogItem,
  grams: number,
  slots: ReadonlyArray<MealSlotItem>
): DietSubstitutionSuggestion[] {
  if (slots.length === 0 || food.kcalPer100g <= 0) {
    return [];
  }

  const portionMacros = computeFoodMacrosForGrams(food, grams);
  const suggestions: DietSubstitutionSuggestion[] = [];

  for (const slot of slots) {
    const primaryOption = slot.options[0];
    if (!primaryOption) continue;

    const optionMacros = computeOptionMacros(primaryOption);
    if (!optionMacros || optionMacros.calories <= 0) continue;

    const targetCalories = optionMacros.calories;
    const equivalentGrams = Math.max(
      5,
      Math.round((targetCalories / food.kcalPer100g) * 100)
    );
    const portionPctOfMeal = Math.round(
      (portionMacros.calories / targetCalories) * 100
    );

    const swapSummary =
      grams > 0 && portionMacros.calories > 0
        ? `${Math.round(grams)}g cobrem ~${portionPctOfMeal}% de ${slot.name} (${targetCalories} kcal) · use ~${equivalentGrams}g para empatar 1:1`
        : `Para igualar ${slot.name} (${targetCalories} kcal), use ~${equivalentGrams}g de ${food.name}`;

    suggestions.push({
      slotId: slot.id,
      slotName: slot.name,
      optionTitle: primaryOption.title,
      targetCalories,
      equivalentGrams,
      portionPctOfMeal,
      swapSummary,
    });
  }

  // Prefer slots closest to the user's chosen portion kcal
  return suggestions
    .sort(
      (a, b) =>
        Math.abs(a.targetCalories - portionMacros.calories) -
        Math.abs(b.targetCalories - portionMacros.calories)
    )
    .slice(0, 4);
}

export function readCustomFoods(): FoodCatalogItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_FOODS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is FoodCatalogItem =>
        Boolean(item) &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        typeof item.kcalPer100g === "number"
    );
  } catch {
    return [];
  }
}

export function saveCustomFood(food: FoodCatalogItem): FoodCatalogItem[] {
  const existing = readCustomFoods().filter((f) => f.id !== food.id);
  const next = [food, ...existing].slice(0, 30);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(CUSTOM_FOODS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage failures in private browsing
    }
  }
  return next;
}

