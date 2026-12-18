-- Tandem — Goals, Body Measurements, Foods Catalog, Shopping List & Couple Workouts

-- 1. Optional user body profile reference columns
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS height_cm NUMERIC(5, 1)
    CHECK (height_cm IS NULL OR (height_cm >= 100 AND height_cm <= 250)),
  ADD COLUMN IF NOT EXISTS target_weight_kg NUMERIC(5, 2)
    CHECK (target_weight_kg IS NULL OR (target_weight_kg >= 25 AND target_weight_kg <= 350));

-- 2. Metas (Goals) — individual or shared couple goals
CREATE TABLE IF NOT EXISTS user_goals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  couple_id UUID REFERENCES couples(id) ON DELETE SET NULL,
  code TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  period TEXT NOT NULL DEFAULT 'weekly'
    CHECK (period IN ('weekly', 'monthly', 'yearly', 'custom')),
  metric TEXT NOT NULL DEFAULT 'workouts'
    CHECK (metric IN ('check_ins', 'workouts', 'cardio', 'jiujitsu', 'couple_workouts', 'weight_kg', 'manual')),
  target_count INTEGER NOT NULL DEFAULT 1
    CHECK (target_count >= 1 AND target_count <= 100000),
  target_value NUMERIC(8, 2),
  unit TEXT,
  manual_progress INTEGER NOT NULL DEFAULT 0
    CHECK (manual_progress >= 0 AND manual_progress <= 100000),
  accent TEXT NOT NULL DEFAULT 'orange',
  is_shared BOOLEAN NOT NULL DEFAULT FALSE,
  is_celebrated BOOLEAN NOT NULL DEFAULT FALSE,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_goals_user_created
  ON user_goals (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_goals_couple_shared
  ON user_goals (couple_id, is_shared, created_at DESC)
  WHERE couple_id IS NOT NULL;

-- 3. Peso & Medidas Corporais (Body Measurements)
CREATE TABLE IF NOT EXISTS body_measurements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  couple_id UUID REFERENCES couples(id) ON DELETE SET NULL,
  measured_date DATE NOT NULL DEFAULT CURRENT_DATE,
  weight_kg NUMERIC(5, 2)
    CHECK (weight_kg IS NULL OR (weight_kg >= 20 AND weight_kg <= 400)),
  body_fat_pct NUMERIC(4, 1)
    CHECK (body_fat_pct IS NULL OR (body_fat_pct >= 2 AND body_fat_pct <= 75)),
  muscle_mass_kg NUMERIC(5, 2)
    CHECK (muscle_mass_kg IS NULL OR (muscle_mass_kg >= 10 AND muscle_mass_kg <= 200)),
  waist_cm NUMERIC(5, 1)
    CHECK (waist_cm IS NULL OR (waist_cm >= 30 AND waist_cm <= 250)),
  chest_cm NUMERIC(5, 1)
    CHECK (chest_cm IS NULL OR (chest_cm >= 40 AND chest_cm <= 250)),
  arm_cm NUMERIC(4, 1)
    CHECK (arm_cm IS NULL OR (arm_cm >= 10 AND arm_cm <= 100)),
  thigh_cm NUMERIC(5, 1)
    CHECK (thigh_cm IS NULL OR (thigh_cm >= 20 AND thigh_cm <= 150)),
  hip_cm NUMERIC(5, 1)
    CHECK (hip_cm IS NULL OR (hip_cm >= 40 AND hip_cm <= 250)),
  source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'healthkit', 'scale')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_body_measurements_user_date
  ON body_measurements (user_id, measured_date DESC, created_at DESC);

