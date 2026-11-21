export const MUSCLE_GROUPS = [
  "peito",
  "costas",
  "ombro",
  "bíceps",
  "tríceps",
  "antebraço",
  "quadríceps",
  "posterior",
  "glúteos",
  "panturrilha",
  "abdômen",
] as const;

export type MuscleGroup = (typeof MUSCLE_GROUPS)[number];

export interface ExerciseCatalogItem {
  id: string;
  name: string;
  muscleGroup: MuscleGroup;
  equipment: "barra" | "halteres" | "máquina" | "polia" | "peso corporal";
  aliases: string[];
  defaultRestSeconds: number;
}

export const EXERCISE_CATALOG: readonly ExerciseCatalogItem[] = [
  // Peito
  {
    id: "peito-supino-reto-barra",
    name: "Supino Reto com Barra",
    muscleGroup: "peito",
    equipment: "barra",
    aliases: ["bench press", "supino plano", "peito barra"],
    defaultRestSeconds: 120,
  },
  {
    id: "peito-supino-inclinado-halteres",
    name: "Supino Inclinado com Halteres",
    muscleGroup: "peito",
    equipment: "halteres",
    aliases: ["incline dumbbell press", "supino 30", "peito superior"],
    defaultRestSeconds: 90,
  },
  {
    id: "peito-supino-declinado-barra",
    name: "Supino Declinado com Barra",
    muscleGroup: "peito",
    equipment: "barra",
    aliases: ["decline bench", "peito inferior"],
    defaultRestSeconds: 90,
  },
  {
    id: "peito-crucifixo-maquina",
    name: "Crucifixo na Máquina (Peck Deck)",
    muscleGroup: "peito",
    equipment: "máquina",
    aliases: ["peck deck", "voador", "fly maquina"],
    defaultRestSeconds: 75,
  },
  {
    id: "peito-crossover-polia",
    name: "Crossover na Polia Alta",
    muscleGroup: "peito",
    equipment: "polia",
    aliases: ["cable fly", "crucifixo cabo"],
    defaultRestSeconds: 75,
  },
  {
    id: "peito-flexao-bracos",
    name: "Flexão de Braços",
    muscleGroup: "peito",
    equipment: "peso corporal",
    aliases: ["push up", "apoio"],
    defaultRestSeconds: 60,
  },

  // Costas
  {
    id: "costas-puxada-frontal",
    name: "Puxada Frontal Aberta",
    muscleGroup: "costas",
    equipment: "polia",
    aliases: ["lat pulldown", "puxador frente", "dorsal"],
    defaultRestSeconds: 90,
  },
  {
    id: "costas-remada-curvada-barra",
    name: "Remada Curvada com Barra",
    muscleGroup: "costas",
    equipment: "barra",
    aliases: ["barbell row", "remada pronada"],
    defaultRestSeconds: 120,
  },
  {
    id: "costas-remada-baixa-triangulo",
    name: "Remada Baixa com Triângulo",
    muscleGroup: "costas",
    equipment: "polia",
    aliases: ["seated cable row", "remada sentada"],
    defaultRestSeconds: 90,
  },
  {
    id: "costas-remada-serrote",
    name: "Remada Unilateral (Serrote)",
    muscleGroup: "costas",
    equipment: "halteres",
    aliases: ["one arm dumbbell row", "serrote"],
    defaultRestSeconds: 75,
  },
  {
    id: "costas-barra-fixa",
    name: "Barra Fixa Pronada",
    muscleGroup: "costas",
    equipment: "peso corporal",
    aliases: ["pull up", "barra"],
    defaultRestSeconds: 120,
  },
  {
    id: "costas-pulldown-corda",
    name: "Pulldown com Corda na Polia",
    muscleGroup: "costas",
    equipment: "polia",
    aliases: ["straight arm pulldown", "pullover polia"],
    defaultRestSeconds: 75,
  },

  // Ombro
  {
    id: "ombro-desenvolvimento-halteres",
    name: "Desenvolvimento com Halteres",
    muscleGroup: "ombro",
    equipment: "halteres",
    aliases: ["shoulder press", "deltoide anterior"],
    defaultRestSeconds: 90,
  },
  {
    id: "ombro-desenvolvimento-militar",
    name: "Desenvolvimento Militar com Barra",
    muscleGroup: "ombro",
    equipment: "barra",
    aliases: ["overhead press", "ohp"],
    defaultRestSeconds: 120,
  },
  {
    id: "ombro-elevacao-lateral-halteres",
    name: "Elevação Lateral com Halteres",
    muscleGroup: "ombro",
    equipment: "halteres",
    aliases: ["lateral raise", "deltoide lateral"],
    defaultRestSeconds: 60,
  },
  {
    id: "ombro-elevacao-lateral-polia",
    name: "Elevação Lateral na Polia",
    muscleGroup: "ombro",
    equipment: "polia",
    aliases: ["cable lateral raise"],
    defaultRestSeconds: 60,
  },
  {
    id: "ombro-face-pull",
    name: "Face Pull na Polia",
    muscleGroup: "ombro",
    equipment: "polia",
    aliases: ["deltoide posterior", "crucifixo inverso cabo"],
    defaultRestSeconds: 60,
  },
  {
    id: "ombro-crucifixo-inverso-maquina",
    name: "Crucifixo Inverso na Máquina",
    muscleGroup: "ombro",
    equipment: "máquina",
    aliases: ["reverse peck deck", "posterior de ombro"],
    defaultRestSeconds: 75,
  },

  // Bíceps
  {
    id: "biceps-rosca-direta-barra-w",
    name: "Rosca Direta com Barra W",
    muscleGroup: "bíceps",
    equipment: "barra",
    aliases: ["ez bar curl", "rosca barra"],
    defaultRestSeconds: 75,
  },
  {
    id: "biceps-rosca-alternada-halteres",
    name: "Rosca Alternada com Halteres",
    muscleGroup: "bíceps",
    equipment: "halteres",
    aliases: ["alternating dumbbell curl"],
    defaultRestSeconds: 60,
  },
  {
    id: "biceps-rosca-martelo",
    name: "Rosca Martelo com Halteres",
    muscleGroup: "bíceps",
    equipment: "halteres",
    aliases: ["hammer curl", "braquial"],
    defaultRestSeconds: 60,
  },
  {
    id: "biceps-rosca-scott-maquina",
    name: "Rosca Scott na Máquina",
    muscleGroup: "bíceps",
    equipment: "máquina",
    aliases: ["preacher curl"],
    defaultRestSeconds: 75,
  },
  {
    id: "biceps-rosca-inclinada-45",
    name: "Rosca Inclinada no Banco 45°",
    muscleGroup: "bíceps",
    equipment: "halteres",
    aliases: ["incline curl"],
    defaultRestSeconds: 75,
  },
  {
    id: "biceps-rosca-polia-baixa",
    name: "Rosca na Polia Baixa com Barra",
    muscleGroup: "bíceps",
    equipment: "polia",
    aliases: ["cable curl"],
    defaultRestSeconds: 60,
  },

  // Tríceps
  {
    id: "triceps-pulley-corda",
    name: "Tríceps Pulley com Corda",
    muscleGroup: "tríceps",
    equipment: "polia",
    aliases: ["tricep pushdown rope", "corda"],
    defaultRestSeconds: 60,
  },
  {
    id: "triceps-pulley-barra-reta",
    name: "Tríceps Pulley com Barra Reta",
    muscleGroup: "tríceps",
    equipment: "polia",
    aliases: ["tricep pushdown bar"],
    defaultRestSeconds: 60,
  },
  {
    id: "triceps-testa-barra-w",
    name: "Tríceps Testa com Barra W",
    muscleGroup: "tríceps",
    equipment: "barra",
    aliases: ["skullcrusher", "extensao de cotovelo"],
    defaultRestSeconds: 75,
  },
  {
    id: "triceps-frances-halter",
    name: "Tríceps Francês com Halter",
    muscleGroup: "tríceps",
    equipment: "halteres",
    aliases: ["overhead tricep extension"],
    defaultRestSeconds: 75,
  },
  {
    id: "triceps-mergulho-paralelas",
    name: "Mergulho nas Paralelas",
    muscleGroup: "tríceps",
    equipment: "peso corporal",
    aliases: ["dips", "paralela"],
    defaultRestSeconds: 90,
  },
  {
    id: "triceps-frances-polia-corda",
    name: "Tríceps Francês na Polia com Corda",
    muscleGroup: "tríceps",
    equipment: "polia",
    aliases: ["cable overhead extension"],
    defaultRestSeconds: 60,
  },

  // Antebraço
  {
    id: "antebraco-rosca-punho-barra",
    name: "Rosca de Punho com Barra",
    muscleGroup: "antebraço",
    equipment: "barra",
    aliases: ["wrist curl", "flexao de punho"],
    defaultRestSeconds: 45,
  },
  {
    id: "antebraco-rosca-punho-inversa",
    name: "Rosca de Punho Inversa",
    muscleGroup: "antebraço",
    equipment: "barra",
    aliases: ["reverse wrist curl", "extensao de punho"],
    defaultRestSeconds: 45,
  },
  {
    id: "antebraco-rosca-inversa-barra-w",
    name: "Rosca Inversa com Barra W",
    muscleGroup: "antebraço",
    equipment: "barra",
    aliases: ["reverse curl", "braquiorradial"],
    defaultRestSeconds: 60,
  },
  {
    id: "antebraco-caminhada-fazendeiro",
    name: "Farmer's Walk (Pegada com Halteres)",
    muscleGroup: "antebraço",
    equipment: "halteres",
    aliases: ["farmers walk", "pegada"],
    defaultRestSeconds: 60,
  },
  {
    id: "antebraco-rosca-punho-polia",
    name: "Flexão de Punho na Polia Baixa",
    muscleGroup: "antebraço",
    equipment: "polia",
    aliases: ["cable wrist curl"],
    defaultRestSeconds: 45,
  },
  {
    id: "antebraco-suspensao-barra-fixa",
    name: "Suspensão Isométrica na Barra (Dead Hang)",
    muscleGroup: "antebraço",
    equipment: "peso corporal",
    aliases: ["dead hang", "isometria pegada"],
    defaultRestSeconds: 60,
  },

  // Quadríceps
  {
    id: "quadriceps-agachamento-livre",
    name: "Agachamento Livre com Barra",
    muscleGroup: "quadríceps",
    equipment: "barra",
    aliases: ["back squat", "agachamento"],
    defaultRestSeconds: 150,
  },
  {
    id: "quadriceps-leg-press-45",
    name: "Leg Press 45°",
    muscleGroup: "quadríceps",
    equipment: "máquina",
    aliases: ["leg press"],
    defaultRestSeconds: 120,
  },
  {
    id: "quadriceps-cadeira-extensora",
    name: "Cadeira Extensora",
    muscleGroup: "quadríceps",
    equipment: "máquina",
    aliases: ["leg extension", "extensora"],
    defaultRestSeconds: 75,
  },
  {
    id: "quadriceps-hack-machine",
    name: "Agachamento Hack Machine",
    muscleGroup: "quadríceps",
    equipment: "máquina",
    aliases: ["hack squat"],
    defaultRestSeconds: 120,
  },
  {
    id: "quadriceps-afundo-bulgaro",
    name: "Agachamento Búlgaro com Halteres",
    muscleGroup: "quadríceps",
    equipment: "halteres",
    aliases: ["bulgarian split squat", "bulgaro"],
    defaultRestSeconds: 90,
  },
  {
    id: "quadriceps-passada-halteres",
    name: "Afundo / Passada com Halteres",
    muscleGroup: "quadríceps",
    equipment: "halteres",
    aliases: ["walking lunges", "afundo"],
    defaultRestSeconds: 90,
  },

  // Posterior
  {
    id: "posterior-mesa-flexora",
    name: "Mesa Flexora",
    muscleGroup: "posterior",
    equipment: "máquina",
    aliases: ["lying leg curl", "flexora deitada"],
    defaultRestSeconds: 75,
  },
  {
    id: "posterior-cadeira-flexora",
    name: "Cadeira Flexora",
    muscleGroup: "posterior",
    equipment: "máquina",
    aliases: ["seated leg curl", "flexora sentada"],
    defaultRestSeconds: 75,
  },
  {
    id: "posterior-stiff-barra",
    name: "Stiff com Barra",
    muscleGroup: "posterior",
    equipment: "barra",
    aliases: ["romanian deadlift", "rdl", "stiff"],
    defaultRestSeconds: 120,
  },
  {
    id: "posterior-stiff-halteres",
    name: "Stiff com Halteres",
    muscleGroup: "posterior",
    equipment: "halteres",
    aliases: ["dumbbell rdl"],
    defaultRestSeconds: 90,
  },
  {
    id: "posterior-flexora-unilateral",
    name: "Flexora Unilateral em Pé",
    muscleGroup: "posterior",
    equipment: "máquina",
    aliases: ["standing leg curl"],
    defaultRestSeconds: 60,
  },
  {
    id: "posterior-terra-romeno",
    name: "Levantamento Terra Romeno",
    muscleGroup: "posterior",
    equipment: "barra",
    aliases: ["terra romeno", "isquiotibiais"],
    defaultRestSeconds: 120,
  },

  // Glúteos
  {
    id: "gluteos-elevacao-pelvica-barra",
    name: "Elevação Pélvica com Barra",
    muscleGroup: "glúteos",
    equipment: "barra",
    aliases: ["hip thrust", "elevacao pelvica"],
    defaultRestSeconds: 120,
  },
  {
    id: "gluteos-elevacao-pelvica-maquina",
    name: "Elevação Pélvica na Máquina",
    muscleGroup: "glúteos",
    equipment: "máquina",
    aliases: ["hip thrust machine"],
    defaultRestSeconds: 90,
  },
  {
    id: "gluteos-cadeira-abdutora",
    name: "Cadeira Abdutora",
    muscleGroup: "glúteos",
    equipment: "máquina",
    aliases: ["hip abduction", "abdutora"],
    defaultRestSeconds: 60,
  },
  {
    id: "gluteos-coice-polia",
    name: "Coice para Glúteo na Polia",
    muscleGroup: "glúteos",
    equipment: "polia",
    aliases: ["cable kickback", "gluteo cabo"],
    defaultRestSeconds: 60,
  },
  {
    id: "gluteos-step-up-halteres",
    name: "Subida no Caixote (Step-Up)",
    muscleGroup: "glúteos",
    equipment: "halteres",
    aliases: ["step up", "caixa"],
    defaultRestSeconds: 75,
  },
  {
    id: "gluteos-abducao-polia",
    name: "Abdução de Quadril na Polia",
    muscleGroup: "glúteos",
    equipment: "polia",
    aliases: ["cable hip abduction", "gluteo medio"],
    defaultRestSeconds: 60,
  },

  // Panturrilha
  {
    id: "panturrilha-em-pe-maquina",
    name: "Panturrilha em Pé na Máquina",
    muscleGroup: "panturrilha",
    equipment: "máquina",
    aliases: ["standing calf raise", "gemeos em pe"],
    defaultRestSeconds: 60,
  },
  {
    id: "panturrilha-sentado-maquina",
    name: "Panturrilha Sentado (Sóleo)",
    muscleGroup: "panturrilha",
    equipment: "máquina",
    aliases: ["seated calf raise", "soleo"],
    defaultRestSeconds: 60,
  },
  {
    id: "panturrilha-leg-press",
    name: "Panturrilha no Leg Press 45°",
    muscleGroup: "panturrilha",
    equipment: "máquina",
    aliases: ["leg press calf raise"],
    defaultRestSeconds: 60,
  },
  {
    id: "panturrilha-smith",
    name: "Panturrilha no Smith",
    muscleGroup: "panturrilha",
    equipment: "barra",
    aliases: ["smith calf raise"],
    defaultRestSeconds: 60,
  },
  {
    id: "panturrilha-unilateral-halter",
    name: "Panturrilha Unilateral com Halter",
    muscleGroup: "panturrilha",
    equipment: "halteres",
    aliases: ["single leg calf raise"],
    defaultRestSeconds: 45,
  },
  {
    id: "panturrilha-escada-corporal",
    name: "Panturrilha no Degrau (Peso Corporal)",
    muscleGroup: "panturrilha",
    equipment: "peso corporal",
    aliases: ["bodyweight calf raise"],
    defaultRestSeconds: 45,
  },

  // Abdômen
  {
    id: "abdomen-infra-paralelas",
    name: "Abdominal Infra nas Paralelas",
    muscleGroup: "abdômen",
    equipment: "peso corporal",
    aliases: ["hanging leg raise", "elevacao de pernas"],
    defaultRestSeconds: 60,
  },
  {
    id: "abdomen-supra-polia",
    name: "Abdominal Crunch na Polia Alta",
    muscleGroup: "abdômen",
    equipment: "polia",
    aliases: ["cable crunch", "abdominal cabo"],
    defaultRestSeconds: 60,
  },
  {
    id: "abdomen-prancha-isometrica",
    name: "Prancha Isométrica",
    muscleGroup: "abdômen",
    equipment: "peso corporal",
    aliases: ["plank", "core"],
    defaultRestSeconds: 60,
  },
  {
    id: "abdomen-maquina",
    name: "Abdominal na Máquina",
    muscleGroup: "abdômen",
    equipment: "máquina",
    aliases: ["ab crunch machine"],
    defaultRestSeconds: 60,
  },
  {
    id: "abdomen-roda-abdominal",
    name: "Roda Abdominal (Ab Wheel)",
    muscleGroup: "abdômen",
    equipment: "peso corporal",
    aliases: ["ab wheel rollout"],
    defaultRestSeconds: 75,
  },
  {
    id: "abdomen-obliquo-polia",
    name: "Rotação de Tronco na Polia (Oblíquos)",
    muscleGroup: "abdômen",
    equipment: "polia",
    aliases: ["woodchopper", "obliquo"],
    defaultRestSeconds: 60,
  },
] as const;

