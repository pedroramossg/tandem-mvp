# Tandem PWA — Design Specification (Final)

**Date:** 2026-11-21
**Scope:** Private Couple Diet, Strength Training, Streak & Social PWA (Option A — Locked Couple Mode, Ponytail Architecture)
**Stack:** Next.js (App Router) + TypeScript + PostgreSQL + Redis + BullMQ Worker + Gemini Streaming (`@google/genai`) + Docker Compose

---

## 1. Intent & Why

**Tandem** is a mobile-first, installable **Progressive Web App (PWA)** built for a couple (2 paired accounts) to stay consistent on their **diet and strength workouts** together. It turns daily adherence into a playful, zero-friction **1v1 competition** anchored around:
- **Apollo** (3D golden puppy mascot in `/apollo`), reacting emotionally across onboarding, home, streaks, workouts, and nudges;
- **Gamified Onboarding** (Cal AI clarity + Opal conversational cascade + progressive disclosure) where each partner pastes their free-form diet (e.g. `Formato-dieta-exemplo.md`) and strength workout split, and **Gemini (`GEMINI_MODEL`, default `gemini-3.8-flash`)** streams a structured plan token-by-token;
- **Cal AI + Opal Home Dashboard**, showing daily meal-slot adherence, 2L water progress, scheduled workout, optional macro badges, and the couple's live streak duel;
- **Strength Training Module (v1 Only):** Hevy-functional set/weight/rep logger + Opal-aesthetic *Ambient Rule* weekly cards, open muscle-slot picker (`is_open_slot`), and beveled LCD rest timer — *Running & Jiu-Jitsu are deferred to v2*;
- **Couple Social Feed & Chat** with photo check-ins, optimistic reactions, cursor-paginated chat, Duolingo-style *Nudges*, and Web Push notifications.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Locked Couple Privacy & Zero-Trust Security (`security.md`):** Registration gated by `TANDEM_INVITE_SECRET` + `MAX_USERS=2` hard cap, `argon2` password hashing, `httpOnly/Secure/SameSite=Lax` sessions with revocable refresh tokens + IP/UA binding signals, Zod strict validation, `SELECT ... FOR UPDATE` atomic transactions, Magic-Byte upload verification, CSP/HSTS, auth/audit logging, and automated attack/IDOR tests.
2. **Instant-Feel Mobile UX:** Optimistic UI updates, Web Vibration haptics (`navigator.vibrate` + visual/micro-motion fallback on iOS Safari), spring-driven bottom sheets (`motion` + Pointer Events with velocity handoff & rubber-banding), and spatial transitions.
3. **Apple HIG / Liquid Glass Translation for Web (7-Check Compliance):** Floating translucent bottom tab bar (4 tabs, no `+` inside tab bar), unified SF-Symbol-matched monochrome SVGs (zero emojis as UI icons), inset grouped lists with hairline dividers (no per-row bordered/shadowed cards), sticky translucent headers with back navigation, swipeable bottom sheets with detents/grabber (no dark-scrim `X` modals), inline feedback (zero `alert()` or "Em breve" stubs), and automatic **Adaptive Light/Dark** mode via CSS semantic tokens.
4. **Production Performance Floor:** WebP/AVIF optimized Apollo & user media (`<120KB` targets instead of raw 12MB GIFs), skeletons, debounced search (`250ms`), cursor pagination, Redis hot cache, BullMQ async queue, explicit SQL columns + indexes + `pg.Pool` (no N+1), Brotli/Gzip, SSR/SSG, route code splitting, list virtualization, self-hosted fonts, OpenTelemetry spans, and Web Vitals RUM.
5. **Ponytail Discipline:** Smallest complete architecture without multi-tenant SaaS, SMTP/CAPTCHA, Running/BJJ, or billing bloat.

### Non-Goals (v1)
- Multi-tenant public SaaS, subscription paywalls/Stripe, public discovery/leaderboards beyond the 2 paired partners.
- Running telemetry (`DESIGN.md` 5.2) and Jiu-Jitsu (BJJ) radar & Instagram Drill Vault (`DESIGN.md` 5.3) — deferred to v2.
- Native React Native / Expo binary.

### Anti-Goals
- Shipping unoptimized 1.5–12MB raw JPGs/GIFs from `/apollo` in the web bundle.
- Hardcoding `#000000` or `#FFFFFF` without semantic Light/Dark CSS custom properties.
- Blocking HTTP responses on AI parsing, image re-encoding, or Web Push delivery.

---

## 3. Architecture, Deployment & Storage

**Chosen Approach:** **Dockerized Full-Stack Next.js (App Router) + PostgreSQL + Redis + BullMQ Worker**, runnable locally and on any Docker VPS via `docker compose up`, with `STORAGE_DRIVER` and HTTP-triggered rollover support for future Vercel/serverless migration.