-- 4. Tabela de Alimentos (Foods Catalog + User/Scanned/Barcode Foods)
CREATE TABLE IF NOT EXISTS foods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE,
  owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  couple_id UUID REFERENCES couples(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  aliases TEXT[] NOT NULL DEFAULT '{}'::text[],
  category TEXT NOT NULL DEFAULT 'Personalizado'
    CHECK (category IN ('Frutas', 'Carboidratos', 'Proteínas', 'Laticínios', 'Gorduras', 'Personalizado')),
  brand TEXT,
  barcode TEXT,
  source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('seed', 'taco', 'openfoodfacts', 'photo_scan', 'manual')),
  default_grams NUMERIC(7, 2) NOT NULL DEFAULT 100
    CHECK (default_grams > 0 AND default_grams <= 5000),
  serving_label TEXT,
  kcal_per_100g NUMERIC(7, 2) NOT NULL DEFAULT 0
    CHECK (kcal_per_100g >= 0 AND kcal_per_100g <= 1200),
  protein_per_100g NUMERIC(6, 2) NOT NULL DEFAULT 0
    CHECK (protein_per_100g >= 0 AND protein_per_100g <= 100),
  carbs_per_100g NUMERIC(6, 2) NOT NULL DEFAULT 0
    CHECK (carbs_per_100g >= 0 AND carbs_per_100g <= 100),
  fat_per_100g NUMERIC(6, 2) NOT NULL DEFAULT 0
    CHECK (fat_per_100g >= 0 AND fat_per_100g <= 100),
  fiber_per_100g NUMERIC(6, 2)
    CHECK (fiber_per_100g IS NULL OR (fiber_per_100g >= 0 AND fiber_per_100g <= 100)),
  sodium_mg_per_100g NUMERIC(7, 2)
    CHECK (sodium_mg_per_100g IS NULL OR (sodium_mg_per_100g >= 0 AND sodium_mg_per_100g <= 50000)),
  is_recurring BOOLEAN NOT NULL DEFAULT FALSE,
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  ingredients_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_foods_owner_created
  ON foods (owner_user_id, created_at DESC)
  WHERE owner_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_foods_couple_created
  ON foods (couple_id, created_at DESC)
  WHERE couple_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_foods_barcode
  ON foods (barcode)
  WHERE barcode IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_foods_name_lower
  ON foods (LOWER(name));

