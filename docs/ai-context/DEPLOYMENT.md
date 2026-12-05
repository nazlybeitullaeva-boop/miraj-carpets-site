# Kilim — Deployment & Operations Guide

> **Hosting:** Vercel Hobby (`uzor-doma`, team `nazly`) · **Production URL:** https://uzor-doma.vercel.app
> **Database:** Neon Postgres (`mirazh-admin` via Vercel integration) · **Repo:** `nazlybeitullaeva-boop/miraj-carpets-site`

## 1. Critical Deployment Rules
1. **Production auto-deploys from `main`.** Every push or PR merge into `main` deploys immediately to https://uzor-doma.vercel.app.
2. **Work on feature branches + Pull Requests.** Pushing a branch creates a Vercel Preview URL for verification before merging into `main`.
3. **NEVER run `vercel --prod` from `C:\Users\h4lhar\Documents\ChatGPT\Сайт Ковры`!** That folder is 213 commits behind `origin/main` and caused an accidental production rollback on 2026-12-04.
4. **Never exceed 12 files in `api/`.** All 12 Vercel Hobby serverless function slots are full.
5. **If you add/change Tailwind utility classes** in HTML/JS, rebuild CSS before committing:
   ```powershell
   npm run build:css   # compiles assets/tailwind.in.css -> assets/site.css
   ```
6. **Local Vercel build verification on Windows:** Newer Vercel CLI versions hit `EPERM` symlink errors on Windows. Pin CLI v48:
   ```powershell
   npm ci && npm test
   npx --yes vercel@48.0.0 build --yes
   ```

## 2. Environment Variables (Vercel → Settings → Environment Variables)
Full annotated template is in `.env.example`. After editing any variable in Vercel, trigger **Deployments → Redeploy**.

| Group | Variables | Notes |
|---|---|---|
| **Core & Shop** | `SHOP_NAME=Kilim`, `SHOP_SLUG=mirazh`, `SITE_URL`, `PRICES_APPROVED`, `ORDER_TTL_DAYS=7` | `SITE_URL=https://uzor-doma.vercel.app` until custom domain is attached |
| **Database** | `DATABASE_URL` (or `POSTGRES_URL`) | Neon Postgres with TLS; schema (`lib/schema.cjs`) auto-initializes on first request |
| **Owner Auth & Cron** | `OWNER_API_TOKEN`, `OWNER_LOGIN`, `OWNER_PASSWORD_HASH`, `CRON_SECRET`, `SESSION_DAYS=14`, `ACCESS_RESET_AT` | `ACCESS_RESET_AT` (ISO timestamp) invalidates all older accounts/sessions/passkeys |
| **Storefront Contacts & Launch Gate** | `MANAGER_TELEGRAM`, `MANAGER_PHONE`, **`CUSTOMER_ASSISTANT=0`**, `AI_MANAGER_TELEGRAM`, `AI_MANAGER_PHONE` | **Keep `CUSTOMER_ASSISTANT=0`** for seasonal launch so buyers go directly to Кемаль (`@Kemal_Mark_X`, `+7 978 798-13-05`) |
| **Suppliers** | `SUPPLIER_LOGIN`, `SUPPLIER_PASSWORD` | Required in **both** Vercel (for `/api/product?img=` `kovry-opt.ru` proxy) and GitHub Actions Secrets (with `VERCEL_DEPLOY_HOOK`) |
| **Telegram** | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `OWNER_TELEGRAM_IDS`, `DEVELOPER_TELEGRAM_IDS`, `TELEGRAM_WEBHOOK_SECRET` | Webhook URL: `/api/telegram-webhook` (rewritten to `/api/catalog?hook=telegram`) |
| **Gemini / AI** | `GEMINI_API_KEY`, `GEMINI_BASE_URL`, `GEMINI_API_FORMAT`, `GEMINI_MODEL`, `GEMINI_CHAT_MODEL`, `GEMINI_COMPLEX_MODEL`, `GEMINI_IMAGE_MODEL`, `AI_DAILY_LIMIT=400`, `AI_GATEWAY_API_KEY`, `ROOM_PREVIEW`, `ROOM_PREVIEW_LIMIT_PER_IP=3`, `ROOM_PREVIEW_LIMIT_TOTAL=60` | If using `semantic-v1` in staging: `AI_PIPELINE=semantic-v1` (leave unset/`legacy` in prod) |
| **Push & Delivery** | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `CDEK_CLIENT_ID`, `CDEK_CLIENT_SECRET`, `CDEK_DEVELOPER_KEY`, `CDEK_MODE=test`, `SHIP_FROM_POSTCODE` | Web push for owner cabinet; CDEK optional |
| **Payments (OFF)** | `PAYMENT_MODE=test`, `LIVE_PAYMENTS_ENABLED=false`, `RECEIPTS_MODE=off`, `YOOKASSA_*` | **Do NOT enable live payments** without owner's IP/OOO/self-employed contract & 54-FZ tax codes |

## 3. Scheduled Jobs
- **Vercel Cron (`vercel.json`):** `17 4 * * *` (daily 04:17 UTC) → `GET /api/finance?cron=1` (protected by `CRON_SECRET`): reconciliation, reminders, back-in-stock checks.
- **GitHub Actions (`.github/workflows/sync-stock.yml`):** `23 3 * * *` (daily 06:23 MSK) + manual dispatch → imports `carpet.msk.ru` & `kovry-opt.ru`, runs `npm ci && npm test`, commits `data/catalog.json` if changed, calls `VERCEL_DEPLOY_HOOK`.

## 4. Custom Domain Switch (When Owner Buys Domain)
1. Add domain in Vercel → Settings → Domains & configure DNS at registrar.
2. Run `node scripts/set-domain.cjs https://<new-domain>` and commit updated references.
3. Set `SITE_URL=https://<new-domain>` in Vercel env and Redeploy.
4. Register `https://<new-domain>/sitemap.xml` in Yandex Webmaster and Google Search Console.

## 5. VPS Standalone Deployment (Alternative to Vercel)
Supported via `scripts/serve.cjs` (Node 22 + PostgreSQL + Caddy/nginx HTTPS, `PORT=3000`, `HOST=127.0.0.1`, `TRUST_PROXY=true`, `SCHEDULER=true`). Full systemd + Caddyfile recipe is in `docs/PAYMENTS.md` section 8.

## 6. Post-Deploy Smoke Checklist & Rollback
After every production deploy, verify:
1. Main page (`/`) loads cleanly, brand reads **Kilim**, `kovry-opt.ru` images load, filters & search work on mobile.
2. `/reviews` shows positive customer reviews with photos, lightbox works, no technical/PDF notes.
3. `/owner.html` login works, `Подключения` reflects expected green checks.
4. Contact buttons route to Кемаль (`@Kemal_Mark_X` / `+7 978 798-13-05`) while `CUSTOMER_ASSISTANT=0`.
5. **Rollback:** In Vercel → Deployments → select last known-good deployment → **Promote to Production** (or `git revert` on `main`). Because DB schema is additive-only, code rollbacks never lose data.
