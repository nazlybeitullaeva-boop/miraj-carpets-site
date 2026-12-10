# Kilim — Active Task Board

> **Client delivery deadline:** 2026-12-06 (tomorrow!)
> **Current date:** 2026-12-05

## P0 — Must Complete Before Delivery (2026-12-06)

### 1. Code & Worktree Consolidation
- [ ] **Merge persistent AI context (`kilim/ai-context`) into `main` via PR** (after user confirms).
- [ ] **Triage and cherry-pick `room-preview` hardening from `kilim-ai-recovery` into a clean PR on `main`:**
  - `lib/room-preview.cjs`: strict MIME/base64/Sharp decode checks, `MAX_ROOM_BYTES=2800000`, 50s `AbortSignal.timeout`, accurate `enabled()` check (`interiors.configured() || ROOM_PREVIEW === 'gateway'` so text-only reseller keys don't expose a broken try-on button!).
  - `index.html`: visible explanation when room preview is unconfigured + UX fixes.
  - `tests/room-audit.test.cjs`, `tests/room-preview.test.cjs`, `tests/e2e/room-audit.cjs`, `tests/e2e/room.cjs`.
  - **Important:** `kilim-ai-recovery` is based on `22af917` (1 commit behind `origin/main` `5ce3685`), so keep `5ce3685` (`CUSTOMER_ASSISTANT=0` seasonal routing) intact when merging!
- [ ] **Decide fate of `AI_PIPELINE=semantic-v1` (uncommitted in `kilim-ai-recovery` / `kilim-semantic-qa`):**
  - Either commit & preserve on a dedicated remote feature branch (`feat/semantic-v1`, keeping `AI_PIPELINE` OFF by default) OR merge behind feature flag after resolving `5ce3685` rebase so Codex's work is safely backed up in GitHub.
- [ ] **Archive/stop using stale `C:\Users\h4lhar\Documents\ChatGPT\Сайт Ковры`** (or reset it only after confirming nothing unique remains in its legacy uncommitted diff — e.g. check `lib/integrations.cjs`, `assets/catalog-design.css`, `assets/storefront.css` against `origin/main`).

### 2. Pre-Launch Verification on Production (`https://uzor-doma.vercel.app`)
- [ ] **Run full E2E Playwright suite** (`bash tests/e2e/run.sh`) against clean branch and verify desktop + iPhone 13 flows.
- [ ] **Live smoke check on production:**
  - Storefront title/branding shows **Kilim** everywhere (main page, `/reviews`, `/owner.html`, `/catalog/:id/`).
  - All Telegram/contact buttons route to **Кемаль** (`@Kemal_Mark_X` / `+7 978 798-13-05`), and `CUSTOMER_ASSISTANT` stays `0` unless explicitly approved.
  - Lead submission (order / consult / callback / waitlist) saves to Neon DB and reaches owner cabinet + Telegram notifications.
  - `kovry-opt.ru` photos load cleanly (Iran & China carpets visible and mixed into storefront).
  - `/reviews` displays 130 positive reviews + photos with zero technical/PDF copy and working lightbox.
  - Remove any test leads from production CRM before handoff (`Заявки` → отменить → `Удалить навсегда`).

### 3. Owner-Side Operational Readiness (Coordinate with Кемаль)
- [ ] **Trigger `Sync supplier stock` GitHub Action** (verify secrets `SUPPLIER_LOGIN`, `SUPPLIER_PASSWORD`, `VERCEL_DEPLOY_HOOK` are configured) — last catalog import was `2026-11-28`.
- [ ] **Confirm Vercel env vars:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` (owner notifications), `MANAGER_TELEGRAM`, `MANAGER_PHONE`, `SUPPLIER_LOGIN`, `SUPPLIER_PASSWORD`, `CRON_SECRET`, `VAPID_*`.
- [ ] **Confirm image-generation provider** if «Примерить в моей комнате» / AI interiors should be active at launch: currently reseller API returns `403 model_not_allowed` for image model, and Vercel AI Gateway returns `502` (no billing card attached). Need either a direct Google AI Studio `GEMINI_API_KEY` or Vercel AI Gateway card.
- [ ] **Owner confirmation on catalog edge cases:** `CROWN` (14 000 ₽/м²) and `VELAR` (3 500 ₽/м²) price discrepancy; whether missing collections (`HAMEDAN`, `ALMIRA`, `TEANA`, `ASHRAFI`, `KIDS`) should be added manually in cabinet.

---

## P1 — AI Assistant Release Gate (Post-Seasonal / Before Enabling `CUSTOMER_ASSISTANT=1`)
- [ ] Complete independent human grading (`review` fields: `relevant`, `grounded`, `hallucination`, `taskCompleted`, `necessaryEscalation`, `criticalFactualErrors`) on `semantic-control-verified.json` & `semantic-heavy-dec05.json` via `scripts/score-semantic.cjs` (target: >=95% intent accuracy, 0 critical factual errors).
- [ ] Address `semantic-v1` production gaps noted in `docs/KILIM-SEMANTIC-REFACTOR.md`:
  - Telegram send + history save transactional outbox (prevent duplicate delivery on crash after send).
  - Concurrency/optimistic locking on site chat state updates (currently last-write-wins on parallel web requests).
  - Staging test on isolated Neon DB + test Telegram bot (`AI_PIPELINE=semantic-v1` + `CUSTOMER_ASSISTANT=1`).
- [ ] Connect Telegram Business on `@carpets_manager` once assistant passes staging acceptance.

---

## P2 — Deferrable / Post-Delivery Roadmap
- [ ] Custom domain purchase + `node scripts/set-domain.cjs <url>` + `SITE_URL` + Yandex Webmaster / Google Search Console / Yandex Business card / Yandex Metrika.
- [ ] Live CDEK API keys (`CDEK_CLIENT_ID`, `CDEK_CLIENT_SECRET`, `CDEK_MODE=live`, `SHIP_FROM_POSTCODE`) + tracking number field on `order.html`.
- [ ] YooKassa live activation (only after owner registers IP/OOO/self-employed + 54-FZ receipts config + `LIVE_PAYMENTS_ENABLED=true`).
- [ ] Avito API integration (`client_id`/`client_secret` from «Авито для профессионалов») for automated Avito chat responses.
- [ ] Batch AI interior photo generation (`docs/TASK-GEMINI-INTERIORS.md`, `scripts/import-interiors.cjs`) for top 1002 carpets.
- [ ] Fast-response SLA alerts (15-min unanswered lead reminder via GitHub Actions or VPS cron), abandoned cart opt-in reminders, automated post-delivery review requests, wholesale cost/margin tracking per collection.
- [ ] Update stale numbers in legacy docs (`README.md`, `docs/DEVELOPER.md`, `docs/LAUNCH.md`) after `main` stabilizes.

---

## Automation Sprint (ТЗ) — 2026-12-10 — DONE except external secrets
- [x] Fix all 15 baseline test failures (`dcd96db`) → 360/360.
- [x] §1 sync cron `0 1 * * *` + collections cron `15 1 * * *` (`/api/finance?cron=collections`).
- [x] §2/§13 new-collection detection (raw catalog), baseline, one batch DM, exactly 5 buttons, dedupe/decisions.
- [x] §3 mandatory «цену за м²» question; plain-text price apply (batch + per-collection) with §4–§6 live verification.
- [x] §7 plain-text owner controls: price, «отменить цену» undo, «новые коллекции», stock tool behind «да».
- [x] §8 compact «Покупатель готов к оплате» alert: photo + Связаться/Посмотреть URL buttons (schema additive).
- [x] §9 hot handover: exact line, no collection of name/address/floor/intercom, no requisites, open-order reuse.
- [x] §10/§11 verified existing (12h pause + queue cancel; owner-agent tools/dialogs).
- [x] §12 owner-only `callback_query` authz, audit history + undo.
- [x] §14 `tests/tz-automation.test.cjs` + updated order tests → **365/365**.
- [ ] **Owner action:** add secrets `SUPPLIER_LOGIN`, `SUPPLIER_PASSWORD`, `VERCEL_DEPLOY_HOOK` (blocks the daily sync — failing 10+ days, see KNOWN_ISSUES §1).
- [ ] **Owner action:** re-connect the bot once so `callback_query` reaches the webhook (cabinet «Подключить бота»).
- [ ] Optional: spec-editing subsystem for §7 «правка характеристик» (no underlying cabinet feature exists either).
