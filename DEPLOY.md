# Guia Rápido de Deploy — Tandem

## Por que Railway (ou VPS com Docker Compose) em vez de Vercel?
O Tandem usa **4 serviços integrados** (`docker-compose.yml`):
1. **Web (`app`)**: Next.js App Router + upload local em `/data/uploads`
2. **Worker (`npm run worker`)**: processo contínuo BullMQ que dispara lembretes de refeição, risco de streak às 20h, cutucadas e notificações do feed/comentários
3. **PostgreSQL 16** (`DATABASE_URL`)
4. **Redis 7** (`REDIS_URL`)

---

## Opção A — Deploy no Railway (Mais rápido, HTTPS automático para PWA + Push iOS)

1. Suba o repositório no GitHub (`git push origin main`).
2. Crie um **Novo Projeto** no Railway e adicione:
   - **Database → PostgreSQL**
   - **Database → Redis**
   - **Service 1 (`web`) → GitHub Repo** (usa `railway.json` + `Dockerfile` automaticamente):
     - Adicione um **Volume** montado em `/data/uploads`
     - Gere o domínio público HTTPS em **Settings → Networking → Generate Domain**
   - **Service 2 (`worker`) → mesmo GitHub Repo**:
     - Em **Settings → Deploy → Custom Start Command**, defina: `npm run worker`
     - Remova qualquer `preDeployCommand` duplicado no worker (ou deixe apenas no `web`).
3. Configure as variáveis de ambiente nos serviços **web** e **worker**:
   - `NODE_ENV=production`
   - `NEXT_PUBLIC_APP_URL=https://<seu-dominio-railway>.up.railway.app`
   - `TRUST_PROXY=true`
   - `DATABASE_URL=${{Postgres.DATABASE_URL}}`
   - `REDIS_URL=${{Redis.REDIS_URL}}`
   - `SESSION_SECRET=<gere 64 chars aleatorios: openssl rand -hex 32>`
   - `TANDEM_INVITE_SECRET=<sua chave secreta do casal>`
   - `VAPID_PUBLIC_KEY=<sua chave publica gerada via npm run vapid:gen>`
   - `VAPID_PRIVATE_KEY=<sua chave privada gerada via npm run vapid:gen>`
   - `VAPID_SUBJECT=mailto:seuemail@dominio.com`
   - `STORAGE_DRIVER=local`
   - `UPLOAD_DIR=/data/uploads`
   - `GEMINI_API_KEY=<opcional, para streaming Gemini>`

---

## Opção B — VPS / Coolify com `docker-compose.yml` + HTTPS
1. Clone o repositório, copie `.env.example` para `.env`, preencha `NEXT_PUBLIC_APP_URL=https://seu-dominio.com`, `TRUST_PROXY=true`, `SESSION_SECRET`, `TANDEM_INVITE_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT`.
2. Suba com `docker compose up -d --build` e aponte Nginx/Caddy/Cloudflare com TLS (`https://`) para a porta `3000`.

---

## Checklist final para testar com sua namorada no iPhone
1. Acesse o link `https://...` (ou `https://.../login?code=SEU_CODIGO`) no **Safari** do iPhone.
2. Siga o guia na tela (**Compartilhar → Adicionar à Tela de Início**).
3. Abra o **ícone do Tandem na Tela de Início** (modo app).
4. Crie a conta com o código do casal (já pareia automaticamente!) e clique em **Ativar notificações**.