-- Seed core TACO / IBGE catalog entries (idempotent)
INSERT INTO foods (
  slug,
  owner_user_id,
  couple_id,
  name,
  aliases,
  category,
  source,
  default_grams,
  kcal_per_100g,
  protein_per_100g,
  carbs_per_100g,
  fat_per_100g
)
VALUES
  ('taco-banana-prata', NULL, NULL, 'Banana prata', ARRAY['banana','fruta'], 'Frutas', 'taco', 118, 89, 1.3, 22.8, 0.3),
  ('taco-maca', NULL, NULL, 'Maçã', ARRAY['maca','apple','fruta'], 'Frutas', 'taco', 150, 52, 0.3, 13.8, 0.2),
  ('taco-laranja', NULL, NULL, 'Laranja', ARRAY['laranja','orange','fruta'], 'Frutas', 'taco', 140, 47, 0.9, 11.8, 0.1),
  ('taco-acai', NULL, NULL, 'Açaí puro (sem xarope)', ARRAY['acai','açaí'], 'Frutas', 'taco', 100, 58, 0.8, 6.2, 3.9),
  ('taco-abacaxi', NULL, NULL, 'Abacaxi', ARRAY['abacaxi','pineapple','fruta'], 'Frutas', 'taco', 100, 50, 0.5, 13.1, 0.1),
  ('taco-manga', NULL, NULL, 'Manga', ARRAY['manga','mango','fruta'], 'Frutas', 'taco', 140, 60, 0.8, 15.0, 0.4),
  ('taco-mamao', NULL, NULL, 'Mamão papaya', ARRAY['mamao','papaya','fruta'], 'Frutas', 'taco', 150, 43, 0.5, 10.8, 0.3),
  ('taco-morango', NULL, NULL, 'Morango', ARRAY['morango','strawberry','fruta'], 'Frutas', 'taco', 120, 32, 0.7, 7.7, 0.3),
  ('taco-uva', NULL, NULL, 'Uva sem semente', ARRAY['uva','uvas','grape','fruta'], 'Frutas', 'taco', 100, 69, 0.7, 18.1, 0.2),
  ('taco-abacate', NULL, NULL, 'Abacate', ARRAY['abacate','avocado'], 'Gorduras', 'taco', 100, 96, 1.2, 6.0, 8.4),
  ('taco-arroz-branco', NULL, NULL, 'Arroz branco cozido', ARRAY['arroz','rice'], 'Carboidratos', 'taco', 150, 128, 2.5, 28.1, 0.2),
  ('taco-feijao', NULL, NULL, 'Feijão carioca cozido', ARRAY['feijao','beans'], 'Carboidratos', 'taco', 100, 76, 4.8, 13.6, 0.5),
  ('taco-batata-doce', NULL, NULL, 'Batata doce cozida', ARRAY['batata doce','batata'], 'Carboidratos', 'taco', 150, 77, 0.6, 18.4, 0.1),
  ('taco-macarrao', NULL, NULL, 'Macarrão cozido', ARRAY['macarrao','massa','pasta'], 'Carboidratos', 'taco', 150, 131, 4.5, 26.8, 0.9),
  ('taco-pao-frances', NULL, NULL, 'Pão francês', ARRAY['pao','pao frances','bread'], 'Carboidratos', 'taco', 50, 270, 8.4, 56.0, 1.6),
  ('taco-pao-forma', NULL, NULL, 'Pão de forma integral', ARRAY['pao integral','pao de forma','fatia'], 'Carboidratos', 'taco', 50, 253, 9.4, 47.0, 3.2),
  ('taco-tapioca', NULL, NULL, 'Goma de tapioca', ARRAY['tapioca','goma'], 'Carboidratos', 'taco', 60, 240, 0.0, 60.0, 0.0),
  ('taco-aveia', NULL, NULL, 'Aveia em flocos', ARRAY['aveia','oats'], 'Carboidratos', 'taco', 40, 389, 13.9, 66.6, 8.5),
  ('taco-rap10', NULL, NULL, 'Rap10 Integral (1 disco)', ARRAY['rap10','wrap','tortilha'], 'Carboidratos', 'seed', 40, 330, 9.5, 52.5, 8.0),
  ('taco-peito-frango', NULL, NULL, 'Peito de frango grelhado', ARRAY['frango','peito de frango','chicken'], 'Proteínas', 'taco', 150, 159, 32.0, 0.0, 2.5),
  ('taco-patinho', NULL, NULL, 'Patinho moído grelhado', ARRAY['patinho','carne','carne moida','beef'], 'Proteínas', 'taco', 150, 186, 28.0, 0.0, 7.3),
  ('taco-ovo', NULL, NULL, 'Ovo inteiro cozido / mexido', ARRAY['ovo','ovos','egg'], 'Proteínas', 'taco', 100, 148, 12.6, 1.2, 10.0),
  ('taco-tilapia', NULL, NULL, 'Filé de tilápia grelhado', ARRAY['tilapia','peixe','fish'], 'Proteínas', 'taco', 150, 128, 26.2, 0.0, 2.6),
  ('taco-salmao', NULL, NULL, 'Salmão grelhado', ARRAY['salmao','peixe'], 'Proteínas', 'taco', 150, 208, 22.0, 0.0, 13.0),
  ('taco-whey', NULL, NULL, 'Whey Protein (dose 30g)', ARRAY['whey','proteina','scoop'], 'Proteínas', 'seed', 30, 400, 80.0, 10.0, 5.0),
  ('taco-iogurte-natural', NULL, NULL, 'Iogurte natural / grego zero', ARRAY['iogurte','yogurt'], 'Laticínios', 'taco', 170, 61, 5.5, 7.0, 1.2),
  ('taco-queijo-minas', NULL, NULL, 'Queijo minas frescal', ARRAY['queijo minas','queijo','frescal'], 'Laticínios', 'taco', 50, 200, 15.2, 2.8, 14.0),
  ('taco-mussarela', NULL, NULL, 'Queijo muçarela', ARRAY['mussarela','mucarela','queijo'], 'Laticínios', 'taco', 40, 320, 22.5, 3.0, 24.0),
  ('taco-leite-desnatado', NULL, NULL, 'Leite desnatado', ARRAY['leite','milk'], 'Laticínios', 'taco', 200, 35, 3.4, 5.0, 0.2),
  ('taco-pasta-amendoim', NULL, NULL, 'Pasta de amendoim integral', ARRAY['pasta de amendoim','amendoim','peanut'], 'Gorduras', 'taco', 20, 588, 25.0, 20.0, 50.0),
  ('taco-chocolate-70', NULL, NULL, 'Chocolate 70% cacau', ARRAY['chocolate','cacau'], 'Gorduras', 'taco', 20, 540, 7.0, 46.0, 36.0)
