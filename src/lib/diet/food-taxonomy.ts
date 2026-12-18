/** Allowed `foods.category` values; must match `foods_category_check` in `sql/`. */
export const FOOD_CATEGORIES = [
  "Frutas",
  "Verduras e legumes",
  "Carboidratos",
  "Proteínas",
  "Laticínios",
  "Gorduras",
  "Bebidas",
  "Doces",
  "Industrializados",
  "Pratos prontos",
  "Suplementos",
  "Personalizado",
] as const;

export type FoodCategory = (typeof FOOD_CATEGORIES)[number];

/** Allowed `foods.source` values; must match `foods_source_check` in `sql/`. */
export const FOOD_SOURCES = [
  "seed",
  "taco",
  "ibge",
  "openfoodfacts",
  "photo_scan",
  "manual",
  "ai_estimate",
] as const;

export type FoodSource = (typeof FOOD_SOURCES)[number];