### Private Media Storage (`STORAGE_DRIVER=local|s3`)
- Default `local` writes validated, EXIF-stripped, WebP/AVIF re-encoded uploads to a persistent Docker volume (`/data/uploads/<uuid>.webp`) outside `public/`.
- Optional `s3` adapter targets any S3-compatible bucket (R2/AWS S3) via env credentials for serverless portability.
- All user photos (`photo_url`, `media_url`, `avatar_url`) are served **only** through an authenticated proxy route `GET /api/uploads/[id]` that verifies session + `couple_id` ownership and sets `Cache-Control: private, no-store` (`security.md` #11, #31).

### Core Modules
- `src/app/` — Next.js App Router pages & Route Handlers (`/api/auth/*`, `/api/onboarding/*`, `/api/diet/*`, `/api/workouts/*`, `/api/streak/*`, `/api/social/*`, `/api/push/*`, `/api/uploads/*`, `/api/telemetry/vitals`, `/api/health`).
- `src/lib/security/` — Zod schemas, `argon2` hashing, HMAC/timing-safe session & CSRF origin/token helpers, Redis rate limiter + login backoff, Magic-Byte validator, PII-redacting logger.
- `src/lib/db/` — `pg.Pool` singleton, parameterized SQL helpers, transactional wrapper (`BEGIN`/`COMMIT`/`ROLLBACK` + `SELECT ... FOR UPDATE`), SQL migrations (`sql/`), seeded PT-BR strength exercise catalog (`src/lib/catalog/exercises.ts`).
- `src/lib/cache/` — Redis client (`ioredis`) for hot-key caching (`today:<userId>`, `streak:<coupleId>`, `feed:<coupleId>:p1`) and invalidation.
- `src/lib/ai/` — `@google/genai` SSE streaming parser (`GEMINI_MODEL` env var, defaulting to `gemini-3.8-flash` with `10s` `AbortSignal.timeout`) + deterministic Markdown/WhatsApp parser fallback for `Formato-dieta-exemplo.md` and strength workout splits.
- `src/lib/telemetry/` — `@opentelemetry/sdk-node` + Web Vitals RUM collector.
- `src/worker/` — BullMQ queue consumer for scheduled/event-driven Web Push notifications (configurable meal reminders, 20:00 streak-danger alerts, midnight streak rollover/freeze job, partner nudges, feed notifications).
- `scripts/optimize-apollo.mjs` — Build-time media pipeline using `ffmpeg` + `cwebp` + Python/Pillow alpha extraction to produce transparent WebP/AVIF & animated WebP assets in `public/apollo/`.

---

## 4. Database Schema (PostgreSQL)

All IDs are `UUID` (`gen_random_uuid()`). All queries select explicit columns (no `SELECT *`).

1. **`users`**: `id`, `email` (unique), `display_name`, `password_hash` (argon2id), `avatar_url`, `timezone` (`text`, default `'America/Sao_Paulo'`), `daily_water_goal_ml` (`int`, default `2000`), `daily_kcal_target` (`int` nullable), `notification_prefs` (`jsonb`, default `{"mealReminders":["09:00","12:30","16:00","20:00"],"streakWarningHour":20,"pushPartnerEvents":true}`), `onboarding_completed` (`boolean`), `created_at`.
2. **`sessions`**: `id`, `user_id` (FK), `refresh_token_hash` (unique), `ip_hash`, `user_agent_hash`, `expires_at`, `revoked_at`, `created_at`.
3. **`audit_logs`**: `id`, `actor_user_id` (FK nullable), `action`, `target`, `ip_hash`, `metadata_json` (`jsonb`), `created_at`.
4. **`couples`**: `id`, `invite_code_hash`, `partner_a_id` (FK), `partner_b_id` (FK nullable until paired), `couple_streak` (`int`, default `0`), `last_both_completed_date` (`date` nullable), `created_at`.
5. **`user_streaks`**: `user_id` (PK/FK), `current_streak` (`int`, default `0`), `longest_streak` (`int`, default `0`), `freeze_tokens` (`int`, default `0`), `last_completed_date` (`date` nullable), `updated_at`.
6. **`diet_plans`**: `id`, `user_id` (FK), `raw_text`, `is_active` (`boolean`), `weekly_free_meals_limit` (`int`, default `1`), `created_at`.
7. **`meal_slots`**: `id`, `plan_id` (FK), `name`, `time_hint`, `sort_order`, `daily_limit` (`int`, default `1`).
8. **`meal_options`**: `id`, `slot_id` (FK), `title`, `items_json` (`jsonb`), `est_calories` (`int` nullable), `est_protein_g` (`int` nullable), `est_carbs_g` (`int` nullable), `est_fat_g` (`int` nullable), `sort_order`.
9. **`meal_logs`**: `id`, `user_id` (FK), `couple_id` (FK), `slot_id` (FK nullable), `option_id` (FK nullable), `custom_title`, `is_free_meal` (`boolean`), `photo_url` (nullable), `logged_date` (`date`), `idempotency_key` (unique per user), `created_at`.
10. **`water_logs`**: `id`, `user_id` (FK), `amount_ml` (`int`), `logged_date` (`date`), `created_at`.
11. **`workout_routines`**: `id`, `user_id` (FK), `name`, `raw_text`, `is_active` (`boolean`), `created_at`.
12. **`workout_days`**: `id`, `routine_id` (FK), `day_of_week` (`int` 0–6 nullable), `label`, `focus_muscles` (`text[]`), `mirrors_day_id` (FK nullable), `sort_order`.
13. **`workout_exercises`**: `id`, `day_id` (FK), `name`, `muscle_group` (`text` nullable), `target_sets` (`int`), `target_reps` (`text`), `rest_seconds` (`int`), `is_open_slot` (`boolean`), `notes`, `sort_order`.
14. **`workout_sessions`**: `id`, `user_id` (FK), `couple_id` (FK), `day_id` (FK nullable), `title`, `started_at`, `finished_at`, `duration_seconds`, `total_volume_kg` (`numeric`), `photo_url`, `notes`.
15. **`workout_sets`**: `id`, `session_id` (FK), `exercise_id` (FK nullable), `exercise_name`, `set_number`, `is_warmup` (`boolean`), `weight_kg` (`numeric`), `reps` (`int`), `completed` (`boolean`), `completed_at`.
16. **`feed_posts`**: `id`, `couple_id` (FK), `author_id` (FK), `post_type` (`'meal' | 'workout' | 'streak' | 'chat'`), `ref_id` (UUID nullable), `caption`, `media_url`, `metadata_json` (`jsonb`), `created_at`.
17. **`post_reactions`**: `id`, `post_id` (FK), `user_id` (FK), `reaction` (`'flame' | 'clap' | 'heart' | 'flex'`), `created_at` (unique `(post_id, user_id, reaction)`).
18. **`nudges`**: `id`, `couple_id` (FK), `sender_id` (FK), `receiver_id` (FK), `message`, `created_at`.
19. **`push_subscriptions`**: `id`, `user_id` (FK), `endpoint` (unique), `p256dh`, `auth`, `created_at`.

### Indexes
- `idx_meal_logs_user_date` on `meal_logs(user_id, logged_date DESC)`
- `idx_water_logs_user_date` on `water_logs(user_id, logged_date DESC)`
- `idx_workout_sessions_user_started` on `workout_sessions(user_id, started_at DESC)`
- `idx_feed_posts_couple_created` on `feed_posts(couple_id, created_at DESC, id DESC)`
- `idx_sessions_user_active` on `sessions(user_id)` where `revoked_at IS NULL`

---

## 5. Exact Streak, Nutrition & Workout Mechanics

### Streak & Couple Competition Rules
- **Daily Completion:** A user's local calendar date (via `users.timezone`, default `America/Sao_Paulo`) is marked completed when:
  1. Logged meals cover `>= 80%` (`Math.ceil(activeSlots * 0.8)`) of active `meal_slots` (a weekly `is_free_meal` within `weekly_free_meals_limit` counts toward adherence); **AND**
  2. If `workout_days` has a scheduled day matching that weekday, at least 1 finished `workout_sessions` exists for that local date (rest days require diet only).
- **Atomic Streak Update:** On meal/workout completion, a DB transaction locks `user_streaks` (`SELECT ... FOR UPDATE`) and `couples` (`SELECT ... FOR UPDATE`), updates `current_streak` / `longest_streak` idempotently if `last_completed_date < today`, awards `+1 freeze_token` (max `2`) on every 7th consecutive day (`current_streak % 7 === 0`), and increments `couples.couple_streak` when both partners have `last_completed_date = today` and `last_both_completed_date < today`.
- **Midnight Rollover & Auto-Freeze (BullMQ Cron):** Evaluates yesterday in each user's timezone: if missed and `freeze_tokens > 0`, decrements `freeze_tokens` by 1 and preserves `current_streak`; otherwise resets `current_streak = 0` and `couple_streak = 0`.

### Qualitative Diet & Optional Macros
- Primary progress ring on `Hoje` tracks **Meal-Slot Adherence (`X / Y refeições`) + 2L Water + Weekly Free Meal counter**, matching qualitative plans like `Formato-dieta-exemplo.md`.
- Gemini may provide editable approximate `est_calories` / macro estimates per option during onboarding review; when present, they render as secondary pills, and gracefully hide if absent (e.g., offline deterministic fallback).

### Open Exercise Slots (`is_open_slot`)
- Prompts like *"Quarta: 1 exercício de ombro, 1 de bíceps..."* map to `is_open_slot = true` with `muscle_group` populated, offering 1-tap selection from the seeded local PT-BR exercise catalog (`src/lib/catalog/exercises.ts`) without requiring an extra AI call mid-workout.

### Post-Onboarding Plan Edits
- Users can re-paste & re-parse updated diet or workout text from Settings (preserving historical logs), toggle/check quick edits inline, and configure meal reminder hours + streak warning hour in `users.notification_prefs`.

---

## 6. Visual System, Apollo & PWA Apple-HIG Translation

### Adaptive Color Tokens (Opal Dark + Cal AI Light)
- **Dark Mode (`@media (prefers-color-scheme: dark)`):** `--bg-canvas: #000000`, `--surface-1: #0D0D0F`, `--surface-2: #141416`, `--surface-3: #1C1C1E`, `--border-hairline: rgba(255,255,255,0.10)`, `--text-primary: #FFFFFF`, `--text-secondary: #BCBBC0`, plus `--grad-01`..`--grad-05` reserved strictly for active rings, muscle highlights, PRs, and flame aura.
- **Light Mode (`@media (prefers-color-scheme: light)`):** `--bg-canvas: #F7F7F9`, `--surface-1: #FFFFFF`, `--surface-2: #FFFFFF`, `--surface-3: #EFEFF4`, `--border-hairline: rgba(0,0,0,0.08)`, `--text-primary: #111114`, `--text-secondary: #5C5C66`.

### 7 Anti-"Vibe-Coded" Safeguards (PWA Translation)
1. **Tab Bar:** Floating translucent Liquid Glass pill (`backdrop-filter: blur(24px) saturate(140%)`, `env(safe-area-inset-bottom)`), 4 tabs (`Hoje`, `Dieta`, `Treino`, `Tandem`), filled active SF-style SVG icons, condenses on scroll down; no `+` button inside tab bar.
2. **Icons:** Single custom inline SF-Symbol-matched vector SVG library (`<AppIcon name="..." filled={active} />`), zero emojis in UI chrome.
3. **Cards & Lists:** Inset grouped sections (`rounded-[24px]`) with `1px` hairline dividers between rows — never per-row bordered/shadowed boxes.
4. **Headers:** Sticky translucent navigation bar with scroll-edge blur fade, large title condensing on scroll, native history back + edge-swipe gesture support, single primary toolbar action.
5. **Sheets (No Dark-Scrim `X` Modals):** Spring-driven bottom sheets (`motion` + Pointer Events with 1:1 tracking, velocity handoff, momentum projection, rubber-banding, grabber, medium/large detents, swipe-down to dismiss).
6. **Feedback:** Optimistic UI everywhere + `navigator.vibrate` haptics (with synchronous micro-scale on iOS) + inline status/error banners — zero `alert()` or "Em breve" stubs.
7. **Adaptive Appearance:** 100% semantic CSS tokens honoring `prefers-color-scheme`, `prefers-reduced-motion`, `prefers-reduced-transparency`, and `prefers-contrast: more`.

### Apollo Mascot (`<ApolloMascot state="..." />`)
- Assets in `/apollo` converted build-time to transparent WebP/AVIF & looping animated WebP (`<120KB`) in `public/apollo/`.
- States: `waving` / `laugh_wave` (onboarding & pairing), `idle` / `blink` (default home/diet), `fire` (active streak), `flex` / `strong` (workout/PR), `sad` (after 19:00 without completion or nudged), `frozen` (streak reset).

---

## 7. Security & Performance Verification Plan

- **Security Tests (`security.md` Section 6):** Vitest suite testing IDOR across user/couple IDs (`403/404`), unauthenticated/forged cookies (`401`), Zod malformed/oversized payloads (`400`), Magic-Byte spoofed upload (`400`), CSRF origin mismatch (`403`), and 5x concurrent streak/reaction race conditions.
- **Unit Tests:** Deterministic + Gemini schema parser (`Formato-dieta-exemplo.md`, strength splits), streak/freeze rollover calculator.
- **Mobile & Slow-3G Verification:** Production Docker build + Playwright mobile viewport/slow-3G verification checking LCP, skeletons, Light/Dark modes, zero console errors, and PWA manifest/service worker registration.
- **Left to the builder:** Exact PT-BR microcopy, exact SVG path coordinates, and SQL migration file numbering.
