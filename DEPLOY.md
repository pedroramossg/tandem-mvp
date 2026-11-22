# Guia de Deploy — Tandem

## Opção 1 — Deploy 100% Gratuito (R$ 0/mês): Vercel + Neon + Upstash + Cloudflare R2 + cron-job.org

Você **não precisa separar front-end e back-end** (não use Render separado + Vercel): o Next.js App Router na Vercel já hospeda tanto o app quanto todas as rotas `/api/*`.

Além disso, quando `VERCEL=1` ou `PUSH_DELIVERY_MODE=inline` está ativo:
- **Cutucadas, novos posts, comentários e reações** enviam a notificação **Web Push na hora** direto pela requisição HTTP — **sem precisar de worker 24h pago**.
- **Lembretes de refeição, aviso de streak às 20h e virada da meia-noite** rodam pela rota `/api/internal/cron/notifications`, chamada gratuitamente a cada 30 minutos pelo **cron-job.org**.

### Serviços gratuitos necessários (todos com free tier sem custo mensal)
1. **Vercel (Hobby)**: App + APIs (`/api/*`) + HTTPS automático obrigatório para PWA e iOS Web Push.
2. **Neon (PostgreSQL Free)**: Banco Postgres gerenciado.
   - Copie a **Connection String** (com `?sslmode=require`) para `DATABASE_URL`.
3. **Upstash (Redis Free)**: Cache do feed/sessão e deduplicação dos lembretes.
   - Copie a **Redis URL (`rediss://...`)** para `REDIS_URL`.
4. **Cloudflare R2 (Free: 10 GB/mês, 0 egress)**: Armazenamento privado de avatares e fotos de refeições/treinos (a Vercel tem disco efêmero).
   - Crie um bucket privado (ex.: `tandem-media`).
   - Crie um **API Token (Object Read & Write)** no R2 para obter `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` e o endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`.
5. **cron-job.org (Free)**: Dispara o agendamento a cada 30 minutos sem precisar do plano Pro da Vercel.

### Passo a passo na Vercel
1. Acesse **vercel.com → Add New Project** e importe o repositório `pedroramossg/tandem-mvp`.
2. Em **Settings → Build and Deployment → Build Command**, defina `npm run vercel-build` (ou mantenha o padrão se já rodar `npm run migrate` antes do deploy) — esse script executa `npm run migrate` automaticamente no Neon durante o build e compila o Next.js.
3. Em **Settings → Environment Variables** (Production), configure:
   - `NODE_ENV=production`
   - `NEXT_PUBLIC_APP_URL=https://<seu-projeto>.vercel.app` (atualize após o 1º deploy caso mude a URL)
   - `TRUST_PROXY=true`
   - `PUSH_DELIVERY_MODE=inline`
   - `DB_POOL_MAX=3`
   - `DATABASE_URL=<URL Neon ?sslmode=require>`
   - `REDIS_URL=<URL rediss:// Upstash>`
   - `SESSION_SECRET=<mesmo valor do seu .env ou openssl rand -hex 32>`
   - `TANDEM_INVITE_SECRET=<mesmo valor do seu .env ou openssl rand -hex 32>`
   - `CRON_SECRET=<gere com: openssl rand -hex 32>`
   - `VAPID_PUBLIC_KEY=<sua VAPID_PUBLIC_KEY do .env>`
   - `VAPID_PRIVATE_KEY=<sua VAPID_PRIVATE_KEY do .env>`
   - `VAPID_SUBJECT=mailto:seuemail@dominio.com`
   - `STORAGE_DRIVER=s3`
   - `S3_BUCKET=<nome-do-bucket-r2>`
   - `S3_REGION=auto`
   - `S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com`
   - `S3_ACCESS_KEY_ID=<chave R2>`
   - `S3_SECRET_ACCESS_KEY=<segredo R2>`
   - `S3_FORCE_PATH_STYLE=true`
   - `GEMINI_API_KEY=<opcional, para dicas/nutrição com Gemini>`
4. Faça o deploy na Vercel (`Deploy` / `Redeploy`).

### Passo a passo no cron-job.org (notificações automáticas + rollover)
1. Crie uma conta gratuita em **cron-job.org → Create Cronjob**.
2. **URL**: `https://<seu-projeto>.vercel.app/api/internal/cron/notifications`
3. **Execution schedule**: Custom / Every 30 minutes (`0,30 * * * *`, minutos `0` e `30` de cada hora).
4. Em **Advanced → Headers**, adicione:
   - Key: `Authorization`
   - Value: `Bearer <mesmo valor de CRON_SECRET da Vercel>`
5. **Request method**: `GET` → Salve e clique em **Test run** (deve retornar HTTP `200` com `ok: true`).

---

## Opção 2 — Railway (App + Worker 24h com volume local)

Se no futuro quiser rodar o worker BullMQ dedicado (`npm run worker`) sem R2/cron externo:
1. Crie um projeto no Railway com **PostgreSQL**, **Redis**, Service `web` (com Volume em `/data/uploads`) e Service `worker` (`npm run worker`).
2. Use `STORAGE_DRIVER=local`, `UPLOAD_DIR=/data/uploads`, `PUSH_DELIVERY_MODE=queue` e `TRUST_PROXY=true`.

## Opção 3 — VPS / Coolify com `docker-compose.yml` + HTTPS

1. Copie `.env.example` para `.env`, preencha `NEXT_PUBLIC_APP_URL`, `TRUST_PROXY=true`, `SESSION_SECRET`, `TANDEM_INVITE_SECRET` e chaves VAPID.
2. Execute `docker compose up -d --build` atrás de Nginx/Caddy/Cloudflare com TLS (`https://`).

---

## Checklist final para testar no iPhone (Pedro + namorada)
1. Abra `https://<seu-projeto>.vercel.app` no **Safari** do iPhone (sem modo privado).
2. Siga o guia na tela: **Compartilhar → Adicionar à Tela de Início**.
3. Feche o Safari e abra o **ícone do Tandem na Tela de Início**.
4. Crie a conta ou entre com o código do casal e toque em **Ativar notificações** no Perfil.
5. Envie uma **Cutucada** na aba **Tandem** — a notificação Web Push chega direto no iPhone do par!
