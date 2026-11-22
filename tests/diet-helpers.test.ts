import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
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
        title: "Pão com ovos mexidos",
        items: ["2 ovos", "2 fatias de pão"],
        estCalories: 380,
        estProteinG: 20,
        estCarbsG: 35,
        estFatG: 14,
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
        title: "Frango grelhado com arroz",
        items: ["150g peito de frango", "120g arroz"],
        estCalories: 520,
        estProteinG: 42,
        estCarbsG: 50,
        estFatG: 12,
      },
    ],
  },
  {
    id: "slot-jantar",
    name: "Jantar",
    timeHint: "20:00",
    sortOrder: 2,
    dailyLimit: 1,
    options: [
      {
        id: "opt-3",
        title: "Patinho moído com legumes",
        items: ["150g patinho", "Legumes assados"],
        estCalories: 460,
        estProteinG: 38,
        estCarbsG: 28,
        estFatG: 16,
      },
    ],
  },
];

describe("Diet schedule & recipe visual helpers", () => {
  it("resolves next meal based on time of day and already logged meals", () => {
    const morning = resolveNextMealSlot(SAMPLE_SLOTS, [], 8.5);
    expect(morning.currentOrNextSlot?.id).toBe("slot-cafe");
    expect(morning.allDone).toBe(false);

    const breakfastLogged: MealLogItem[] = [
      {
        id: "log-1",
        slotId: "slot-cafe",
        optionId: "opt-1",
        customTitle: "Pão com ovos mexidos",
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
      { ...breakfastLogged[0], id: "log-3", slotId: "slot-jantar" },
    ];
    const done = resolveNextMealSlot(SAMPLE_SLOTS, allLogged, 21.0);
    expect(done.allDone).toBe(true);
    expect(done.currentOrNextSlot).toBeNull();
  });

  it("maps recipe categories to existing local WebP and AVIF assets under public/recipes", () => {
    const cases = [
      { slot: "Café da Manhã", title: "Omelete com pão", expected: "cafe-manha" },
      { slot: "Almoço", title: "Frango com arroz", expected: "frango-arroz" },
      { slot: "Jantar", title: "Patinho com batata", expected: "carne-legumes" },
      { slot: "Lanche", title: "Iogurte com morango e aveia", expected: "lanche-iogurte" },
      { slot: "Pós-treino", title: "Shake de Whey", expected: "shake-whey" },
      { slot: "Livre", title: "Hambúrguer artesanal", expected: "refeicao-livre" },
    ];

    for (const c of cases) {
      const visual = resolveRecipeVisual(c.slot, { title: c.title, items: [] });
      expect(visual.slug).toBe(c.expected);
      expect(fs.existsSync(path.join(process.cwd(), "public", visual.webp))).toBe(true);
      expect(fs.existsSync(path.join(process.cwd(), "public", visual.avif))).toBe(true);
    }
  });
});

