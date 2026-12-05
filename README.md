<div align="center">

# 🐾 Tandem

**Treino, dieta, hidratação e constância diária — solo ou em dupla.**

[![Next.js](https://img.shields.io/badge/Next.js-15.2-black?style=flat-square&logo=next.js)](https://nextjs.org/)
[![Swift](https://img.shields.io/badge/Swift-6.0-F05138?style=flat-square&logo=swift&logoColor=white)](https://swift.org/)
[![iOS](https://img.shields.io/badge/iOS-18.0%2B-007AFF?style=flat-square&logo=apple&logoColor=white)](https://developer.apple.com/ios/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Redis-7-DC382D?style=flat-square&logo=redis&logoColor=white)](https://redis.io/)
[![Gemini AI](https://img.shields.io/badge/Gemini_AI-Streaming_SSE-8E75B2?style=flat-square&logo=googlegemini&logoColor=white)](https://ai.google.dev/)

*Um ecossistema completo com **App Nativo iOS (SwiftUI + WidgetKit + ActivityKit)**, **PWA Web** e **API Zero-Trust** em Next.js + PostgreSQL + Redis, guiado pelo mascote animado **Apollo**.*

</div>

---

## ✨ Visão Geral

O **Tandem** nasceu para resolver o maior problema de quem treina e faz dieta: **manter a consistência depois da segunda semana**.

Em vez de planilhas soltas ou apps genéricos, o Tandem combina:
- **Acompanhamento solo ou em dupla (Couple Mode):** metas compartilhadas, sequência diária (*streak*) com escudos de proteção, placar semanal e cutucadas (*nudges*) em tempo real.
- **Apollo — Mascote Vivo:** um golden-shepherd animado em WebP que reage ao seu ritmo diário (`laugh_wave`, `fire`, `flex`, `blink`, `frozen`, `cry`), presente da splash screen aos cards de conquista.
- **Planejamento Inteligente com IA (Gemini SSE):** geração e ajuste de cardápios e fichas de treino via *Server-Sent Events* com validação estrita por Zod e fallback determinístico.
- **Experiência Nativa Apple:** app iOS 18+ em **Swift 6** (`@MainActor` + strict concurrency), integração com **Apple Saúde (HealthKit)**, **Live Activities** na Tela Bloqueada, **Dynamic Island** com timer de descanso e **Widgets** na Tela Inicial e Bloqueada.

---

## 📱 Funcionalidades Principais

### 1. Hub `Hoje` & Sequência Diária
- **Hero Stage com Apollo:** pontuação de ritmo diário, anéis de progresso para **Dieta**, **Água** e **Treino**, e barra conectada dos últimos 7 dias.
- **Hidratação Tátil:** medidor líquido com atalhos rápidos (`+250 ml`, `+500 ml`) sincronizado com as metas diárias.
- **Modo Dupla:** visualize o streak compartilhado, compare check-ins e envie cutucadas para manter o par ativo.

### 2. Treinos Multimodais (`Musculação`, `Cardio`, `Jiu-Jitsu`)
- **Carrossel de Fichas:** seleção horizontal de treinos da semana com visualização rápida de exercícios, séries, repetições e último volume registrado (`kg`).
- **Sessão Ativa + Timer de Descanso:** registro de séries, cargas e repetições em tempo real com **Live Activity** e **Ilha Dinâmica** mostrando contagem regressiva em laranja e barra segmentada de séries concluídas.
- **Construtor & Importadores:** criação manual, gerador inteligente de rotina (`SmartWorkoutGenerator`), biblioteca curada, leitura por foto (OCR) e importação de histórico CSV do **Hevy**.
- **Cardio & Jiu-Jitsu:** sessões rápidas configuráveis (corrida, bike, natação, Gi/No-Gi com timer de rounds).

### 3. Dieta & Catálogo Alimentar
- **Registro Estruturado e Livre:** controle de calorias e macronutrientes (`P / C / G`), refeições livres semanais e substituições baseadas no catálogo TACO.
- **Geração de Cardápio via SSE:** criação de planos alimentares personalizados com streaming progressivo e validação rígida de schema.

### 4. Espaço `Tandem` (Social & Competição)
- **Feed Compartilhado:** publicação automática e manual de treinos, refeições e marcos de sequência com suporte a fotos, reações e comentários.
- **Cards de Story:** geração de cards compartilháveis com o mascote Apollo para redes sociais.
- **Placar Semanal:** duelo saudável de pontos entre os dois integrantes da dupla.

### 5. Integrações, Widgets & Onboarding Adaptativo
- **Onboarding Orientado a Conversão:** identifica modo de uso (solo/dupla), objetivos em 90 dias, maior obstáculo atual e frequência semanal, adaptando dinamicamente metas e lembretes antes da criação da conta.
- **Central de Integrações:** conexão nativa com **Apple Saúde (HealthKit)** (passos, calorias ativas, treinos), importação **Hevy CSV**, status de **Live Activities** e lista de espera para **Garmin Connect** e **Strava**.
- **Widgets (`TandemWidgets`):** suporte a `.systemSmall`, `.systemMedium`, `.accessoryCircular` e `.accessoryRectangular` com deep links diretos (`tandem://today`, `tandem://workout`, `tandem://diet`).

---

## 🏗️ Arquitetura

```mermaid
flowchart LR
    subgraph Clients["Clientes"]
        iOS["📱 App iOS Nativo\nSwift 6 · SwiftUI\nTandemCore · WidgetKit"]
        PWA["🌐 Web PWA\nNext.js 15 · React 19\nTailwind CSS v4"]
    end

    subgraph Backend["Backend & API (Next.js App Router)"]
        API["🔐 API Routes + Zod\nAuth · Today · Diet\nWorkouts · Social · Uploads"]
        AI["✨ Gemini AI (@google/genai)\nStreaming SSE"]
        Push["🔔 Push Dispatch\nWeb Push (VAPID) · APNs"]
    end

    subgraph Infra["Dados & Filas"]
        PG[("🐘 PostgreSQL 16\nSQL Migrations (001–006)")]
        RD[("⚡ Redis 7\nRate Limit · BullMQ")]
        WK["⚙️ BullMQ Worker\nLembretes & Jobs Assíncronos"]
        FS["🗂️ Media Storage\nLocal Volume / S3"]
    end

    iOS -->|"Bearer Token + Refresh"| API
    PWA -->|"HTTP-Only Session + CSRF"| API
    API --> AI
    API --> PG
    API --> RD
    API --> FS
    RD --> WK
    WK --> Push
```

---

## 🛠️ Stack Tecnológica

| Camada | Tecnologias |
| :--- | :--- |
| **App iOS** | Swift 6.0 (Strict Concurrency), SwiftUI, SwiftData/Keychain, HealthKit, WidgetKit, ActivityKit, `KubaiIcons`, XcodeGen |
| **Core Swift** | `TandemCore` Swift Package (Models, Networking, Auth, Diet, Workout, SmartWorkoutGenerator, HevyCSVParser) |
| **Web / PWA** | Next.js 15.2 (App Router), React 19, TypeScript 5.7, Tailwind CSS 4, Motion 12, TanStack Virtual |
| **Backend & Segurança** | Route Handlers, Argon2, Zod, CSRF + Auth Guards, Bearer Token + Refresh Rotation, OpenTelemetry |
| **IA & Streaming** | `@google/genai` (Gemini), SSE Frame Streaming com fallback determinístico |
| **Banco & Filas** | PostgreSQL 16 (`pg`, migrations SQL puras em `sql/`), Redis 7 (`ioredis`), BullMQ (`worker`) |
| **Testes** | Vitest (unit/security/IDOR/concurrency/schema), Playwright (E2E), Swift Testing (`TandemCoreTests`) |

---

## 📂 Estrutura do Repositório

```text
Tandem/
├── ios/
│   ├── project.yml                      # Spec XcodeGen (targets Tandem + TandemWidgets)
│   ├── Shared/                          # WorkoutActivityAttributes compartilhado
│   ├── Packages/TandemCore/             # Swift Package: API client, Auth, Models, Diet, Workout
│   ├── Tandem/
│   │   ├── App/                         # RootView, SplashScreenView, TandemApp
│   │   ├── DesignSystem/                # TandemTheme, ApolloMascotView, TandemIcon, StreakRingView
│   │   ├── Features/                    # Auth, Onboarding, Today, Diet, Workout, Tandem, Profile
│   │   └── Services/                    # HealthKitSyncManager, NotificationReminderService, RestTimerService
│   └── TandemWidgets/                   # WorkoutLiveActivity (Dynamic Island) + TandemDailyWidget
├── src/
│   ├── app/
│   │   ├── (auth)/ & (app)/             # Páginas PWA (Hoje, Dieta, Treino, Tandem, Perfil)
│   │   └── api/                         # Endpoints REST + SSE (auth, couple, today, diet, workouts, social, push, uploads)
│   ├── components/                      # Componentes React do PWA e mascote Apollo
│   ├── lib/                             # ai, cache, catalog, db, diet, push, security, streak, workouts
│   └── worker/                          # Worker BullMQ para filas e notificações
├── sql/                                 # Migrations SQL incrementais (001_init.sql ... 006_ios_and_public_readiness.sql)
├── tests/                               # Suítes Vitest (auth, IDOR, uploads, streak, schema, iOS readiness) & E2E
├── docs/architecture/                   # Documentação arquitetural (iOS App Store Readiness)
├── docker-compose.yml                   # Orquestração completa: postgres, redis, migrate, app, worker
└── package.json
```

---

## 🚀 Como Rodar Localmente

### Pré-requisitos
- **Backend / PWA:** Node.js 20+, Docker & Docker Compose
- **App iOS (macOS):** Xcode 16+, [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`), Swift 6

---

### 1. Subir Backend, Banco e Worker com Docker

1. Clone o repositório e crie seu `.env` a partir do exemplo:
   ```bash
   cp .env.example .env
   ```
2. Configure ao menos `SESSION_SECRET` e `TANDEM_INVITE_SECRET` no `.env` (opcionalmente `GEMINI_API_KEY` para geração via IA).
3. Suba todos os serviços (`postgres` na porta `5433`, `redis` na `6380`, `migrate`, `app` na `3000` e `worker`):
   ```bash
   docker compose up -d --build
   ```
   A aplicação e API ficarão acessíveis em `http://localhost:3000`.

<details>
<summary>Desenvolvimento local sem container para o Next.js (usando apenas Postgres + Redis do Docker)</summary>

```bash
docker compose up -d postgres redis
npm install
npm run migrate
npm run dev      # Servidor Next.js em http://localhost:3000
npm run worker   # Em outro terminal, para processar filas BullMQ
```

</details>

---

### 2. Rodar o App iOS Nativo no Simulador

O projeto Xcode é gerado a partir de `ios/project.yml` (que define `TANDEM_API_BASE_URL=http://localhost:3000` em `Debug`).

1. Gere o `.xcodeproj`:
   ```bash
   xcodegen generate --spec ios/project.yml
   ```
2. Compile para o simulador iOS (ajuste o destino para um simulador disponível no seu Xcode):
   ```bash
   xcodebuild \
     -project ios/Tandem.xcodeproj \
     -scheme Tandem \
     -configuration Debug \
     -destination 'platform=iOS Simulator,name=iPhone 16 Pro' \
     -derivedDataPath ios/DerivedData \
     CODE_SIGN_IDENTITY="-" \
     build
   ```
   Ou abra diretamente `ios/Tandem.xcodeproj` no Xcode e pressione `Cmd + R`.

---

## 🧪 Testes & Verificação

### Backend / Web (Vitest + TypeScript + Playwright)
```bash
npm run typecheck    # Checagem estrita de tipos TypeScript
npm test             # Suíte Vitest (auth, IDOR, uploads, streak concurrency, AI parser, iOS contracts)
```

### Core iOS (`TandemCore` Swift Package)
```bash
swift test --package-path ios/Packages/TandemCore -Xswiftc -warnings-as-errors
```
Cobre 57 testes em 8 suítes: decodificação de contratos da API, rotação de refresh token em 401, parser SSE, `SmartWorkoutGenerator`, `HevyCSVParser`, catálogo alimentar e branching de onboarding.

---

## 🔒 Segurança & Privacidade

- **Sessões & Tokens:** senhas com hash **Argon2**, sessões HTTP-Only com proteção **CSRF** na Web e **Bearer Tokens armazenados no Apple Keychain** no iOS com rotação segura em `/api/auth/refresh`.
- **Autorização Estrita:** validação de payloads com **Zod (`.strict()`)**, checagem de propriedade em recursos do usuário/casal (prevenção de IDOR) e limites de taxa distribuídos no **Redis**.
- **Rotas Legais Integradas:** páginas dedicadas de Privacidade (`/privacidade`) e Termos de Uso (`/termos`) servidas pelo próprio app.

---

## 📄 Licença

Projeto privado em desenvolvimento ativo. Consulte os mantenedores antes de redistribuir.

