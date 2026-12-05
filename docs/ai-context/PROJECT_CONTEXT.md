# Kilim — Project Context

> **Last verified against code & Git:** 2026-12-05 (commit `5ce3685` on `origin/main`)
> **Owner:** Кемаль (Kemal)
> **Commercial delivery deadline:** 2026-12-06
> **Production URL:** https://uzor-doma.vercel.app (Owner cabinet: `/owner.html`, Reviews: `/reviews`)
> **Repository:** https://github.com/nazlybeitullaeva-boop/miraj-carpets-site

## 1. What Kilim Is
**Kilim** (legacy brand name **«Мираж»** / **«Узор дома»** — never use in UI copy, but **keep** internal `mirazh_*` DB/storage identifiers) is a production commercial e-commerce ecosystem for a carpet store (Iran, Turkey, China):

- **Customer Storefront** (`index.html`, `/catalog/:id/`, `/kovry/:slug/`, `/reviews`, `/order.html`): single-page storefront with natural-language search, multi-facet filters, variant-aware cards (oval/rectangle split), cart & no-payment checkout, 1-click order, callback, back-in-stock waitlist, AI room try-on («Примерить в моей комнате»), and curated Avito reviews.
- **Owner Cabinet & CRM** (`owner.html`, `owner-calculator.html`, `assets/*.js`): role-based access (password + WebAuthn passkeys/Face ID), leads & orders inbox, customer profiles & browsing history, per-m² collection pricing, stock/manual products/photos/videos/AI interiors, reviews moderation, AI manager knowledge base/sales rules/analytics, web-push & Telegram notifications, integrations health check, and disabled YooKassa finance module.
- **AI Consultant & Telegram Ecosystem** (`lib/ai.cjs`, `lib/sitechat.cjs`, `lib/telegram.cjs`, `lib/owner-agent.cjs`): unified manager persona across site chat, Telegram Bot, and Telegram Business, plus owner business-analyst mode in Telegram.
- **Supplier Sync** (`scripts/import_suppliers.py`, `.github/workflows/sync-stock.yml`): automated wholesale sync from `kovry-opt.ru` and `carpet.msk.ru` + authenticated WebP photo proxy.

## 2. Current Production Mode (CRITICAL)
As of commit `5ce3685` (2026-12-04, *«Route seasonal customer consultations to Kemal until assistant release»*):
- **`CUSTOMER_ASSISTANT` defaults to `0` (OFF).**
- All buyer-facing Telegram links route directly to **Кемаль** (`MANAGER_TELEGRAM`, fallback `Kemal_Mark_X`, phone `+7 978 798-13-05`), NOT to the AI manager account.
- `POST /api/catalog` with `action: 'chat'` returns `503` directing buyers to Кемаль in Telegram.
- Telegram Business stays silent for buyers; private bot messages redirect buyers to Кемаль's Telegram.
- Customer AI consultation is only re-enabled when `CUSTOMER_ASSISTANT=1` is explicitly set in Vercel env after release sign-off.

## 3. Verified Live Inventory & Content Snapshot (`5ce3685`)
| Dataset | Verified Count | Source File | Notes |
|---|---:|---|---|
| Base supplier products | 1,256 | `data/catalog.json` | Turkey: 1,105 · Iran: 126 · China: 25 (expands to ~1,600+ cards after shape split) |
| Supplier breakdown | 817 / 439 | `data/catalog.json` | `kovry-opt.ru`: 817 · `carpet.msk.ru`: 439 |
| Size variants | 7,029 | `data/catalog.json` | Last supplier import date in `data/import-report.json`: `2026-11-28` |
| Priced collections | 84 | `data/pricing.json` | Owner overrides stored in DB `mirazh_settings` (`key='pricing'`) |
| Imported Avito reviews | 137 | `data/reviews.json` | 130 published / 7 hidden (negative) via `data/review-selection.json`, 125 published photos |
| Unit tests (`origin/main`) | 167 / 167 | `tests/*.test.cjs` | All passing (`pg-mem`, no network) |

## 4. Local Worktree & Branch Map (Do Not Mix!)
Previously developed with Claude Code and Codex. Multiple local git worktrees exist on this machine — see [`HANDOFF.md`](./HANDOFF.md) for full details:
- **Clean active Antigravity workspace:** `C:\Users\h4lhar\Documents\miraj-carpets-site` (branch `kilim/ai-context`, based on `origin/main` `5ce3685`).
- **Codex uncommitted worktree (DO NOT OVERWRITE):** `C:\Users\h4lhar\.codex\worktrees\kilim-ai-recovery\Сайт Ковры` (based on `22af917`, 1 commit behind `origin/main`; contains uncommitted `AI_PIPELINE=semantic-v1` refactor + `room-preview` hardening; 327/327 unit tests pass).
- **STALE legacy folder (NEVER DEPLOY):** `C:\Users\h4lhar\Documents\ChatGPT\Сайт Ковры` (old `main` `b2b04c0`, 213 commits behind `origin/main`). Deploying from it on 2026-12-04 rolled back production.

## 5. Documentation Map & Drift Warnings
Deep reference docs live in `docs/`. Always verify older docs against current code (`5ce3685`):
- `docs/DEVELOPER.md` — solid architecture guide, **but outdated** on DB table count (lists ~18 of 31 tables), omits `/reviews` module and `CUSTOMER_ASSISTANT=0` gate.
- `docs/HANDOVER.md` — ownership transfer & key rotation checklist.
- `docs/LAUNCH.md` — owner setup guide (**outdated** on `AI_MANAGER_TELEGRAM` being active by default; overridden by `CUSTOMER_ASSISTANT=0`).
- `docs/STOCK-SYNC.md` — daily supplier sync setup.
- `docs/PAYMENTS.md` — YooKassa module (complete, intentionally OFF).
- `docs/AI-MANAGER.md`, `docs/AI-MANAGER-PROMPT.md`, `docs/SALES-PLAYBOOK.md`, `docs/KILIM-AI-AUDIT.md` — AI manager design, prompts, sales stages, and audit history.
- `docs/AUTOMATION-AUDIT.md` — buyer funnel audit.
- `docs/TASK-GEMINI-INTERIORS.md` — interior visualization workflow.
- `docs/ACCEPTANCE-REPORT.md` & `docs/TASK-GEMINI-PHOTOS.md` — historical only.
- `README.md` — quick start (**outdated** test count: states 55 instead of 167).