ON CONFLICT (slug) DO NOTHING;

-- Extend meal_logs to link logged foods & persist actual nutritional macros
ALTER TABLE meal_logs
  ADD COLUMN IF NOT EXISTS food_id UUID REFERENCES foods(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS grams NUMERIC(7, 2)
    CHECK (grams IS NULL OR (grams > 0 AND grams <= 5000)),
  ADD COLUMN IF NOT EXISTS calories INTEGER
    CHECK (calories IS NULL OR (calories >= 0 AND calories <= 15000)),
  ADD COLUMN IF NOT EXISTS protein_g NUMERIC(6, 1)
    CHECK (protein_g IS NULL OR (protein_g >= 0 AND protein_g <= 1000)),
  ADD COLUMN IF NOT EXISTS carbs_g NUMERIC(6, 1)
    CHECK (carbs_g IS NULL OR (carbs_g >= 0 AND carbs_g <= 1000)),
  ADD COLUMN IF NOT EXISTS fat_g NUMERIC(6, 1)
    CHECK (fat_g IS NULL OR (fat_g >= 0 AND fat_g <= 1000));

-- 5. Lista de Compras (Shopping List — individual or couple-shared)
CREATE TABLE IF NOT EXISTS shopping_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  couple_id UUID REFERENCES couples(id) ON DELETE SET NULL,
  food_id UUID REFERENCES foods(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  quantity NUMERIC(8, 2) NOT NULL DEFAULT 1
    CHECK (quantity > 0 AND quantity <= 10000),
  unit TEXT NOT NULL DEFAULT 'un',
  category TEXT NOT NULL DEFAULT 'other'
    CHECK (category IN ('produce', 'protein', 'dairy', 'grains', 'pantry', 'supplements', 'beverages', 'other')),
  is_shared BOOLEAN NOT NULL DEFAULT TRUE,
  is_checked BOOLEAN NOT NULL DEFAULT FALSE,
  checked_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  checked_at TIMESTAMPTZ,
  meal_slot_hint TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shopping_items_couple_checked
  ON shopping_items (couple_id, is_checked, created_at DESC)
  WHERE couple_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shopping_items_user_checked
  ON shopping_items (user_id, is_checked, created_at DESC);

-- 6. Treinos feitos em casal (Couple Workouts + workout_sessions linkage)
CREATE TABLE IF NOT EXISTS couple_workouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  couple_id UUID NOT NULL REFERENCES couples(id) ON DELETE CASCADE,
  initiator_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  partner_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  modality TEXT NOT NULL DEFAULT 'strength'
    CHECK (modality IN ('strength', 'cardio', 'jiujitsu')),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed'
    CHECK (status IN ('active', 'completed', 'cancelled')),
  workout_date DATE NOT NULL DEFAULT CURRENT_DATE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ,
  duration_seconds INTEGER
    CHECK (duration_seconds IS NULL OR (duration_seconds >= 0 AND duration_seconds <= 43200)),
  combined_volume_kg NUMERIC(12, 2) NOT NULL DEFAULT 0
    CHECK (combined_volume_kg >= 0),
  initiator_session_id UUID REFERENCES workout_sessions(id) ON DELETE SET NULL,
  partner_session_id UUID REFERENCES workout_sessions(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE workout_sessions
  ADD COLUMN IF NOT EXISTS couple_workout_id UUID REFERENCES couple_workouts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS trained_with_partner BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS partner_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_couple_workouts_couple_date
  ON couple_workouts (couple_id, workout_date DESC, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_workout_sessions_couple_partner
  ON workout_sessions (couple_id, trained_with_partner, started_at DESC)
  WHERE trained_with_partner = TRUE;
