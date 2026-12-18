-- 010: Um casal por usuário, sem perder histórico ao apagar uma linha de couples

-- Meals and workouts belong to the user. Deleting a couples row used to cascade into them.
ALTER TABLE meal_logs
  ALTER COLUMN couple_id DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS meal_logs_couple_id_fkey,
  ADD CONSTRAINT meal_logs_couple_id_fkey
    FOREIGN KEY (couple_id) REFERENCES couples(id) ON DELETE SET NULL;

ALTER TABLE workout_sessions
  ALTER COLUMN couple_id DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS workout_sessions_couple_id_fkey,
  ADD CONSTRAINT workout_sessions_couple_id_fkey
    FOREIGN KEY (couple_id) REFERENCES couples(id) ON DELETE SET NULL;

-- These do not stop someone being partner_a in one row and partner_b in another;
-- POST /api/couple/pair covers that case under an advisory lock.
CREATE UNIQUE INDEX IF NOT EXISTS couples_partner_a_unique
  ON couples (partner_a_id);

CREATE UNIQUE INDEX IF NOT EXISTS couples_partner_b_unique
  ON couples (partner_b_id)
  WHERE partner_b_id IS NOT NULL;
