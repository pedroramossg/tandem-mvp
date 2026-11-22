import type { MealOptionItem } from "@/lib/types/app";

export interface ComputedOptionMacros {
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  fromIngredients: boolean;
}

interface FoodNutritionEntry {
  keywords: string[];
  /** Base macros for 1 standard Brazilian household portion unless weighted by grams/ml */
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  /** Grams or ml equivalent of 1 standard serving */
  servingGrams: number;
}

/**
 * TACO / IBGE-aligned Brazilian household portion estimates for fitness diets.
 */
const FOOD_DB: readonly FoodNutritionEntry[] = [
  {
    keywords: ["ovo mexido", "ovos mexidos", "ovo cozido", "ovos cozidos", "ovo inteiro", "ovos inteiros", "ovo", "ovos"],
    calories: 74,
    proteinG: 6.3,
    carbsG: 0.6,
    fatG: 5.0,
    servingGrams: 50,
  },
  {
    keywords: ["clara de ovo", "claras de ovo", "clara"],
    calories: 17,
    proteinG: 3.6,
    carbsG: 0.2,
    fatG: 0.1,
    servingGrams: 35,
  },
  {
    keywords: ["rap10 integral", "rap10", "rap 10"],
    calories: 132,
    proteinG: 3.8,
    carbsG: 21.0,
    fatG: 3.2,
    servingGrams: 40,
  },
  {
    keywords: ["pao frances", "pão francês"],
    calories: 135,
    proteinG: 4.2,
    carbsG: 28.0,
    fatG: 0.8,
    servingGrams: 50,
  },
  {
    keywords: ["pao de forma", "pão de forma", "pao integral", "pão integral", "fatia de pao", "fatias de pao"],
    calories: 65,
    proteinG: 2.3,
    carbsG: 12.2,
    fatG: 0.8,
    servingGrams: 25,
  },
  {
    keywords: ["goma de tapioca", "tapioca"],
    calories: 48,
    proteinG: 0,
    carbsG: 12.0,
    fatG: 0,
    servingGrams: 20,
  },
  {
    keywords: ["patinho moido", "patinho moído", "patinho", "carne moida", "carne moída", "carne desfiada", "bife", "carne", "alcatra", "file mignon"],
    calories: 56,
    proteinG: 8.4,
    carbsG: 0,
    fatG: 2.2,
    servingGrams: 30,
  },
  {
    keywords: ["peito de frango", "file de frango", "filé de frango", "frango grelhado", "frango desfiado", "frango"],
    calories: 48,
    proteinG: 9.2,
    carbsG: 0,
    fatG: 1.0,
    servingGrams: 30,
  },
  {
    keywords: ["salmao", "salmão", "tilapia", "tilápia", "atum", "peixe"],
    calories: 60,
    proteinG: 7.5,
    carbsG: 0,
    fatG: 3.0,
    servingGrams: 35,
  },
  {
    keywords: ["queijo mussarela", "mussarela", "muçarela", "queijo"],
    calories: 64,
    proteinG: 4.5,
    carbsG: 0.6,
    fatG: 4.8,
    servingGrams: 20,
  },
  {
    keywords: ["queijo minas frescal", "queijo minas", "minas frescal", "ricota"],
    calories: 50,
    proteinG: 3.8,
    carbsG: 0.7,
    fatG: 3.5,
    servingGrams: 25,
  },
  {
    keywords: ["requeijao light", "requeijão light", "creme de ricota"],
    calories: 42,
    proteinG: 2.1,
    carbsG: 1.2,
    fatG: 3.2,
    servingGrams: 25,
  },
  {
    keywords: ["requeijao", "requeijão", "cream cheese"],
    calories: 68,
    proteinG: 2.2,
    carbsG: 1.0,
    fatG: 6.2,
    servingGrams: 25,
  },
  {
    keywords: ["arroz integral", "arroz branco", "arroz"],
    calories: 34,
    proteinG: 0.7,
    carbsG: 7.4,
    fatG: 0.1,
    servingGrams: 25,
  },
  {
    keywords: ["feijao", "feijão"],
    calories: 76,
    proteinG: 4.8,
    carbsG: 13.6,
    fatG: 0.5,
    servingGrams: 85,
  },
  {
    keywords: ["macarrao", "macarrão", "espaguete", "penne"],
    calories: 56,
    proteinG: 1.9,
    carbsG: 11.4,
    fatG: 0.4,
    servingGrams: 40,
  },
  {
    keywords: ["pure de batata", "purê de batata", "batata doce", "batata assada", "batata"],
    calories: 38,
    proteinG: 0.8,
    carbsG: 8.2,
    fatG: 0.3,
    servingGrams: 40,
  },
  {
    keywords: ["molho branco"],
    calories: 44,
    proteinG: 1.4,
    carbsG: 3.2,
    fatG: 2.8,
    servingGrams: 30,
  },
  {
    keywords: ["molho de tomate"],
    calories: 24,
    proteinG: 0.9,
    carbsG: 4.2,
    fatG: 0.4,
    servingGrams: 60,
  },
  {
    keywords: ["iogurte grego zero", "iogurte grego", "iogurte natural", "iogurte"],
    calories: 85,
    proteinG: 7.5,
    carbsG: 8.5,
    fatG: 1.5,
    servingGrams: 100,
  },
  {
    keywords: ["yopro", "yo pro", "leite fermentado"],
    calories: 145,
    proteinG: 15.0,
    carbsG: 14.0,
    fatG: 2.5,
    servingGrams: 200,
  },
  {
    keywords: ["hydroprotein", "whey protein", "whey", "proteina do pedro", "proteína"],
    calories: 120,
    proteinG: 24.0,
    carbsG: 3.0,
    fatG: 1.5,
    servingGrams: 30,
  },
  {
    keywords: ["cafe com leite", "café com leite"],
    calories: 72,
    proteinG: 3.8,
    carbsG: 5.5,
    fatG: 3.6,
    servingGrams: 150,
  },
  {
    keywords: ["leite desnatado", "leite integral", "leite gelado", "leite"],
    calories: 105,
    proteinG: 6.2,
    carbsG: 9.6,
    fatG: 4.5,
    servingGrams: 200,
  },
  {
    keywords: ["cafe preto", "café preto", "cafe sem", "café sem"],
    calories: 4,
    proteinG: 0.1,
    carbsG: 0.6,
    fatG: 0,
    servingGrams: 100,
  },
  {
    keywords: ["doce de leite", "goiabada", "geleia", "geléia", "mel"],
    calories: 58,
    proteinG: 0.8,
    carbsG: 11.5,
    fatG: 1.0,
    servingGrams: 20,
  },
  {
    keywords: ["chocolate ao leite", "chocolate meio amargo", "chocolate"],
    calories: 54,
    proteinG: 0.7,
    carbsG: 5.5,
    fatG: 3.2,
    servingGrams: 10,
  },
  {
    keywords: ["cookie", "biscoito"],
    calories: 195,
    proteinG: 2.8,
    carbsG: 25.0,
    fatG: 9.5,
    servingGrams: 45,
  },
  {
    keywords: ["maca", "maçã", "banana", "morango", "morangos", "uvas", "uva", "fruta"],
    calories: 72,
    proteinG: 0.6,
    carbsG: 17.5,
    fatG: 0.3,
    servingGrams: 120,
  },
  {
    keywords: ["castanha", "castanhas", "amendoim", "nozes", "pasta de amendoim"],
    calories: 18,
    proteinG: 0.5,
    carbsG: 0.6,
    fatG: 1.6,
    servingGrams: 3,
  },
  {
    keywords: ["aveia", "granola", "chia"],
    calories: 62,
    proteinG: 2.2,
    carbsG: 10.5,
    fatG: 1.2,
    servingGrams: 18,
  },
  {
    keywords: ["azeite", "oleo", "óleo", "manteiga"],
    calories: 45,
    proteinG: 0,
    carbsG: 0,
    fatG: 5.0,
    servingGrams: 5,
  },
  {
    keywords: ["salada", "legumes", "brocolis", "brócolis", "alface", "tomate"],
    calories: 28,
    proteinG: 1.2,
    carbsG: 5.2,
    fatG: 0.2,
    servingGrams: 100,
  },
];

