# Kilim — Completed Work & Project Progress

> Verified against `origin/main` (`5ce3685`), `kilim-ai-recovery`, and test suites as of **2026-12-05**.
> **Updated 2026-12-10 (Automation Sprint, branch `arena/18f7cc76-miraj-carpets-site`):** see §4 below and `REPORT-TZ-2026-12-10.md`.

## 1. Completed & Deployed on `origin/main` (`5ce3685`)
- **Storefront & Discovery (`index.html`, `assets/*`):**
  - Full Kilim rebrand (replaced «Мираж» / «Узор дома» in user-facing UI while preserving `mirazh_*` internals).
  - Catalog of 1,256 base supplier products / 7,029 size variants (Turkey, Iran, China), oval/rectangle card split (~1,600+ cards), runners priced per linear meter.
  - Natural-language search (`parseSearch`/`matchesQuery`: understands size, color, budget, shape, stop-words), multi-facet filters, selected filter chips, «Новинки» / «Премиум» / «Хиты» picks, persistent UI state (`localStorage`/`sessionStorage`).
  - Mobile-first UX (tested at iPhone 13 viewport), custom accessible selects (`assets/select.js`), compiled Tailwind 3 CSS (`assets/site.css`) with strict CSP (no CDNs).
  - Simplified no-payment checkout (Name + Phone, optional Email, delivery estimates, instant lead number `З-…`, 1-click order, callback, back-in-stock waitlist).
- **SEO & Image Performance (`api/product.js`, `lib/seo.cjs`):**
  - Dynamic SSR product pages (`/catalog/:id/`), regional/category/collection landing pages (`/kovry/:slug/`), `/sitemap.xml`, compressed `assets/og-cover.jpg` (170 KB).
  - Authenticated Sharp WebP image proxy (`api/product.js?img=`) for `kovry-opt.ru` and `carpet.msk.ru` with 30-day CDN caching.
- **Reviews & Verified Feedback (`lib/reviews*.cjs`, `lib/feedback.cjs`, `scripts/import-avito-pdf.py`):**
  - Imported 137 Avito reviews (126 photos) into `data/reviews.json`; curated 130 positive reviews (125 photos) with full source text and 7 hidden negative reviews (`22af917`).
  - Public `/reviews` page + `/api/reviews` + `/api/review-media` multiplexed through `api/workspace.js?module=reviews` (staying within 12-function Vercel Hobby cap), lightbox, zero technical/PDF notes, owner moderation in cabinet.
  - Post-order verified customer feedback & CX events (`mirazh_feedback`, `mirazh_cx_events`).
- **Owner Cabinet, Auth & CRM (`owner.html`, `api/auth.js`, `api/passkeys.js`, `api/catalog.js`, `lib/crm.cjs`, `lib/leads.cjs`):**
  - Multi-user RBAC (`owner`, `editor`, `viewer`), scrypt passwords, HttpOnly sessions (14d), WebAuthn passkeys/Face ID, `ACCESS_RESET_AT` global revocation, owner password change.
  - Leads management (statuses, buyer chat notifications `tellBuyer`, manual payment confirmation `lead-paid`, reply-to-buyer `lead-reply` with KB auto-learning, delete canceled leads).
  - Customer CRM (phone/visitor stitching, browsing event history, private buyer order link `/order.html`, notes).
  - Live per-m² collection pricing editor, stock overrides, manual products, owner photos/videos, editorial copy drafts + Gemini copy assistant + audit/rollback.
  - Notification center (DB + Telegram + Web Push VAPID) & integrations health dashboard (`action: 'integrations'`, `action: 'ai-check'`).
- **Suppliers & Payments (`scripts/import_suppliers.py`, `.github/workflows/sync-stock.yml`, `lib/payments/*`):**
  - Dual-supplier Bitrix scraper (`kovry-opt.ru`, `carpet.msk.ru`) with 60% drop safety guard and sold-out status preservation; daily GitHub Actions workflow (`06:23 MSK`).
  - Complete YooKassa payment/refund/54-FZ receipt/reconciliation/analytics module (`api/finance.js`, `api/payment.js`, `payment.html`) — tested and intentionally disabled per business rules.
- **AI Manager & Telegram (`lib/ai.cjs`, `lib/manager.cjs`, `lib/telegram.cjs`, `lib/owner-agent.cjs`, `lib/sales.cjs`, `lib/escalation.cjs`, `lib/knowledge.cjs`, `lib/memory.cjs`):**
  - Unified manager persona across site chat (Telegram-style UI with voice + up to 4 photos + IndexedDB history), Telegram Bot, and Telegram Business (12h owner auto-pause).
  - 10-stage sales state machine, owner-editable sales rules, self-learning KB, built-in carpet expertise, offline rule/catalog fallback, server-enforced escalation, AI analytics (`mirazh_ai_log`) & token tracking (`mirazh_ai_usage`).
  - Durable Telegram inbox (`mirazh_tg_inbox`) with `update_id` deduplication, burst grouping, per-chat lock (`mirazh_tg_chat_lock`), room photo analysis + try-on in Telegram (`lib/telegram-interior.cjs`).
  - Owner business-analyst bot mode (`lib/owner-agent.cjs`) + developer relay (`DEVELOPER_TELEGRAM_IDS`).
- **Seasonal Launch Guard (`5ce3685`, 2026-12-04):**
  - Added `CUSTOMER_ASSISTANT=0` default gate routing all customer consultations directly to Кемаль (`@Kemal_Mark_X` / `+7 978 798-13-05`), verified with `tests/customer-contact.test.cjs` (**167/167 tests passing**).

