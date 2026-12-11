# Kilim — Technical Architecture

> **Verified against:** `vercel.json`, `package.json`, `api/*.js`, `lib/*.cjs`, `lib/schema.cjs` at `5ce3685` (2026-12-05).

## 1. Stack & Platform Constraints
- **Runtime:** Node.js `>=22` (CommonJS `.cjs` modules in `lib/`, `.js` handlers in `api/`).
- **Frontend:** Vanilla HTML/CSS/JS — **no frontend framework**, **no external CDN scripts**.
  - `index.html` (~190 KB): full single-page storefront (markup + styles + JS inline), plus `assets/chat.js`, `assets/chat.css`, `assets/reviews.js`, `assets/review-view.js`, `assets/reviews.css`, `assets/mobile-ux.js`, `assets/pricing.js`, `assets/select.js`, `assets/site.css`, `assets/vendor/lucide.min.js`.
  - `owner.html` (кадр `#crm-shell`) + `assets/crm-app.js` (весь кабинет: главная, заказы, клиенты, переписки, каталог, ожидание поступления, финансы, инфраструктура, аналитика, ИИ, отзывы, сайт, настройки) + `assets/crm-workspace.css`, `assets/passkeys.js`. Прежние отдельные `assets/owner*.js`, `leads.js`, `customers.js`, `prices.js`, `stock.js`, `finance.js`, `feedback.js`, `ai-manager.js`, `ai-control.js`, `sales-rules.js`, `integrations.js`, `notify-center.js`, `owner-reviews.js` удалены: на них не ссылалась ни одна страница (мёртвый код).
  - **Tailwind CSS 3.4.17** precompiled locally: `assets/tailwind.in.css` → `assets/site.css` via `npm run build:css`. Must be rebuilt after adding any Tailwind utility class.
- **Hosting:** Vercel Hobby (`uzor-doma`, `framework: null`, `outputDirectory: "."`, `installCommand: "npm ci --omit=dev"`). Optional VPS standalone runner: `scripts/serve.cjs`.
- **HARD PLATFORM LIMIT — 12 Vercel Serverless Functions:** All 12 slots in `api/` are occupied. **Never create a new `.js` file in `api/`** — it breaks Vercel Hobby deployment. Add new endpoints as `action` branches in `api/catalog.js` or `?module=` routes in `api/workspace.js` + `vercel.json` rewrites.
- **Database:** Neon PostgreSQL (`DATABASE_URL` or `POSTGRES_URL`, TLS required). Tests use in-memory `pg-mem` (no network).
- **Dependencies (`package.json`):** `pg`, `sharp`, `@simplewebauthn/server`, `@simplewebauthn/browser`, `web-push`; devDependency: `pg-mem`.

## 2. Serverless Functions (`api/` — 12/12 used)
| File | Timeout | Purpose |
|---|---|---|
| `api/catalog.js` | **60s** (`vercel.json`) | Public catalog overlay (`GET`), Telegram webhook (`?hook=telegram`), reviews/order/photo `GET`, and all multiplexed `POST` actions (leads, chat, chat-poll, track, room-preview, feedback, CRM, stock, photos/videos, interiors, AI KB/stats/usage, sales rules, integrations, pricing). |
| `api/product.js` | default | Dynamic SSR SEO pages (`/catalog/:id/`, `/kovry/:slug/`), `/sitemap.xml`, and authenticated supplier image proxy (`?img=` with `sharp` WebP resizing). |
| `api/workspace.js` | default | Owner catalog health/missing-data audit (`GET`) + **Reviews router** (`?module=reviews` → `lib/reviews-handler.cjs`, serving `/api/reviews`, `/api/review-media`, `/reviews`). |
| `api/auth.js` | default | Owner/staff login (`scrypt`), HttpOnly sessions (14d), team RBAC (`owner`/`editor`/`viewer`), password change, `ACCESS_RESET_AT`. |
| `api/passkeys.js` | default | WebAuthn Face ID / fingerprint registration & login (`@simplewebauthn/server`). |
| `api/drafts.js` | default | Editorial product copy drafts, publish, audit trail, rollback. |
| `api/assistant.js` | default | Owner-cabinet AI product copy generator (Gemini). |
| `api/finance.js` | default | YooKassa orders/payments/refunds/analytics/CSV, notifications, web-push, daily Vercel cron (`?cron=1`, `17 4 * * *` UTC). |
| `api/payment.js` | default | Public YooKassa payment page API & webhook (`/api/yookassa-webhook`). Currently OFF. |
| `api/owner.js` | default | Margin/pricing calculator backend (`owner-calculator.html`). |
| `api/delivery.js` | default | CDEK tariff calculator (requires `CDEK_*` env vars). |
| `api/status.js` | default | Public feature flags (`PRICES_APPROVED`, payments status). |

## 3. URL Rewrites, Redirects & Security Headers (`vercel.json`)
- **Rewrites:**
  - `/api/reviews` → `/api/workspace?module=reviews`
  - `/api/review-media` → `/api/workspace?module=reviews&view=media`
  - `/reviews` & `/reviews/` → `/api/workspace?module=reviews&view=page`
  - `/api/telegram-webhook` → `/api/catalog?hook=telegram`
  - `/api/yookassa-webhook` → `/api/payment?hook=yookassa`
  - `/catalog/:id` & `/catalog/:id/` → `/api/product?id=:id`
  - `/kovry/:slug` & `/kovry/:slug/` → `/api/product?landing=:slug`
  - `/sitemap.xml` → `/api/product?sitemap=1`