function foldText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function parseLeadingQuantity(line: string, entry: FoodNutritionEntry): number {
  const folded = foldText(line);

  // Explicit gram/ml weight (e.g. "150g frango" or "(200 ml)")
  const gramMatch = folded.match(/(\d+(?:[.,]\d+)?)\s*(g|gr|gramas|ml)\b/);
  if (gramMatch) {
    const qty = Number.parseFloat(gramMatch[1].replace(",", "."));
    if (Number.isFinite(qty) && qty > 0 && qty <= 2000) {
      return Math.max(0.25, qty / entry.servingGrams);
    }
  }

  // Range "4 a 5 colheres" -> midpoint 4.5
  const rangeMatch = folded.match(/(\d+)\s*a\s*(\d+)/);
  if (rangeMatch) {
    const a = Number.parseInt(rangeMatch[1], 10);
    const b = Number.parseInt(rangeMatch[2], 10);
    if (Number.isFinite(a) && Number.isFinite(b) && b >= a) {
      return Math.min(12, (a + b) / 2);
    }
  }

  // Heuristic for "1 filé grande" -> ~150g (5 * 30g base)
  if (/\b(?:file|filé|bife|peito)\b/.test(folded) && entry.servingGrams === 30) {
    const multMatch = folded.match(/^\s*(\d+)/);
    const count = multMatch ? Number.parseInt(multMatch[1], 10) : 1;
    const sizeFactor = folded.includes("grande") ? 5 : 4;
    return Math.min(12, count * sizeFactor);
  }

  // "porção completa servida" at RU -> ~4 * 30g base
  if (folded.includes("porcao completa") || folded.includes("porção completa")) {
    return 4;
  }

  const numMatch = folded.match(/(\d+(?:[.,]\d+)?)/);
  if (numMatch) {
    const n = Number.parseFloat(numMatch[1].replace(",", "."));
    if (Number.isFinite(n) && n > 0 && n <= 20) {
      return n;
    }
  }

  return 1;
}