function foldText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

const MUSCLE_GROUP_ALIASES: Record<string, readonly MuscleGroup[]> = {
  peito: ["peito"],
  peitoral: ["peito"],
  costas: ["costas"],
  dorsal: ["costas"],
  ombro: ["ombro"],
  ombros: ["ombro"],
  deltoide: ["ombro"],
  deltoides: ["ombro"],
  biceps: ["bíceps"],
  triceps: ["tríceps"],
  antebraco: ["antebraço"],
  antebracos: ["antebraço"],
  quadriceps: ["quadríceps"],
  posterior: ["posterior"],
  posteriores: ["posterior"],
  isquiotibiais: ["posterior"],
  gluteo: ["glúteos"],
  gluteos: ["glúteos"],
  panturrilha: ["panturrilha"],
  panturrilhas: ["panturrilha"],
  gemeos: ["panturrilha"],
  abdomen: ["abdômen"],
  abdominal: ["abdômen"],
  core: ["abdômen"],
  perna: ["quadríceps", "posterior", "glúteos", "panturrilha"],
  pernas: ["quadríceps", "posterior", "glúteos", "panturrilha"],
  braco: ["bíceps", "tríceps", "antebraço"],
  bracos: ["bíceps", "tríceps", "antebraço"],
};

export interface ExerciseSearchParams {
  q?: string;
  muscleGroup?: string;
  page?: number;
  limit?: number;
}

