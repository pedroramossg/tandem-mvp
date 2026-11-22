import { computeOptionMacros } from "@/lib/diet/macro-analyzer";
import {
  parsedDietPlanSchema,
  parsedWorkoutRoutineSchema,
  type ParsedDietPlan,
  type ParsedMealOption,
  type ParsedMealSlot,
  type ParsedWorkoutDay,
  type ParsedWorkoutExercise,
  type ParsedWorkoutRoutine,
} from "./schemas";

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
const BULLET_PREFIX_RE = /^(?:[•◦▪▸\-–—+]|\d+[.)])\s+|^(\*)\s+/;

const KNOWN_SLOT_RE =
  /^(cafe da manha|desjejum|lanche da manha|colacao|almoco|lanche da tarde|cafe da tarde|lanche|jantar|janta|ceia|pre[- ]?treino|pos[- ]?treino|refeicao\s*\d+)$/;

const FREE_SECTION_RE =
  /^(ta liberado|liberado|regras?|observacoes|observacao|extras?|dicas|lembretes|hidratacao|agua|refeicao livre|refeicoes livres|livre)$/;

const PT_NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  nenhum: 0,
  nenhuma: 0,
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
};

const WEEKDAYS: Array<{
  dayOfWeek: number;
  label: string;
  pattern: string;
  aliases: string[];
}> = [
  {
    dayOfWeek: 0,
    label: "Domingo",
    pattern: "domingo|dom",
    aliases: ["domingo", "dom"],
  },
  {
    dayOfWeek: 1,
    label: "Segunda",
    pattern: "segunda(?:[\\s-]+feira)?|seg",
    aliases: ["segunda-feira", "segunda feira", "segunda", "seg"],
  },
  {
    dayOfWeek: 2,
    label: "Terça",
    pattern: "ter[cç]a(?:[\\s-]+feira)?|ter",
    aliases: ["terca-feira", "terca feira", "terca", "ter"],
  },
  {
    dayOfWeek: 3,
    label: "Quarta",
    pattern: "quarta(?:[\\s-]+feira)?|qua",
    aliases: ["quarta-feira", "quarta feira", "quarta", "qua"],
  },
  {
    dayOfWeek: 4,
    label: "Quinta",
    pattern: "quinta(?:[\\s-]+feira)?|qui",
    aliases: ["quinta-feira", "quinta feira", "quinta", "qui"],
  },
  {
    dayOfWeek: 5,
    label: "Sexta",
    pattern: "sexta(?:[\\s-]+feira)?|sex",
    aliases: ["sexta-feira", "sexta feira", "sexta", "sex"],
  },
  {
    dayOfWeek: 6,
    label: "Sábado",
    pattern: "s[aá]bado|s[aá]b",
    aliases: ["sabado", "sab"],
  },
];

const MUSCLE_KEYWORDS: Array<[RegExp, string]> = [
  [/\b(supino|crucifixo|crossover|peck|peitoral|flex[aã]o de bra[cç]o)\b/i, "peito"],
  [/\b(puxada|remada|barra fixa|pulldown|serrote|dorsal|costas)\b/i, "costas"],
  [
    /\b(agachamento|leg press|extensora|flexora|stiff|afundo|b[uú]lgaro|hack|adutora|abdutora|eleva[cç][aã]o p[eé]lvica)\b/i,
    "pernas",
  ],
  [/\b(eleva[cç][aã]o lateral|eleva[cç][aã]o frontal|desenvolvimento|militar|face pull|arnold|ombro)\b/i, "ombro"],
  [/\b(rosca|b[ií]ceps|martelo|scott)\b/i, "bíceps"],
  [/\b(tr[ií]ceps|testa|franc[eê]s|pulley corda|mergulho)\b/i, "tríceps"],
  [/\b(panturrilha|g[eê]meos|s[oó]leo)\b/i, "panturrilha"],
  [/\b(abdominal|prancha|infra|obl[ií]quo)\b/i, "abdômen"],
];

