import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  computeOptionMacros,
  estimateIngredientMacros,
} from "../src/lib/diet/macro-analyzer";
import {
  resolveNextMealSlot,
  resolveRecipeVisual,
} from "../src/lib/diet/meal-helpers";
import type { MealLogItem, MealSlotItem } from "../src/lib/types/app";

const SAMPLE_SLOTS: MealSlotItem[] = [
  {
    id: "slot-cafe",
    name: "Café da Manhã",
    timeHint: "08:00",
    sortOrder: 0,
    dailyLimit: 1,
    options: [
      {
        id: "opt-1",
        title: "Pão com ovo",
        items: ["2 ovos mexidos", "1 pão francês"],
        estCalories: null,
        estProteinG: null,
        estCarbsG: null,
        estFatG: null,
      },
    ],
  },
  {
    id: "slot-almoco",
    name: "Almoço",
    timeHint: "12:30",
    sortOrder: 1,
    dailyLimit: 1,
    options: [
      {
        id: "opt-2",
        title: "Em casa",
        items: ["1 filé grande de peito de frango", "4 colheres de arroz"],
        estCalories: 520,
        estProteinG: 42,
        estCarbsG: 50,
        estFatG: 12,
      },
    ],
  },
];

describe("Diet schedule, distinct recipe visuals & TACO macro analyzer", () => {
  it("resolves next meal based on time of day and logged slots", () => {
    const morning = resolveNextMealSlot(SAMPLE_SLOTS, [], 8.5);
    expect(morning.currentOrNextSlot?.id).toBe("slot-cafe");
    expect(morning.allDone).toBe(false);

    const breakfastLogged: MealLogItem[] = [
      {
        id: "log-1",
        slotId: "slot-cafe",
        optionId: "opt-1",
        customTitle: "Pão com ovo",
        isFreeMeal: false,
        photoUrl: null,
        loggedDate: "2026-11-22",
        createdAt: "2026-11-22T11:00:00Z",
      },
    ];

    const midday = resolveNextMealSlot(SAMPLE_SLOTS, breakfastLogged, 13.0);
    expect(midday.currentOrNextSlot?.id).toBe("slot-almoco");
    expect(midday.scheduledHourLabel).toBe("12:30");

    const allLogged: MealLogItem[] = [
      ...breakfastLogged,
      { ...breakfastLogged[0], id: "log-2", slotId: "slot-almoco" },
    ];
    const done = resolveNextMealSlot(SAMPLE_SLOTS, allLogged, 21.0);
    expect(done.allDone).toBe(true);
    expect(done.currentOrNextSlot).toBeNull();
  });

  it("maps distinct recipes in Café da Manhã to unique AI food visuals without slot collision", () => {
    const paoOvo = resolveRecipeVisual("Café da Manhã", {
      title: "Pão com ovo",
      items: ["1 pão francês", "2 ovos mexidos", "1 xícara de café com leite"],
    });
    const rap10 = resolveRecipeVisual("Café da Manhã", {
      title: "Rap10 com carne",
      items: ["1 disco de Rap10 integral", "3 colheres de patinho moído", "1 xícara de café preto"],
    });
    const crepioca = resolveRecipeVisual("Café da Manhã", {
      title: "Crepioca doce",
      items: ["2 ovos inteiros", "2 colheres de goma de tapioca"],
    });

    expect(paoOvo.slug).toBe("pao-ovo");
    expect(rap10.slug).toBe("rap10-carne");
    expect(crepioca.slug).toBe("crepioca-doce");
    expect(new Set([paoOvo.slug, rap10.slug, crepioca.slug]).size).toBe(3);
  });

  it("ensures every recipe visual resolves to existing WebP and AVIF files", () => {
    const cases = [
      { slot: "Café da Manhã", title: "Pão com ovo", items: ["2 ovos"] },
      { slot: "Café da Manhã", title: "Rap10 com carne", items: ["1 Rap10"] },
      { slot: "Café da Manhã", title: "Crepioca doce", items: ["tapioca"] },
      { slot: "Lanche da Manhã", title: "Opção 1", items: ["1 pote de iogurte grego"] },
      { slot: "Lanche da Manhã", title: "Opção 2", items: ["1 yopro", "4 castanhas"] },
      { slot: "Lanche da Manhã", title: "Opção 3", items: ["1 Hydroprotein whey"] },
      { slot: "Almoço", title: "Em casa", items: ["frango", "arroz", "feijão"] },
      { slot: "Almoço", title: "RU", items: ["3 colheres de servir"] },
      { slot: "Lanche da Tarde", title: "Opção 1 (Sanduíche doce)", items: ["goiabada"] },
      { slot: "Lanche da Tarde", title: "Opção 2 (Wrap salgado)", items: ["Rap10", "frango"] },
      { slot: "Jantar", title: "Opção 1", items: ["macarrão", "molho de tomate"] },
      { slot: "Jantar", title: "Opção 2", items: ["purê de batata", "patinho"] },
      { slot: "Livre", title: "Hambúrguer", items: ["hambúrguer"] },
    ];

    for (const c of cases) {
      const visual = resolveRecipeVisual(c.slot, { title: c.title, items: c.items });
      expect(fs.existsSync(path.join(process.cwd(), "public", visual.webp))).toBe(true);
      expect(fs.existsSync(path.join(process.cwd(), "public", visual.avif))).toBe(true);
    }
  });

  it("calculates realistic macros from Portuguese ingredient lines when stored macros are null", () => {
    const rap10Macros = computeOptionMacros({
      title: "Rap10 com carne",
      items: [
        "1 disco de Rap10 integral",
        "3 colheres de sopa bem cheias de patinho moído ou carne desfiada",
        "1 fatia média de queijo mussarela ou minas",
        "1 colher de sopa de requeijão light ou creme de ricota",
        "1 xícara de café preto ou com leite",
      ],
      estCalories: null,
      estProteinG: null,
      estCarbsG: null,
      estFatG: null,
    });

    expect(rap10Macros).not.toBeNull();
    expect(rap10Macros!.fromIngredients).toBe(true);
    expect(rap10Macros!.calories).toBeGreaterThan(350);
    expect(rap10Macros!.proteinG).toBeGreaterThan(25);
    expect(rap10Macros!.carbsG).toBeGreaterThan(18);
    expect(rap10Macros!.fatG).toBeGreaterThan(10);

    const single = estimateIngredientMacros("2 ovos mexidos");
    expect(single?.calories).toBe(148);
    expect(single?.proteinG).toBe(13);
  });
});
