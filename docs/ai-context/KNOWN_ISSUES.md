# Kilim — Known Issues, Risks & Limitations

> Verified on **2026-12-05** from live code, git state, and audit outputs.

## Critical Operational / Repo Risks
1. **Stale Legacy Checkout (`C:\Users\h4lhar\Documents\ChatGPT\Сайт Ковры`):**
   - Sits on old `main` (`b2b04c0`, 2026-11-27 — **213 commits behind `origin/main`**) with uncommitted edits.
   - **Incident history:** Running Vercel CLI deploy from this folder on 2026-12-04 rolled back production to «Мираж».
   - **Mitigation:** Never deploy from this directory; work exclusively from clean branches off `origin/main` (e.g., `C:\Users\h4lhar\Documents\miraj-carpets-site`).
2. **Uncommitted Codex Work Spread Across Two Worktrees:**
   - `C:\Users\h4lhar\.codex\worktrees\kilim-ai-recovery\Сайт Ковры` (based on `22af917`, missing `5ce3685`) holds uncommitted `semantic-v1` + `room-preview` hardening.
   - `C:\Users\h4lhar\.codex\worktrees\kilim-semantic-qa\Сайт Ковры` (based on `5ce3685`, no `node_modules`) holds an earlier copy of `semantic-v1` without `room-preview` fixes.
   - **Risk:** Work is only local and not backed up on GitHub; naive rebase/merge could overwrite `5ce3685` (`CUSTOMER_ASSISTANT=0`) if done carelessly.
3. **Supplier Stock Sync Is Stale (`2026-11-28`):**
   - `data/import-report.json` shows the last import ran on `2026-11-28` (`kovry-opt.ru` only). `docs/AUTOMATION-AUDIT.md` noted 0 GitHub Actions runs previously.
   - **Impact:** Out-of-stock sizes may appear as «В наличии у поставщика» until `.github/workflows/sync-stock.yml` secrets are confirmed and triggered.

## External Provider & Runtime Issues
4. **Image Generation / Room Try-On Blocked by Provider Permissions:**
   - `output/room-audit/provider-check.json` (2026-12-04): reseller API key (`aikeysforyou.com`) returned HTTP `403` (`model_not_allowed` — *"This model is not enabled for the API key"*).
   - `output/room-audit/live-result.json` (2026-12-04): Vercel AI Gateway returned HTTP `502` because no billing card is attached to the Vercel account.
   - **Bug on `origin/main` (`5ce3685`):** `lib/room-preview.cjs`'s `enabled()` returns `true` whenever `GEMINI_API_KEY` is set — even for a text-only reseller key! This was **fixed** in uncommitted `kilim-ai-recovery` (`interiors.configured() || ROOM_PREVIEW === 'gateway'`) and should be cherry-picked to `main` before delivery.
5. **Vercel Hobby 12-Function Limit & Runtime Version Mismatch:**
   - All 12 serverless function slots in `api/` are full; adding any new file under `api/` breaks deploys.
   - Local tests/builds run on Node 22/24 (`package.json` `>=22`), while Vercel project settings reference Node 26.x (`docs/KILIM-SEMANTIC-REFACTOR.md`).
   - On Windows, Vercel CLI versions newer than `48.0.0` fail local `vercel build` with `EPERM` on symlinks; use `npx --yes vercel@48.0.0 build --yes` when testing local builds.

## AI Assistant (`semantic-v1` & Legacy) Limitations
6. **Customer AI Assistant Intentionally Disabled in Production (`CUSTOMER_ASSISTANT=0`):**
   - Enabled only after passing full acceptance criteria.
7. **`semantic-v1` Acceptance Gaps (Not Yet Production-Ready):**
   - Independent human evaluation (`review` fields: `relevant`, `grounded`, `hallucination`, `taskCompleted`, `necessaryEscalation`, `criticalFactualErrors`) has NOT been completed on the latest heavy/control runs (`scripts/score-semantic.cjs` reports `null` for ungraded metrics).
   - High latency on live reseller proxy (`p50=7.1s`, `p95=11.0s` on `semantic-heavy-dec05.json`) due to 2 sequential LLM calls per turn.
   - **Telegram delivery vs history atomicity:** sending Telegram message and writing history are not unified in an outbox; a crash after send can cause duplicate delivery on retry.
   - **Site chat concurrency:** parallel web requests from the same visitor can overwrite `mirazh_ai_state` (last-write-wins).
   - All tests run against `pg-mem`, not live Neon Postgres under concurrent load.