function foldAscii(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function normalizeInlineText(text: string): string {
  return text
    .replace(ZERO_WIDTH_RE, "")
    .replace(/\bdbb(?=[A-Za-zÀ-ÿ0-9])/g, "")
    .replace(/\*([^*\n]+?)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function capitalizeFirst(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

interface ParsedHeading {
  text: string;
  markdownLevel: number; // 0 = WhatsApp/plain, 1..4 = Markdown #..####
}

function parseHeadingLine(rawLine: string): ParsedHeading | null {
  const line = rawLine.trim();
  if (!line || BULLET_PREFIX_RE.test(line)) {
    return null;
  }

  const mdMatch = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
  if (mdMatch) {
    const cleaned = mdMatch[2].replace(/^\*+|\*+$/g, "").trim();
    return cleaned ? { text: cleaned, markdownLevel: mdMatch[1].length } : null;
  }

  // Standalone WhatsApp (*Title*) or Markdown (**Title**) line with no trailing prose
  const boldMatch = line.match(/^\*{1,2}([^*\n]+?)\*{1,2}:?\s*$/);
  if (boldMatch) {
    const cleaned = boldMatch[1].trim();
    return cleaned ? { text: cleaned, markdownLevel: 0 } : null;
  }

  // Plain label ending with ':' (e.g. "Almoço:")
  const colonMatch = line.match(/^([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s()/-]{1,60}):\s*$/);
  if (colonMatch) {
    return { text: colonMatch[1].trim(), markdownLevel: 0 };
  }

  return null;
}

function stripParentheticalsForClassify(text: string): string {
  return foldAscii(text.replace(/\([^)]*\)/g, ""))
    .replace(/[:\-–—]+$/, "")
    .trim();
}

function extractSlotMetadata(rawHeading: string): {
  name: string;
  timeHint: string | null;
  dailyLimit: number;
} {
  let dailyLimit = 1;
  let timeHint: string | null = null;

  const cleanedName = rawHeading
    .replace(/\(([^)]+)\)/g, (_full, innerRaw: string) => {
      const inner = innerRaw.trim();
      const limitMatch = inner.match(
        /^(\d+)\s*(?:x|vez(?:es)?)?\s*(?:por\s*dia|\/\s*dia|ao\s*dia)$/i
      );
      if (limitMatch) {
        const n = Number.parseInt(limitMatch[1], 10);
        if (Number.isFinite(n) && n >= 1 && n <= 10) {
          dailyLimit = n;
        }
        return "";
      }

      if (
        /\d{1,2}\s*[:h]\s*\d{0,2}|treino|manh[aã]|tarde|noite|acordar|dormir/i.test(
          inner
        )
      ) {
        if (!timeHint) {
          timeHint = normalizeInlineText(inner);
        }
        return "";
      }

      return `(${inner})`;
    })
    .replace(/\s+/g, " ")
    .replace(/[:\-–—]+$/, "")
    .trim();

  return {
    name: normalizeInlineText(cleanedName) || normalizeInlineText(rawHeading),
    timeHint,
    dailyLimit,
  };
}

function extractWaterGoalMl(text: string): number {
  const lines = text.split("\n");
  for (const rawLine of lines) {
    const folded = foldAscii(rawLine);
    const hasWaterContext =
      folded.includes("agua") ||
      folded.includes("hidrat") ||
      folded.includes("litro") ||
      /\bmeta\b.*\b\d+(?:[.,]\d+)?\s*(?:l|ml)\b/.test(folded);

    if (!hasWaterContext) {
      continue;
    }

    const literMatch = folded.match(/(\d+(?:[.,]\d+)?)\s*(?:l\b|litros?\b)/);
    if (literMatch) {
      const liters = Number.parseFloat(literMatch[1].replace(",", "."));
      if (Number.isFinite(liters) && liters >= 0.25 && liters <= 10) {
        return Math.round(liters * 1000);
      }
    }

    const mlMatch = folded.match(/(\d{3,5})\s*ml\b/);
    if (mlMatch) {
      const ml = Number.parseInt(mlMatch[1], 10);
      if (Number.isFinite(ml) && ml >= 250 && ml <= 10_000) {
        return ml;
      }
    }
  }
  return 2000;
}

function extractWeeklyFreeMealsLimit(text: string): number {
  const lines = text.split("\n");
  for (const rawLine of lines) {
    const folded = foldAscii(rawLine);
    if (
      !folded.includes("livre") &&
      !folded.includes("liberado") &&
      !folded.includes("lixo")
    ) {
      continue;
    }
    if (!folded.includes("semana") && !folded.includes("semanal")) {
      continue;
    }

    if (/\b(?:sem|zero|nenhuma?)\b/.test(folded)) {
      return 0;
    }

    const digitMatch = folded.match(
      /(\d+)\s*(?:x\b|vez(?:es)?\b|refei[cç][aã]o|refei[cç][oõ]es)?\s*(?:100%\s*)?(?:livres?|na\s+semana|por\s+semana)/
    );
    if (digitMatch) {
      const n = Number.parseInt(digitMatch[1], 10);
      if (Number.isFinite(n) && n >= 0 && n <= 14) {
        return n;
      }
    }

    for (const [word, value] of Object.entries(PT_NUMBER_WORDS)) {
      const wordRe = new RegExp(`\\b${word}\\b`);
      if (wordRe.test(folded)) {
        return value;
      }
    }
  }
  return 1;
}

function extractDailyKcalTarget(text: string): number | null {
  const match = foldAscii(text).match(
    /(?:meta|objetivo|alvo|total)?[^\n]{0,20}\b(\d{3,4})\s*kcal\b/
  );
  if (!match) return null;
  const kcal = Number.parseInt(match[1], 10);
  if (Number.isFinite(kcal) && kcal >= 500 && kcal <= 10_000) {
    return kcal;
  }
  return null;
}

function isNextContentHeading(lines: string[], startIndex: number): boolean {
  for (let j = startIndex + 1; j < lines.length; j += 1) {
    const next = lines[j].trim();
    if (!next) continue;
    return parseHeadingLine(next) !== null;
  }
  return false;
}

/**
 * Deterministically parses WhatsApp/Markdown PT-BR diet plans (such as `Formato-dieta-exemplo.md`)
 * into a schema-validated `ParsedDietPlan` without requiring AI network access.
 */
export function parseDietDeterministic(rawText: string): ParsedDietPlan {
  const normalizedRaw = rawText
    .replace(ZERO_WIDTH_RE, "")
    .replace(/\r\n?/g, "\n")
    .trim();

  if (!normalizedRaw) {
    throw new Error("Diet text cannot be empty");
  }

  const lines = normalizedRaw.split("\n");
  const slots: ParsedMealSlot[] = [];
  const freeMealNotes: string[] = [];
  const looseItems: string[] = [];

  let currentSlot: ParsedMealSlot | null = null;
  let currentOption: ParsedMealOption | null = null;
  let inFreeSection = false;

  const ensureCurrentOption = (): ParsedMealOption => {
    if (!currentSlot) {
      currentSlot = {
        name: "Refeição 1",
        timeHint: null,
        dailyLimit: 1,
        options: [],
      };
      slots.push(currentSlot);
    }
    if (!currentOption) {
      currentOption = {
        title: `Opção ${currentSlot.options.length + 1}`,
        items: [],
        estCalories: null,
        estProteinG: null,
        estCarbsG: null,
        estFatG: null,
      };
      currentSlot.options.push(currentOption);
    }
    return currentOption;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    const heading = parseHeadingLine(trimmed);
    if (heading) {
      const baseKey = stripParentheticalsForClassify(heading.text);

      if (FREE_SECTION_RE.test(baseKey)) {
        inFreeSection = true;
        currentSlot = null;
        currentOption = null;
        continue;
      }

      const isSlot =
        heading.markdownLevel === 1 ||
        heading.markdownLevel === 2 ||
        KNOWN_SLOT_RE.test(baseKey) ||
        (heading.markdownLevel === 0 &&
          (!currentSlot || isNextContentHeading(lines, i)));

      if (isSlot) {
        inFreeSection = false;
        const meta = extractSlotMetadata(heading.text);
        currentSlot = {
          name: meta.name,
          timeHint: meta.timeHint,
          dailyLimit: meta.dailyLimit,
          options: [],
        };
        slots.push(currentSlot);
        currentOption = null;
      } else {
        inFreeSection = false;
        if (!currentSlot) {
          currentSlot = {
            name: "Refeição 1",
            timeHint: null,
            dailyLimit: 1,
            options: [],
          };
          slots.push(currentSlot);
        }
        currentOption = {
          title: normalizeInlineText(heading.text),
          items: [],
          estCalories: null,
          estProteinG: null,
          estCarbsG: null,
          estFatG: null,
        };
        currentSlot.options.push(currentOption);
      }
      continue;
    }

    const itemText = normalizeInlineText(trimmed.replace(BULLET_PREFIX_RE, ""));
    if (!itemText) continue;

    if (inFreeSection) {
      const foldedItem = foldAscii(itemText);
      const isPureWaterLine =
        foldedItem.startsWith("agua:") ||
        /^meta de \d+(?:[.,]\d+)?\s*(?:l|litros?|ml)\b/.test(foldedItem);
      if (!isPureWaterLine) {
        freeMealNotes.push(itemText.slice(0, 300));
      }
      continue;
    }

    if (currentSlot) {
      ensureCurrentOption().items.push(itemText.slice(0, 500));
    } else {
      looseItems.push(itemText.slice(0, 500));
    }
  }

  for (const slot of slots) {
    slot.options = slot.options.filter((opt) => opt.items.length > 0);
  }

  const nonEmptySlots = slots.filter((slot) => slot.options.length > 0);
  const finalSlots: ParsedMealSlot[] =
    nonEmptySlots.length > 0
      ? nonEmptySlots
      : [
          {
            name: "Refeição 1",
            timeHint: null,
            dailyLimit: 1,
            options: [
              {
                title: "Opção 1",
                items:
                  looseItems.length > 0
                    ? looseItems.slice(0, 40)
                    : [normalizeInlineText(normalizedRaw).slice(0, 500)],
                estCalories: null,
                estProteinG: null,
                estCarbsG: null,
                estFatG: null,
              },
            ],
          },
        ];

  const boundedSlots = finalSlots.slice(0, 12);
  for (const slot of boundedSlots) {
    for (const option of slot.options) {
      if (option.estCalories === null) {
        const computed = computeOptionMacros(option);
        if (computed && computed.calories > 0) {
          option.estCalories = Math.min(
            10_000,
            Math.max(0, Math.round(computed.calories))
          );
          option.estProteinG =
            option.estProteinG ??
            Math.min(1_000, Math.max(0, Math.round(computed.proteinG)));
          option.estCarbsG =
            option.estCarbsG ??
            Math.min(1_000, Math.max(0, Math.round(computed.carbsG)));
          option.estFatG =
            option.estFatG ??
            Math.min(1_000, Math.max(0, Math.round(computed.fatG)));
        }
      }
    }
  }

  return parsedDietPlanSchema.parse({
    slots: boundedSlots,
    dailyWaterGoalMl: extractWaterGoalMl(normalizedRaw),
    dailyKcalTarget: extractDailyKcalTarget(normalizedRaw),
    weeklyFreeMealsLimit: extractWeeklyFreeMealsLimit(normalizedRaw),
    freeMealNotes: freeMealNotes.slice(0, 20),
  });
}

function matchWeekdayPrefix(line: string): {
  dayOfWeek: number;
  canonicalDay: string;
  remainder: string;
} | null {
  if (BULLET_PREFIX_RE.test(line)) return null;
  const cleaned = line
    .normalize("NFC")
    .replace(/^#{1,4}\s+/, "")
    .replace(/^\*{1,2}([^*]+)\*{1,2}/, "$1")
    .trim();

  for (const wd of WEEKDAYS) {
    const re = new RegExp(
      `^(?:${wd.pattern})(?:\\s*[:\\-–—]\\s*(.*)|\\s*$)`,
      "i"
    );
    const m = cleaned.match(re);
    if (m) {
      return {
        dayOfWeek: wd.dayOfWeek,
        canonicalDay: wd.label,
        remainder: (m[1] ?? "").trim(),
      };
    }
  }

  return null;
}

function matchGenericWorkoutDayHeader(line: string): {
  label: string;
  remainder: string;
} | null {
  if (BULLET_PREFIX_RE.test(line)) return null;
  const cleaned = line
    .replace(/^#{1,4}\s+/, "")
    .replace(/^\*{1,2}([^*]+)\*{1,2}/, "$1")
    .trim();

  const match = cleaned.match(
    /^(treino\s+(?:[a-f]|\d+)|dia\s+\d+)(?:\s*[:\-–—]\s*(.*)|\s*$)/i
  );
  if (!match) return null;
  return {
    label: normalizeInlineText(match[1]),
    remainder: normalizeInlineText(match[2] ?? ""),
  };
}

function inferMuscleGroup(text: string): string | null {
  for (const [pattern, group] of MUSCLE_KEYWORDS) {
    if (pattern.test(text)) {
      return group;
    }
  }
  return null;
}

function extractOpenSlotsFromClause(clause: string): ParsedWorkoutExercise[] {
  const trimmed = normalizeInlineText(clause).replace(/[.;]+$/, "").trim();
  if (!trimmed) return [];

  const numberedMatch = trimmed.match(
    /^(?:mais\s+)?(\d+)\s*(?:exerc[ií]cios?(?:\s+livres?)?\s+)?(?:de|para|pra)\s+([A-Za-zÀ-ÿ0-9\s/-]{2,40})$/i
  );
  if (numberedMatch) {
    const count = Math.min(6, Math.max(1, Number.parseInt(numberedMatch[1], 10)));
    const muscleGroup = numberedMatch[2].trim().toLowerCase();
    const out: ParsedWorkoutExercise[] = [];
    for (let k = 1; k <= count; k += 1) {
      out.push({
        name:
          count > 1
            ? `Exercício ${k} de ${capitalizeFirst(muscleGroup)}`
            : `Exercício de ${capitalizeFirst(muscleGroup)}`,
        muscleGroup,
        targetSets: 3,
        targetReps: "8-12",
        restSeconds: 90,
        isOpenSlot: true,
        notes: null,
      });
    }
    return out;
  }

  const freeMatch = trimmed.match(
    /^(?:exerc[ií]cio\s+)?livre\s+(?:de|para|pra)\s+([A-Za-zÀ-ÿ0-9\s/-]{2,40})$/i
  );
  if (freeMatch) {
    const muscleGroup = freeMatch[1].trim().toLowerCase();
    return [
      {
        name: `Exercício de ${capitalizeFirst(muscleGroup)}`,
        muscleGroup,
        targetSets: 3,
        targetReps: "8-12",
        restSeconds: 90,
        isOpenSlot: true,
        notes: null,
      },
    ];
  }

  return [];
}

function parseOpenSlotSegments(text: string): ParsedWorkoutExercise[] {
  const parts = text
    .split(/[,;]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const collected: ParsedWorkoutExercise[] = [];
  for (const part of parts) {
    const subParts = part.split(/\s+e\s+(?=\d+\s*(?:exerc[ií]cios?\s+)?(?:de|para|pra)\b)/i);
    for (const sub of subParts) {
      const slots = extractOpenSlotsFromClause(sub);
      collected.push(...slots);
    }
  }
  return collected;
}

function extractFocusMusclesFromLabel(label: string): string[] {
  const parts = label
    .split(/[,+/&]|\be\b/i)
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p.length >= 2 && !/^\d+$/.test(p));
  return Array.from(new Set(parts));
}

function parseExplicitExerciseLine(
  rawLine: string,
  dayFocusMuscles: string[]
): ParsedWorkoutExercise | null {
  let cleaned = normalizeInlineText(rawLine.replace(BULLET_PREFIX_RE, ""));
  if (!cleaned) return null;

  let restSeconds = 90;
  cleaned = cleaned
    .replace(
      /\((\d{1,3})\s*(?:s|seg|segundos)\s*(?:de\s*)?(?:descanso|pausa|rest)?\)/gi,
      (_m, secs: string) => {
        const parsed = Number.parseInt(secs, 10);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 600) {
          restSeconds = parsed;
        }
        return "";
      }
    )
    .replace(
      /(?:[-–—,|]\s*)?(\d{1,3})\s*(?:s|seg|segundos)\s*(?:de\s*)?(?:descanso|pausa|rest)\b/gi,
      (_m, secs: string) => {
        const parsed = Number.parseInt(secs, 10);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 600) {
          restSeconds = parsed;
        }
        return "";
      }
    )
    .trim();

  let targetSets = 3;
  let targetReps = "8-12";

  const xMatch = cleaned.match(
    /(?:[-–—,:]\s*)?(\d{1,2})\s*[xX×]\s*(\d+(?:\s*[-–a]\s*\d+)?(?:\s*(?:s|seg|reps?|cada))?)\b/
  );
  if (xMatch) {
    const sets = Number.parseInt(xMatch[1], 10);
    if (Number.isFinite(sets) && sets >= 1 && sets <= 20) {
      targetSets = sets;
    }
    targetReps = xMatch[2]
      .replace(/\s*[-–a]\s*/g, "-")
      .replace(/\s+/g, " ")
      .trim();
    cleaned = cleaned.replace(xMatch[0], "").trim();
  } else {
    const seriesMatch = cleaned.match(
      /(?:[-–—,:]\s*)?(\d{1,2})\s*s[ée]ries?\s*(?:de\s*)?(\d+(?:\s*[-–a]\s*\d+)?)/i
    );
    if (seriesMatch) {
      const sets = Number.parseInt(seriesMatch[1], 10);
      if (Number.isFinite(sets) && sets >= 1 && sets <= 20) {
        targetSets = sets;
      }
      targetReps = seriesMatch[2].replace(/\s*[-–a]\s*/g, "-").trim();
      cleaned = cleaned.replace(seriesMatch[0], "").trim();
    }
  }

  const name = cleaned.replace(/[-–—,:;\s]+$/, "").trim();
  if (!name) return null;

  const muscleGroup =
    inferMuscleGroup(name) ??
    (dayFocusMuscles.length === 1 ? dayFocusMuscles[0] : null);

  return {
    name: name.slice(0, 120),
    muscleGroup,
    targetSets,
    targetReps: targetReps.slice(0, 40),
    restSeconds,
    isOpenSlot: false,
    notes: null,
  };
}

interface PendingMirror {
  dayIndex: number;
  remainderFolded: string;
}

interface WorkingWorkoutDay {
  day: ParsedWorkoutDay;
  canonicalToken: string;
  isRestCandidate: boolean;
}

/**
 * Deterministically parses PT-BR strength workout splits (weekday labels, explicit sets/reps,
 * open muscle slots, and mirrored days) into a schema-validated `ParsedWorkoutRoutine`.
 */
export function parseWorkoutDeterministic(
  rawText: string
): ParsedWorkoutRoutine {
  const normalizedRaw = rawText
    .replace(ZERO_WIDTH_RE, "")
    .replace(/\r\n?/g, "\n")
    .trim();

  if (!normalizedRaw) {
    throw new Error("Workout text cannot be empty");
  }

  const lines = normalizedRaw.split("\n");
  let routineName = "Minha Rotina";
  const workingDays: WorkingWorkoutDay[] = [];
  const pendingMirrors: PendingMirror[] = [];
  const looseExercises: ParsedWorkoutExercise[] = [];

  let currentWorkingDay: WorkingWorkoutDay | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    const weekdayMatch = matchWeekdayPrefix(trimmed);
    const genericMatch = weekdayMatch
      ? null
      : matchGenericWorkoutDayHeader(trimmed);

    if (weekdayMatch || genericMatch) {
      const dayOfWeek = weekdayMatch ? weekdayMatch.dayOfWeek : null;
      const baseLabel = weekdayMatch
        ? weekdayMatch.canonicalDay
        : (genericMatch?.label ?? "Treino");
      const remainder = weekdayMatch
        ? weekdayMatch.remainder
        : (genericMatch?.remainder ?? "");
      const remainderFolded = foldAscii(remainder);

      const isRestCandidate =
        /^(descanso|off|folga|rest|recuperacao)\b/.test(remainderFolded);

      const isMirror =
        /\b(?:repetir|igual|mesmo(?:\s+treino)?|espelhar|copiar)\b/.test(
          remainderFolded
        );

      const inlineOpenSlots =
        !isMirror && !isRestCandidate && remainder
          ? parseOpenSlotSegments(remainder)
          : [];

      const hasInlineExplicitSets =
        !isMirror &&
        !isRestCandidate &&
        inlineOpenSlots.length === 0 &&
        remainder.length > 0 &&
        /(?:\d{1,2}\s*[xX×]\s*\d+|\d{1,2}\s*s[ée]ries?\b)/i.test(remainder);

      const inlineExplicitExercises = hasInlineExplicitSets
        ? remainder
            .split(/[,;]+/)
            .map((seg) => parseExplicitExerciseLine(seg, []))
            .filter((ex): ex is ParsedWorkoutExercise => ex !== null)
        : [];

      const initialExercises =
        inlineOpenSlots.length > 0 ? inlineOpenSlots : inlineExplicitExercises;

      const focusMuscles =
        initialExercises.length > 0
          ? Array.from(
              new Set(
                initialExercises
                  .map((e) => e.muscleGroup)
                  .filter((m): m is string => Boolean(m))
              )
            )
          : !isMirror && !isRestCandidate && remainder
            ? extractFocusMusclesFromLabel(remainder)
            : [];

      const fullLabel = remainder
        ? `${baseLabel}: ${normalizeInlineText(remainder)}`
        : baseLabel;

      const entry: WorkingWorkoutDay = {
        day: {
          dayOfWeek,
          label: fullLabel.slice(0, 120),
          focusMuscles,
          mirrorsDayIndex: null,
          exercises: initialExercises,
        },
        canonicalToken: foldAscii(baseLabel),
        isRestCandidate,
      };

      workingDays.push(entry);
      currentWorkingDay = entry;

      if (isMirror) {
        pendingMirrors.push({
          dayIndex: workingDays.length - 1,
          remainderFolded,
        });
      }
      continue;
    }

    // Non-header line: check if it's an optional routine title before any day starts
    if (!currentWorkingDay && !BULLET_PREFIX_RE.test(trimmed)) {
      const openCheck = parseOpenSlotSegments(trimmed);
      const hasSetsPattern = /\d+\s*[xX×]\s*\d+/.test(trimmed);
      if (openCheck.length === 0 && !hasSetsPattern) {
        const candidateTitle = normalizeInlineText(
          trimmed.replace(/^#{1,4}\s+/, "").replace(/:$/, "")
        );
        if (candidateTitle && candidateTitle.length <= 120) {
          routineName = candidateTitle;
          continue;
        }
      }
    }

    const bulletOpenSlots = parseOpenSlotSegments(
      trimmed.replace(BULLET_PREFIX_RE, "")
    );
    const parsedExercises: ParsedWorkoutExercise[] =
      bulletOpenSlots.length > 0
        ? bulletOpenSlots
        : (() => {
            const ex = parseExplicitExerciseLine(
              trimmed,
              currentWorkingDay?.day.focusMuscles ?? []
            );
            return ex ? [ex] : [];
          })();

    if (currentWorkingDay) {
      currentWorkingDay.day.exercises.push(...parsedExercises);
      currentWorkingDay.isRestCandidate = false;
    } else {
      looseExercises.push(...parsedExercises);
    }
  }

  // Filter out pure rest days while tracking original index mapping for mirrors
  const keptIndices = new Map<number, number>();
  const finalDays: ParsedWorkoutDay[] = [];
  for (let i = 0; i < workingDays.length; i += 1) {
    const entry = workingDays[i];
    if (entry.isRestCandidate && entry.day.exercises.length === 0) {
      continue;
    }
    keptIndices.set(i, finalDays.length);
    finalDays.push(entry.day);
  }

  // Resolve mirrorsDayIndex safely against kept days
  for (const pending of pendingMirrors) {
    const mappedSelf = keptIndices.get(pending.dayIndex);
    if (mappedSelf === undefined) continue;

    let targetIndex: number | null = null;
    for (let j = 0; j < workingDays.length; j += 1) {
      if (j === pending.dayIndex) continue;
      const mappedTarget = keptIndices.get(j);
      if (mappedTarget === undefined) continue;

      const candidate = workingDays[j];
      const tokenMatch =
        candidate.canonicalToken &&
        new RegExp(`\\b${candidate.canonicalToken}\\b`).test(
          pending.remainderFolded
        );

      const aliasMatch =
        candidate.day.dayOfWeek !== null &&
        WEEKDAYS.find((w) => w.dayOfWeek === candidate.day.dayOfWeek)?.aliases.some(
          (alias) =>
            new RegExp(`\\b${alias}\\b`).test(pending.remainderFolded)
        );

      if (tokenMatch || aliasMatch) {
        targetIndex = mappedTarget;
        break;
      }
    }

    if (targetIndex !== null && targetIndex !== mappedSelf) {
      finalDays[mappedSelf].mirrorsDayIndex = targetIndex;
      if (finalDays[mappedSelf].focusMuscles.length === 0) {
        finalDays[mappedSelf].focusMuscles = [
          ...finalDays[targetIndex].focusMuscles,
        ];
      }
    }
  }

  if (finalDays.length === 0) {
    finalDays.push({
      dayOfWeek: null,
      label: "Treino A",
      focusMuscles: [],
      mirrorsDayIndex: null,
      exercises:
        looseExercises.length > 0
          ? looseExercises
          : [
              {
                name: normalizeInlineText(normalizedRaw).slice(0, 120),
                muscleGroup: null,
                targetSets: 3,
                targetReps: "8-12",
                restSeconds: 90,
                isOpenSlot: false,
                notes: null,
              },
            ],
    });
  }

  return parsedWorkoutRoutineSchema.parse({
    name: routineName,
    days: finalDays.slice(0, 14),
  });
}