/**
 * Estimates macros & calories for a single ingredient bullet string.
 */
export function estimateIngredientMacros(itemLine: string): {
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
} | null {
  // Handle "ou" alternatives by taking the primary (first) option before " ou "
  const primaryClause = foldText(itemLine).split(/\s+ou\s+/)[0] ?? foldText(itemLine);

  for (const entry of FOOD_DB) {
    const matched = entry.keywords.some((kw) => primaryClause.includes(foldText(kw)));
    if (!matched) continue;

    const factor = parseLeadingQuantity(primaryClause, entry);
    return {
      calories: Math.round(entry.calories * factor),
      proteinG: Math.round(entry.proteinG * factor),
      carbsG: Math.round(entry.carbsG * factor),
      fatG: Math.round(entry.fatG * factor),
    };
  }

  return null;
}

/**
 * Computes macros for a meal option: preserves persisted DB/AI estimates when available,
 * and otherwise calculates TACO-aligned macros dynamically from the ingredient bullets.
 */
export function computeOptionMacros(
  option: Pick<
    MealOptionItem,
    "title" | "items" | "estCalories" | "estProteinG" | "estCarbsG" | "estFatG"
  >
): ComputedOptionMacros | null {
  const hasStoredCalories =
    typeof option.estCalories === "number" && option.estCalories > 0;
  const hasAllStoredMacros =
    hasStoredCalories &&
    typeof option.estProteinG === "number" &&
    typeof option.estCarbsG === "number" &&
    typeof option.estFatG === "number";

  if (hasAllStoredMacros) {
    return {
      calories: option.estCalories!,
      proteinG: option.estProteinG!,
      carbsG: option.estCarbsG!,
      fatG: option.estFatG!,
      fromIngredients: false,
    };
  }

  let calories = 0;
  let proteinG = 0;
  let carbsG = 0;
  let fatG = 0;
  let matchedCount = 0;

  for (const item of option.items) {
    const est = estimateIngredientMacros(item);
    if (est) {
      calories += est.calories;
      proteinG += est.proteinG;
      carbsG += est.carbsG;
      fatG += est.fatG;
      matchedCount += 1;
    }
  }

  if (matchedCount === 0 && !hasStoredCalories) {
    // Fallback title match if bullets were empty/unrecognized
    const titleEst = estimateIngredientMacros(option.title);
    if (!titleEst) return null;
    return {
      calories: titleEst.calories,
      proteinG: titleEst.proteinG,
      carbsG: titleEst.carbsG,
      fatG: titleEst.fatG,
      fromIngredients: true,
    };
  }

  const finalCalories = hasStoredCalories ? option.estCalories! : calories;
  return {
    calories: finalCalories,
    proteinG:
      typeof option.estProteinG === "number" ? option.estProteinG : proteinG,
    carbsG: typeof option.estCarbsG === "number" ? option.estCarbsG : carbsG,
    fatG: typeof option.estFatG === "number" ? option.estFatG : fatG,
    fromIngredients: true,
  };
}