- **Redirects:** `/kovry/kovry-krym` → `/kovry/kovry-rossiya/` (308); `/data/reviews.json` → `/api/reviews` (307).
- **Security:** Global `X-Frame-Options: DENY`, `HSTS`, `nosniff`, `COOP: same-origin`, `Permissions-Policy: microphone=(self)`. Strict CSP on `/`, `/owner*`, `/order.html` (no third-party JS CDNs). CSRF protection via `X-Requested-With: Mirazh` header (`auth.safeRequest`). Rate limiting via DB table `mirazh_login_limits` (`auth.limit`).

## 4. Database Schema (`lib/schema.cjs` — 31 tables, all prefixed `mirazh_`)
Auto-created on startup with `CREATE TABLE IF NOT EXISTS` (no migration runner; **additive-only rule**: never rename/drop tables or columns).
- **Auth & Audit (8):** `mirazh_users`, `mirazh_sessions`, `mirazh_login_limits`, `mirazh_passkeys`, `mirazh_challenges`, `mirazh_drafts`, `mirazh_publications`, `mirazh_audit`.
- **CRM & Leads (6):** `mirazh_leads` (`CHECK kind IN ('order','consult','coop')` — subtypes `waitlist`/`ask`/`callback` stored in `details.sub`), `mirazh_customers`, `mirazh_customer_leads`, `mirazh_visitor_customers`, `mirazh_lead_tokens`, `mirazh_events`.
- **Catalog, Media & Reviews (5):** `mirazh_photos`, `mirazh_settings` (KV store: `pricing`, `stock`, `manual`, `tg-bot`, `tg-business`, `notifications`, `sales-rules`), `mirazh_reviews`, `mirazh_review_media`, `mirazh_feedback`, `mirazh_cx_events` *(6 total including feedback/CX)*.
- **AI Manager & Telegram (8):** `mirazh_ai_cache`, `mirazh_ai_chats`, `mirazh_ai_messages`, `mirazh_ai_state`, `mirazh_ai_knowledge`, `mirazh_ai_log`, `mirazh_ai_usage`, `mirazh_tg_inbox`, `mirazh_tg_chat_lock` *(9 total)*.
- **Notifications (3):** `mirazh_notifications`, `mirazh_push_subs`, `mirazh_push_sent`.
- **Payments / YooKassa (5):** `mirazh_orders`, `mirazh_payments`, `mirazh_refunds`, `mirazh_payment_log`, `mirazh_webhooks`.

## 5. Core Backend Modules (`lib/`)
- **AI & Messaging:** `manager.cjs` (unified prompt/persona/facts), `ai.cjs` (consultant router, rules, offline fallback, catalog search, Gemini calls), `sitechat.cjs` (web chat wrapper), `telegram.cjs` (webhook, bot + Business + owner mode), `telegram-inbox.cjs` (durable inbox, burst grouping, per-chat DB lock), `telegram-interior.cjs` (room image analysis + try-on in TG), `owner-agent.cjs` (owner Telegram business analyst with tool calling & confirmation flow), `sales.cjs` (10-stage sales state machine & owner-editable rules), `escalation.cjs` (server-enforced handoff policy), `knowledge.cjs` (self-learning KB + built-in carpet expertise), `memory.cjs` (message log + archive retrieval), `chat-policy.cjs` (output guardrails & context window), `chatmedia.cjs` / `vision.cjs` (voice transcription & image parsing), `chatpay.cjs` (receipt OCR & payment reporting), `ai-log.cjs` & `ai-usage.cjs` (analytics & token tracking), `gemini.cjs` (Google Gemini + OpenAI-compatible reseller proxy adapter).
- **Storefront & Media:** `interiors.cjs` (AI interior generation), `room-preview.cjs` (customer room try-on), `stock.cjs` (stock overrides, manual products, owner photos/videos), `waitlist.cjs` (back-in-stock alerts), `seo.cjs` (SSR product/collection/landing pages + sitemap), `reviews.cjs` / `reviews-handler.cjs` / `review-page.cjs` / `review-page-handler.cjs` / `review-media-handler.cjs` (curated Avito reviews + owner moderation), `feedback.cjs` (post-order verified customer feedback).
- **Commerce & Platform:** `leads.cjs`, `crm.cjs`, `notify.cjs`, `auth.cjs`, `db.cjs`, `schema.cjs`, `commerce.cjs`, `payments/{config,core,yookassa}.cjs`.

## 6. Uncommitted Next-Gen AI Architecture (`kilim-ai-recovery` worktree)
Not yet merged into `main` (guarded by `AI_PIPELINE=semantic-v1`, OFF by default):
- Adds `lib/dialogue.cjs` and `lib/semantic-consult.cjs` for two-step structured semantic parsing → slot/quote verification → pre-ranking hard filtering → grounded source selection → verified rendering.
- See `docs/KILIM-SEMANTIC-REFACTOR.md` in `kilim-ai-recovery` and [`HANDOFF.md`](./HANDOFF.md) before merging.
