-- Tandem MVP — Multi-modality workout sessions (Strength, Cardio, Jiu-Jitsu)
-- Preserves existing strength sessions with default modality='strength'.

ALTER TABLE workout_sessions
  ADD COLUMN IF NOT EXISTS modality TEXT NOT NULL DEFAULT 'strength'
    CHECK (modality IN ('strength', 'cardio', 'jiujitsu')),
  ADD COLUMN IF NOT EXISTS details_json JSONB NOT NULL DEFAULT '{}'::jsonb;