## 0. Production audit (2026-12-10, `arena/754d900d-miraj-carpets-site`)
Полный отчёт: `docs/ai-context/REPORT-AUDIT-2026-12-10.md`. Коротко: `npm test` 380/380, `npm run test:sync` 35/35; добавлены защита импорта по каждому поставщику, понятное падение без секретов, уведомление владельцу о сбое, согласованные счётчики витрины; шаблонные «интерьеры» убраны из кода витрины и SSR-карточек (на VPS ещё не опубликованы). Публичный сайт — VPS 150.241.85.47, не Vercel; интерьеры не сгенерированы; живые диалоги и Telegram не проверялись из песочницы.

## 1a. Collection intake in Telegram (2026-12-10)
- **`lib/collection-intake.cjs` + `lib/collection-specs.cjs`:** new collections from the daily supplier import are announced once in Telegram; Kemal sees the supplier's original photos (through `/api/product?img=`), picks individual models, names the retail price per m², answers the characteristics questions (known supplier data offered for confirmation), gets a short summary and publishes only after «да». Unselected models are hidden, the price list gets exactly one confirmed row, characteristics are stored in `mirazh_settings.collection-specs` and merged into the storefront (`index.html`) and the AI manager (`lib/ai.cjs`).
- **Assortment commands:** «новые коллекции», «покажи …», «цена … N», «скрой/верни …», «ассортимент» — all with deterministic parsing and explicit confirmation. Buyers can never reach this mode.
- **Import report:** `scripts/import_report.py` adds `newCollections` (collection = supplier property `KOLLEKTSIYA`, never the product name) and no prices; `/api/finance?cron=1` announces them.
- **CI:** `npm run test:sync` gates the daily stock sync (catalogue, pricing, intake, import report). The full suite is reported but no longer blocks stock updates.
- Tests: `tests/collection-intake.test.cjs`, `tests/collection-intake-telegram.test.cjs`, `tests/import-report.test.cjs`; docs: `docs/ASSORTMENT-TELEGRAM.md`.

## 2. Implemented Locally by Codex — NOT Yet Committed/Merged (`kilim-ai-recovery`, 2026-12-04/05)
- **`AI_PIPELINE=semantic-v1` refactor** (`lib/dialogue.cjs`, `lib/semantic-consult.cjs`, `docs/KILIM-SEMANTIC-REFACTOR.md`, `scripts/evaluate-semantic.cjs`, `scripts/score-semantic.cjs`, `tests/semantic-*.cjs`): structured semantic parsing, quote-verified slot updates, pre-ranking hard filters, multi-intent coverage. Passes **327/327** unit tests locally; heavy live benchmark (`semantic-heavy-dec05.json`) hit 100% primary intent & 100% context retention with 0% fallback.
- **Room Preview («Примерить в моей комнате») hardening** (`lib/room-preview.cjs`, `index.html`, `tests/room-audit.test.cjs`, `tests/e2e/room-audit.cjs`): strict image/base64/Sharp validation, 50s `AbortSignal` deadline, accurate availability check for text-only reseller keys, desktop & mobile unconfigured UX explanation.

## 3. Agent Memory & Onboarding Setup (2026-12-05, Antigravity)
- Audited all 4 local git worktrees, remote branches, live code, DB schema, supplier data, and recent Codex audit outputs.
- Created clean permanent worktree `C:\Users\h4lhar\Documents\miraj-carpets-site` on branch `kilim/ai-context` from `origin/main` (`5ce3685`).
- Established persistent memory under `docs/ai-context/` + `AGENTS.md` + `GEMINI.md` + `.agents/rules/kilim-session-context.md`.

## 4. Automation Sprint (2026-12-10, `arena/18f7cc76-miraj-carpets-site`)
- **Baseline fixed (`dcd96db`):** all 15 previously failing tests repaired — extractReferences size/spelling guards, cache-hit TDZ crash, 12-stage funnel labels, prompt budgets, discount line format, manager КРАТКОСТЬ section, gemini model-id validation, pickMedia caps, readyToPick size-only. `npm test` → 360/360.
- **ТЗ §1–§14 (`f0b6c9b`):** hot buyer handover (`lib/hot.cjs`, exact §9 line, no contact/requisite collection, open-order reuse), compact §8 owner alert with photo + 2 URL buttons (schema `photo`/`reply_markup`), new-collection pipeline (`lib/new-collections.cjs`: raw-catalog detection, baseline/dedupe/decisions, one batch DM with exactly 5 buttons, callback owner-authz in `telegram.cjs`, mandatory §3 price-per-m² question with live verification + audit undo), plain-text owner controls (price/undo/«новые коллекции»/stock tool behind «да»), sync cron → `0 1 * * *` + vercel `15 1 * * *` collections cron. New `tests/tz-automation.test.cjs`. **`npm test` → 365/365.**
- **Known blocker:** supplier secrets (`SUPPLIER_LOGIN`/`SUPPLIER_PASSWORD`/`VERCEL_DEPLOY_HOOK`) are absent — the daily sync has failed at the login prompt for 10+ days (pre-existing; reproduction in `REPORT-TZ-2026-12-10.md` §1).


## 2026-12-31 — ByteUp developer attribution
- Added a 12 px, responsive, accessible footer credit to customer-facing templates (home, reviews, all landing/collection and product pages, order/payment). Instagram link opens in a new tab; no catalog, stock, sync or SEO metadata changes.
- Local Chrome checks: 24/24 (8 routes at 320, 390, 1440 px); production deployment still requires VPS access.