## Catalog, Business & Documentation Gaps
8. **Unconfirmed Owner Catalog Questions:**
   - Price table discrepancy on `CROWN` (currently 14 000 ₽/м²) and `VELAR` (currently 3 500 ₽/м²).
   - Missing supplier collections (`HAMEDAN`, `ALMIRA`, `TEANA`, `ASHRAFI`, `KIDS`) are absent from `catalog.json` unless owner adds them manually in cabinet.
   - 27 of 137 Avito PDF reviews had truncated text behind collapsed UI controls in the PDF export; individual star ratings were monochrome in PDF print export (aggregate 4.95 / 131 ratings preserved).
9. **Documentation Drift in Legacy `docs/*.md`:**
   - `README.md` still says 55 tests (actual on `origin/main`: 167; on `kilim-ai-recovery`: 327).
   - `docs/DEVELOPER.md` omits 13 newer DB tables and `/reviews` routing.
   - `docs/LAUNCH.md` assumes `AI_MANAGER_TELEGRAM` is live on buttons (overridden by `5ce3685` `CUSTOMER_ASSISTANT=0`).
   - Always treat `docs/ai-context/*` + actual code as the source of truth.

## Updated 2026-12-10 (Automation Sprint)
1. **Supplier sync secrets are MISSING — daily run fails at the login prompt (10+ days, pre-existing).**
   - Reproduced locally: empty `SUPPLIER_LOGIN`/`SUPPLIER_PASSWORD` → `EOFError` in `scripts/import_suppliers.py` line 8 → exit 1, exactly like every scheduled run (`gh run list` shows failures at «Import catalog from supplier»).
   - **Fix (owner, one time):** add repository secrets `SUPPLIER_LOGIN`, `SUPPLIER_PASSWORD`, `VERCEL_DEPLOY_HOOK` per `docs/STOCK-SYNC.md`. Code + cron (`0 1 * * *`, 04:00 MSK) are ready; nothing else blocks §1/§13 end-to-end.
2. **`callback_query` needs one webhook re-connect:** `allowed_updates` now includes it, but Telegram only receives new update types after `setWebhook` runs again — owner presses «Подключить бота» in the cabinet (or the next `ensure()` does it).
3. **Spec editing via chat (ТЗ §7 «правка характеристик») not implemented:** no spec-override subsystem exists anywhere (cabinet edits prices/stock/photos/copy only). Closest available: owner replies are auto-saved into the self-learning KB; catalog specs remain supplier-sourced.
4. **New-collection alerts use category `system`** in the notification centre (no dedicated category, to keep `notifications` prefs schema untouched).

## Updated 2026-12-10 (Production audit on `arena/754d900d-miraj-carpets-site`)
1. **Публичный сайт — VPS, не Vercel.** `kilim.site` → 150.241.85.47 (Москва, AS202831), домен не переключается на Vercel-deployment. Успешный Vercel build не публикует изменения на сайт. Точную ревизию на VPS определить нельзя; `/api/catalog` там без поля `specs` из PR #44. Публикация требует SSH (у агента ключей нет). Инструкция: `docs/STOCK-SYNC.md`.
2. **Шаблонные интерьеры живы в проде.** `/assets/interiors/manifest.json` существует на VPS, но отсутствует в Git (создан локальным скриптом). Карточки товаров показывают по 5 коллажей. Код магазина и SSR-карточки уже не используют манифест (максимум одно реальное фото из хранилища владельца), но на VPS это не опубликовано. Реальная генерация не выполнялась — нет доступа к фото поставщика, БД и серверу.
3. **Секретов поставщика нет** — доказано запуском workflow 48635428063 (шаг «Check supplier secrets»). Импорт стоит с 2026-11-28.
4. **`CRON_SECRET` в Vercel не проверен** (нет токена/CLI). При его отсутствии оба cron молча получают 401; проверка — Vercel → Cron Jobs.
5. **Защита импорта усилена:** порог 60 % теперь считается по каждому поставщику до восстановления старых товаров; ноль товаров = ошибка. См. `scripts/import_guard.py`, `tests/import-guard.test.cjs`.
