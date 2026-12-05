# AGENTS.md — Kilim Engineering & Persistent Memory Instructions

> **Project:** Kilim (commercial carpet e-commerce storefront, owner CRM, supplier sync, AI sales manager & Telegram ecosystem)
> **Owner:** Кемаль · **Repo:** `nazlybeitullaeva-boop/miraj-carpets-site` · **Production:** https://uzor-doma.vercel.app

## 1. Mandatory Session-Start Protocol (ALWAYS DO THIS FIRST)
Before proposing changes, editing code, or running deploys in any new session:
1. **Read persistent project memory** in `docs/ai-context/`:
   - `docs/ai-context/HANDOFF.md` — last confirmed stage, worktree map, and immediate next steps.
   - `docs/ai-context/PROJECT_CONTEXT.md` — current production mode, inventory snapshot, and doc-drift notes.
   - `docs/ai-context/DECISIONS.md` — binding architectural & product decisions (do not violate).
   - `docs/ai-context/TASKS.md` — open prioritized tasks (P0 / P1 / P2).
   - `docs/ai-context/KNOWN_ISSUES.md` — active bugs, provider blockers, and operational pitfalls.
2. **Consult topic docs as needed** before touching related subsystems:
   - `docs/ai-context/ARCHITECTURE.md` (stack, 12-function Vercel cap, 31 DB tables, APIs)
   - `docs/ai-context/BUSINESS_RULES.md` (non-negotiable owner rules)
   - `docs/ai-context/SUPPLIERS.md` (`kovry-opt.ru`, `carpet.msk.ru`, sync & image proxy)
   - `docs/ai-context/TEST_REPORT.md` & `docs/ai-context/DEPLOYMENT.md`
   - `docs/ai-context/PROGRESS.md`
3. **Check live Git state:** run `git status -sb`, `git branch -vv`, and `git log -n 10 --oneline` to verify you are on an up-to-date branch off `origin/main` and never overwrite uncommitted work.
4. **Verify docs against live code:** treat older files in `docs/*.md` as secondary references and always trust live code + `docs/ai-context/*`.

## 2. Non-Negotiable Technical & Business Invariants
- **Brand vs Internals:** Public name is **Kilim** (never «Мираж» or «Узор дома» in user-facing UI). **Never** mechanically rename internal `mirazh_*` DB tables, `X-Requested-With: Mirazh`, `SHOP_SLUG`, or browser storage keys.
- **12 Vercel Functions Hard Cap:** All 12 files in `api/` are occupied. **Never create a new `.js` file in `api/`.** Add new endpoints as `action` branches in `api/catalog.js` or `?module=` routes in `api/workspace.js` + `vercel.json` rewrites.
- **No Frontend Framework / No JS CDNs:** Strict CSP in `vercel.json`. After adding or changing Tailwind classes, run `npm run build:css` (`assets/tailwind.in.css` → `assets/site.css`).
- **Additive-Only DB Schema:** `lib/schema.cjs` uses `CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`. Never drop or rename tables/columns. Keep `mirazh_leads.kind` CHECK (`order`, `consult`, `coop`) and store subtypes in `details.sub`.
- **No Static SEO Clones:** Do not commit static `/catalog/*`, `/kovry/*`, or `/sitemap.xml` files — they shadow `vercel.json` rewrites.
- **Commercial Rules:**
  - No online payment (YooKassa stays OFF unless owner explicitly authorizes `LIVE_PAYMENTS_ENABLED=true` + 54-FZ config).
  - Never expose wholesale/supplier prices. Retail price = `area × pricePerM2` (runners per linear meter) via `assets/pricing.js`.
  - No pickup/showroom, no home try-on, no return/warranty promises (nor «возврат невозможен»). Telegram always comes before WhatsApp/phone.
  - **Seasonal routing (`5ce3685`):** Keep `CUSTOMER_ASSISTANT=0` (buyers route to Кемаль) unless explicitly approved for release.
  - AI interiors & room try-on must show the exact supplier carpet and be clearly labeled as visualization.
- **Deployment Safety:**
  - Production deploys automatically on push/merge to `main`. Develop on feature branches + PRs.
  - **NEVER deploy from the stale legacy folder `C:\Users\h4lhar\Documents\ChatGPT\Сайт Ковры`** (213 commits behind `origin/main`).
  - Run `npm test` before every commit/PR; run `bash tests/e2e/run.sh` after storefront/cabinet changes.
  - Never commit secrets or files from `private/`.

## 3. Mandatory Session-End Memory Update
Before ending a work session after completing tasks, update the relevant files in `docs/ai-context/`:
- `PROGRESS.md` (completed work), `TASKS.md` (updated statuses), `DECISIONS.md` (new decisions), `KNOWN_ISSUES.md` (new/resolved issues), `TEST_REPORT.md` (fresh test runs), and `HANDOFF.md` (HEAD, branch, exact next step).
