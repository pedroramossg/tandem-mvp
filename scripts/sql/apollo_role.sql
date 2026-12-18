-- Apollo database access. Run ONCE, by hand, as the database owner (Neon SQL Editor),
-- after migration 009. It is deliberately outside sql/ so `npm run migrate` never runs it.
-- Safe to run again.
--
-- The role is created WITHOUT a password, so it cannot log in until you set one:
--   ALTER ROLE apollo_app PASSWORD '<strong password>';
-- Never commit that password.

BEGIN;

CREATE EXTENSION IF NOT EXISTS vector;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apollo_app') THEN
    CREATE ROLE apollo_app LOGIN;
  END IF;
END
$$;

-- Postgres 16+: creating a role does not let a non-superuser owner act as it,
-- and CREATE SCHEMA ... AUTHORIZATION requires that.
GRANT apollo_app TO CURRENT_USER;

CREATE SCHEMA IF NOT EXISTS apollo AUTHORIZATION apollo_app;
GRANT USAGE ON SCHEMA public TO apollo_app;

-- Read: only non-sensitive columns
GRANT SELECT (id, display_name, timezone, daily_water_goal_ml, daily_kcal_target,
              height_cm, target_weight_kg, onboarding_completed, created_at)
  ON users TO apollo_app;
GRANT SELECT (id, user_id, expires_at, revoked_at) ON sessions TO apollo_app;
GRANT SELECT (id, partner_a_id, partner_b_id, couple_streak,
              last_both_completed_date, created_at)
  ON couples TO apollo_app;

-- Read: whole tables
GRANT SELECT ON
  diet_plans, meal_slots, meal_options, meal_logs, foods, water_logs,
  workout_routines, workout_days, workout_exercises, workout_sessions, workout_sets,
  couple_workouts, body_measurements, user_goals, shopping_items, user_streaks,
  bjj_graduation_profiles, bjj_graduation_history
  TO apollo_app;

-- Direct writes: only tables without side effects. meal_logs, water_logs,
-- workout_sessions, workout_sets and couple_workouts go through /api/internal/apollo/*.
GRANT INSERT, UPDATE ON
  foods, shopping_items, user_goals, body_measurements,
  workout_routines, workout_days, workout_exercises,
  diet_plans, meal_slots, meal_options
  TO apollo_app;
GRANT DELETE ON shopping_items TO apollo_app;

COMMIT;

-- Check: all three rows must appear
SELECT 'role' AS item, rolname::text AS value FROM pg_roles WHERE rolname = 'apollo_app'
UNION ALL SELECT 'schema', nspname::text FROM pg_namespace WHERE nspname = 'apollo'
UNION ALL SELECT 'vector', extversion FROM pg_extension WHERE extname = 'vector';
