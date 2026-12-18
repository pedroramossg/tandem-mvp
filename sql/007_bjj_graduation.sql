-- Tandem — Jiu-Jitsu (BJJ) Graduation Tracker & Reminders

CREATE TABLE IF NOT EXISTS bjj_graduation_profiles (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  belt TEXT NOT NULL DEFAULT 'blue'
    CHECK (belt IN ('white', 'blue', 'purple', 'brown', 'black')),
  stripes SMALLINT NOT NULL DEFAULT 0
    CHECK (stripes >= 0 AND stripes <= 4),
  last_promotion_date DATE NOT NULL DEFAULT CURRENT_DATE,
  baseline_total_classes INTEGER NOT NULL DEFAULT 0
    CHECK (baseline_total_classes >= 0 AND baseline_total_classes <= 20000),
  baseline_classes_in_degree INTEGER NOT NULL DEFAULT 0
    CHECK (baseline_classes_in_degree >= 0 AND baseline_classes_in_degree <= 5000),
  min_days_in_degree INTEGER NOT NULL DEFAULT 140
    CHECK (min_days_in_degree >= 1 AND min_days_in_degree <= 3650),
  target_classes_in_degree INTEGER NOT NULL DEFAULT 40
    CHECK (target_classes_in_degree >= 1 AND target_classes_in_degree <= 2000),
  min_classes_per_valid_week SMALLINT NOT NULL DEFAULT 2
    CHECK (min_classes_per_valid_week >= 1 AND min_classes_per_valid_week <= 14),
  competitions_count INTEGER NOT NULL DEFAULT 0
    CHECK (competitions_count >= 0 AND competitions_count <= 1000),
  instructor_name TEXT,
  academy_name TEXT,
  reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  reminder_days SMALLINT[] NOT NULL DEFAULT ARRAY[1, 3, 5]::SMALLINT[],
  reminder_hour SMALLINT NOT NULL DEFAULT 18
    CHECK (reminder_hour >= 0 AND reminder_hour <= 23),
  reminder_minute SMALLINT NOT NULL DEFAULT 0
    CHECK (reminder_minute >= 0 AND reminder_minute <= 59),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bjj_graduation_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  belt TEXT NOT NULL
    CHECK (belt IN ('white', 'blue', 'purple', 'brown', 'black')),
  stripes SMALLINT NOT NULL DEFAULT 0
    CHECK (stripes >= 0 AND stripes <= 4),
  promoted_on DATE NOT NULL,
  instructor_name TEXT,
  notes TEXT,
  classes_at_promotion INTEGER
    CHECK (classes_at_promotion IS NULL OR classes_at_promotion >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bjj_graduation_history_user_date
  ON bjj_graduation_history (user_id, promoted_on DESC, created_at DESC);