export interface ExerciseSearchResult {
  items: ExerciseCatalogItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasMore: boolean;
  muscleGroups: readonly MuscleGroup[];
}

/**
 * Performs accent-insensitive, paginated search over the local PT-BR strength exercise catalog.
 */
export function searchExercises(
  params: ExerciseSearchParams = {}
): ExerciseSearchResult {
  const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 20)));
  const requestedPage = Math.max(1, Math.floor(params.page ?? 1));

  const foldedQuery = params.q ? foldText(params.q) : "";
  const foldedGroup = params.muscleGroup ? foldText(params.muscleGroup) : "";
  const targetGroups = foldedGroup
    ? (MUSCLE_GROUP_ALIASES[foldedGroup] ?? null)
    : null;

  const filtered = EXERCISE_CATALOG.filter((item) => {
    if (foldedGroup) {
      if (targetGroups) {
        if (!targetGroups.includes(item.muscleGroup)) {
          return false;
        }
      } else if (!foldText(item.muscleGroup).includes(foldedGroup)) {
        return false;
      }
    }

    if (foldedQuery) {
      const matchesName = foldText(item.name).includes(foldedQuery);
      const matchesGroup = foldText(item.muscleGroup).includes(foldedQuery);
      const matchesEquip = foldText(item.equipment).includes(foldedQuery);
      const matchesAlias = item.aliases.some((alias) =>
        foldText(alias).includes(foldedQuery)
      );
      if (!matchesName && !matchesGroup && !matchesEquip && !matchesAlias) {
        return false;
      }
    }

    return true;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(requestedPage, totalPages);
  const start = (page - 1) * limit;
  const items = filtered.slice(start, start + limit);

  return {
    items,
    total,
    page,
    limit,
    totalPages,
    hasMore: page < totalPages,
    muscleGroups: MUSCLE_GROUPS,
  };
}
