# Kilim — Technical Decisions Log (ADR)

- 11.12.2026: интерьерная фотография каталога проходит сверку с оригиналом перед загрузкой. Для одного ID допускается одна запись с подписью «Интерьер: проверено».

> Chronological record of binding architectural & product decisions extracted from Git history, code, and audits. Do NOT reverse these without explicit owner/project approval.

| ID | Date | Decision | Rationale & Guardrail |
|---|---|---|---|
| **ADR-01** | 2026-11 | **No frontend framework, no external JS CDNs; precompiled Tailwind 3 (`assets/site.css`).** | Strict CSP (`vercel.json`), zero build-step complexity on Vercel (`framework: null`), fast mobile load. Always run `npm run build:css` after adding new Tailwind classes. |
| **ADR-02** | 2026-11 | **Keep `mirazh_*` internal identifiers despite public rebrand to «Kilim».** | Renaming DB tables (`mirazh_*`), CSRF header (`X-Requested-With: Mirazh`), `SHOP_SLUG`, or browser storage keys risks breaking live Neon data, owner sessions, and saved carts. Only user-facing copy says «Kilim». |
| **ADR-03** | 2026-11 | **Respect Vercel Hobby 12-function hard cap by multiplexing.** | All 12 `api/*.js` files are occupied. Never add a new file under `api/`. Route new features as `action` branches in `api/catalog.js` or `?module=` in `api/workspace.js` + `vercel.json` rewrites. |
| **ADR-04** | 2026-11 | **Additive-only DB schema (`lib/schema.cjs`), no migration scripts.** | Schema initializes idempotently via `CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`. Never rename or drop tables/columns. `mirazh_leads.kind` CHECK is preserved by storing new lead types (`waitlist`, `ask`, `callback`) as `kind='consult'` + `details.sub`. |
| **ADR-05** | 2026-11 | **Dynamic SSR SEO pages via `api/product.js` + `lib/seo.cjs`.** | Do NOT commit static HTML copies under `/catalog/` or `/kovry/` or static `/sitemap.xml` — on Vercel static files shadow rewrites and serve stale prices/stock. |
| **ADR-06** | 2026-11 | **YooKassa payment module built, tested, and intentionally disabled.** | Owner has no IP/OOO/self-employed setup for online acquiring yet. Payments happen via bank transfer in chat and require explicit owner confirmation (`lead-paid`). Requires `LIVE_PAYMENTS_ENABLED=true` + 54-FZ receipt config to activate. |
| **ADR-07** | 2026-11-28 | **Supplier catalog stored without wholesale prices (`pricesIncluded: false`); retail calculated from `assets/pricing.js`.** | Prevents wholesale price leakage. Owner updates collection `pricePerM2` in cabinet (`mirazh_settings.pricing`) without touching code. |
| **ADR-08** | 2026-11-29 | **Authenticated WebP image proxy (`api/product.js?img=`) with Sharp.** | `kovry-opt.ru` hides images behind login and raw supplier photos are 250–470 KB each. Proxy authenticates server-side, resizes to WebP (3–10× smaller), and caches 30d at Vercel CDN. |
| **ADR-09** | 2026-12 | **Unified AI manager persona (`lib/manager.cjs`), server-enforced escalation (`lib/escalation.cjs`), 10-stage sales state (`lib/sales.cjs`).** | AI acts as senior sales manager (never «передам менеджеру»); server rejects model handoffs lacking a whitelisted reason; owner replies auto-populate self-learning KB (`mirazh_ai_knowledge`). |
| **ADR-10** | 2026-12 | **Durable Telegram inbox + per-chat DB lock (`lib/telegram-inbox.cjs`).** | Deduplicates Telegram webhook retries by `update_id`, groups burst messages before invoking AI, and prevents race conditions via `mirazh_tg_chat_lock`. |
| **ADR-11** | 2026-12-04 | **Curated Avito reviews (`22af917`): publish all positive reviews with complete text, hide negative only.** | Owner clarified: keep all positive reviews (130/137), hide 7 negative, strip all PDF/technical import notes from storefront. Served via `/reviews` → `api/workspace?module=reviews`. |
| **ADR-12** | 2026-12-04 | **Seasonal launch routing (`5ce3685`): `CUSTOMER_ASSISTANT=0` by default.** | Routes all customer inquiries directly to Кемаль (`@Kemal_Mark_X`, `+7 978 798-13-05`) and disables public site chat / Telegram Business replies until the AI assistant passes full release acceptance. |
| **ADR-13** | 2026-12-04/05 | **Next-gen `AI_PIPELINE=semantic-v1` + `room-preview` hardening (uncommitted in `kilim-ai-recovery`).** | Replaces fragile regex/keyword priority traps with structured semantic intent parsing, quote-grounded slot updates, pre-ranking filtering, and strict room-image validation + 50s AbortSignal timeout. Kept behind `AI_PIPELINE=semantic-v1` feature flag (OFF by default) pending human QA review and staging verification. |

2026-12-30 · Treat supplier lookup failures as unknown. Do not refresh untouched stock timestamps.

31.12.2026 · Catalog status is for the same variant as shown price and cart. Ambiguous supplier variant labels use the exact supplier snapshot rather than a merged DB row. Failed images are excluded per session, not removed from source data; supplier photo proxy must decode bytes and negotiate MIME.
