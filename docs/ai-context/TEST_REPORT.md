# Kilim — Test & Verification Report

> **Last executed:** 2026-12-10 (Node.js v22.22.3, Linux sandbox, in-memory `pg-mem`, offline/no network)
> **Current branch `arena/18f7cc76-miraj-carpets-site`:** **365 / 365 PASS** (`npm test`, ~39 s) — commits `dcd96db` + `f0b6c9b`.
> Baseline before the Automation Sprint was **345/360** (15 known failures); all fixed with zero regressions.
> New: `tests/tz-automation.test.cjs` (5 tests: ТЗ §1/§2/§3/§7/§9/§12/§13/§14); order tests updated to §9 hot handover (`sitechat`, `assistant`, `sales`).

## 1. Automated Unit Tests (`npm test` → `node --test tests/*.test.cjs`)

| Target | Branch / Commit | Result | Duration | Notes |
|---|---|---|---:|---|
| `kilim-season-launch` (`origin/main`) | `5ce3685` | **167 / 167 PASS** (0 fail) | 8.83 s | Includes `customer-contact.test.cjs` verifying `CUSTOMER_ASSISTANT=0` seasonal routing to Кемаль |
| `kilim-ai-recovery` (uncommitted Codex work) | `22af917` + dirty | **327 / 327 PASS** (0 fail) | 9.49 s | Includes `semantic-pipeline.test.cjs` and `room-audit.test.cjs` |
| `kilim-semantic-qa` | `5ce3685` + dirty | Not run (`node_modules` missing) | — | Superseded by `kilim-ai-recovery` |

### Key Suites Covered in `origin/main` (`tests/*.test.cjs`)
- `catalog.test.cjs` — catalog integrity (no retail/supplier prices leaked), variant/shape coupling, SSRF-safe photo proxy, cart validation, auth guards.
- `workspace.test.cjs` — DB RBAC (`owner`/`editor`/`viewer`), password change & session revocation, `ACCESS_RESET_AT`, `OWNER_LOGIN` bootstrap, pricing overrides, stock/manual products/photos, push notifications, CRM history, anti-spam honeypot & rate limits.
- `customer-contact.test.cjs` — seasonal `CUSTOMER_ASSISTANT=0` routing to `@Kemal_Mark_X`, `POST action:'chat'` → `503`, Telegram Business silence & private bot redirect.
- `reviews.test.cjs` — curated positive reviews (130 published / 7 hidden), complete source text preservation, storefront/API rendering.
- `payments.test.cjs` — full YooKassa payment/refund/webhook/54-FZ/RBAC/CSV safety suite (module disabled in prod).
- `ai-autonomy.test.cjs`, `ai-regression.test.cjs`, `assistant.test.cjs`, `sales.test.cjs`, `sitechat.test.cjs`, `memory-recovery.test.cjs`, `telegram-multimodal.test.cjs`, `owner-agent.test.cjs`, `kilim-dialogues.test.cjs`, `gemini.test.cjs` — AI manager, offline fallback, sales stages, KB self-learning, escalation policy, multimodal Telegram, owner bot mode.
- `room-preview.test.cjs`, `seo-collections.test.cjs` — room try-on & SSR collection guides/sitemap.

## 2. Recent Codex Audit Artifacts (`kilim-ai-recovery/output/`, 2026-12-04 & 2026-12-05)

### A. Reviews Final Verification (`output/reviews-final-report.json`, 2026-12-04 22:46)
- Verified against `https://uzor-doma.vercel.app/reviews` (commit `22af917`):
  - Source reviews: **137** → Published: **130**, Hidden: **7** (negative only), Published photos: **125**.
  - Checks: `reviewTests: 4`, `mobileOverflow: false`, `technicalCopyRemoved: true`, `lightbox: true`, `crm: true`.

### B. Room Preview Audit (`output/room-audit/`, 2026-12-04 & 2026-12-05 03:51)
- Browser checks (`browser-results.json`): **2 / 2 PASS** (desktop & mobile show visible explanation when image service is unconfigured).
- Live provider checks revealed **external config blockers**:
  - `provider-check.json`: reseller API key returned HTTP `403` (`model_not_allowed` for image model).
  - `live-result.json`: Vercel AI Gateway returned HTTP `502` (requires billing card on Vercel account or direct `GEMINI_API_KEY`).

### C. `semantic-v1` Heavy Live Benchmark (`output/semantic-heavy-dec05.json`, 2026-12-05 03:51)
- Automated metrics (24 Gemini calls, 0 errors, 17,477 tokens):
  - `intentRecognitionAccuracy`: **100%**
  - `allIntentsAccuracy`: **91.67%**
  - `contextRetention`: **100%**
  - `unnecessaryEscalationRate`: **0%**
  - `fallbackRate`: **0%**
  - `responseLatencyMs`: `p50 = 7,110 ms`, `p95 = 10,985 ms`
- **Pending human grading (`null`):** `responseRelevance`, `knowledgeGroundedness`, `hallucinationRate`, `taskCompletionRate`, `criticalFactualErrors`.

## 3. Commands to Run Tests Locally
```powershell
# 1. Install dependencies (including pg-mem)
npm ci

# 2. Run full unit test suite (no network, in-memory Postgres)
npm test

# 3. Start local stand (in-memory DB, owner bootstrap key: local-e2e-only)
node scripts/dev-server.cjs    # http://localhost:4180

# 4. Run Playwright E2E suite (desktop + iPhone 13)
bash tests/e2e/run.sh
```
- Note: Browser E2E suite (`tests/e2e/run.sh`) has NOT yet been re-executed in this Antigravity session — run it before merging pre-delivery PRs.


## 2026-12-31 — Footer attribution
- Isolated Linux unit suite before final duplicate-credit correction: 381/381 passed. Final Windows unit suite: 378/381; 3 supplier import Python tests blocked by `spawnSync python3 EACCES` (no supplier code touched).
- Local Chrome `tests/e2e/developer-credit.cjs`: 24/24 route/viewport checks passed, including popup target and one credit per footer. External destination used a stub to verify navigation without visiting Instagram.
