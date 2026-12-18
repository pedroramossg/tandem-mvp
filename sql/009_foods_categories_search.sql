-- 009: Foods — novas categorias, fonte ai_estimate, busca sem acento e barcode global único
-- Keep the category/source lists in sync with src/lib/diet/food-taxonomy.ts.

CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE foods DROP CONSTRAINT IF EXISTS foods_category_check;
ALTER TABLE foods ADD CONSTRAINT foods_category_check CHECK (category IN (
  'Frutas', 'Carboidratos', 'Proteínas', 'Laticínios', 'Gorduras', 'Personalizado',
  'Verduras e legumes', 'Bebidas', 'Doces', 'Industrializados', 'Pratos prontos', 'Suplementos'
));

ALTER TABLE foods DROP CONSTRAINT IF EXISTS foods_source_check;
ALTER TABLE foods ADD CONSTRAINT foods_source_check CHECK (source IN (
  'seed', 'taco', 'openfoodfacts', 'photo_scan', 'manual', 'ai_estimate'
));

-- unaccent() is only STABLE; pinning the dictionary makes it safe to index.
CREATE OR REPLACE FUNCTION immutable_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

CREATE INDEX IF NOT EXISTS idx_foods_name_trgm
  ON foods USING gin (immutable_unaccent(LOWER(name)) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_foods_aliases
  ON foods USING gin (aliases);

CREATE UNIQUE INDEX IF NOT EXISTS idx_foods_global_barcode
  ON foods (barcode)
  WHERE barcode IS NOT NULL AND owner_user_id IS NULL AND couple_id IS NULL;

-- These four seeds do not come from TACO.
UPDATE foods
SET slug = SUBSTRING(slug FROM 6),
    source = 'seed',
    updated_at = NOW()
WHERE slug IN ('taco-whey', 'taco-rap10', 'taco-chocolate-70', 'taco-pasta-amendoim')
  AND owner_user_id IS NULL;
