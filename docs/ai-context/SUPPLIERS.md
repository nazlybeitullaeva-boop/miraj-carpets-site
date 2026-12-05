# Kilim — Supplier Integrations & Stock Sync

> **Verified against:** `scripts/import_suppliers.py`, `.github/workflows/sync-stock.yml`, `api/product.js`, `api/catalog.js`, `data/import-report.json`, `data/catalog.json` (2026-12-05).

## 1. Wholesale Suppliers
Kilim aggregates products from two wholesale portals sharing the same Bitrix-style catalog structure and owner credentials (`SUPPLIER_LOGIN`, `SUPPLIER_PASSWORD`):

| Supplier Host | Countries Imported | Current Base Items | Photo Access |
|---|---|---:|---|
| `https://kovry-opt.ru` | `turtsiya`, `iran`, `kitay` | 817 | **Login required** — served via `/api/product?img=` authenticated proxy (`SUPPLIER_LOGIN`/`SUPPLIER_PASSWORD`) |
| `https://carpet.msk.ru` | `turtsiya` | 439 | Publicly accessible (still resized/cached through `/api/product?img=`) |
| **Total** | Turkey (1,105), Iran (126), China (25) | **1,256** (7,029 sizes) | 100% of current sizes in `catalog.json` marked `В наличии у поставщика` |

> **Important:** All Iranian and Chinese carpets come from `kovry-opt.ru`. Without `SUPPLIER_LOGIN` and `SUPPLIER_PASSWORD` configured in Vercel env, `photoAccess()['kovry-opt.ru']` is `false` and those 817 products lose their photos and sink to the bottom of the storefront.

## 2. Import Script (`scripts/import_suppliers.py`)
- **Auth:** POSTs `AUTH_FORM=Y&TYPE=AUTH&USER_LOGIN=...&USER_PASSWORD=...` to `<host>/catalog/`. Aborts if password form reappears.
- **Partial import support:** `IMPORT_HOSTS=kovry-opt.ru` updates only one supplier while preserving existing products from the other supplier.
- **Parsing:** extracts embedded JS `items`, `skuProps`, and `pagination` via `json5` across all pages (`?PAGEN_1=n`).
- **Product IDs:** `<hostname-prefix>-<item.id>` (e.g., `kovry-opt-48492`, `carpet-34173`).
- **Shape normalization:** `P` → `прямоугольный`, `OV` → `овальный`, `D` → `ковровая дорожка`, `K`/`KR` → `круглый`, `KV` → `квадратный`. Equal-side dimensions automatically map oval → `круглый` and rectangle → `квадратный`.
- **Prices:** `retailPrice` is intentionally set to `None` (`pricesIncluded: false`). Storefront and backend calculate retail prices exclusively from `data/pricing.json` + DB `mirazh_settings.pricing`.
- **Sold-out preservation:** sizes with `inStock <= 0` and products missing from a refreshed host are kept with `stockStatus: 'Нет в наличии'` (not silently deleted), so SEO pages and waitlists keep working.
- **Safety guard:** if total imported products drop below **60%** of the previous `data/catalog.json` count, the script raises `RuntimeError` and leaves `data/catalog.json` untouched.
- **Checkpoint:** writes progress to gitignored `private/catalog-import-checkpoint.json`.
- **Outputs:** `data/catalog.json` and `data/import-report.json`.

## 3. Automated Daily Sync (`.github/workflows/sync-stock.yml`)
- **Schedule:** Daily at `03:23 UTC` (**06:23 MSK**) + manual `workflow_dispatch`.
- **Pipeline:**
  1. Python 3.12 + `pip install requests beautifulsoup4 json5`.
  2. Runs `python scripts/import_suppliers.py < /dev/null`.
  3. Node 22 + `npm ci && npm test`.
  4. If `data/catalog.json` changed: commits `data/catalog.json` & `data/import-report.json` (`Daily supplier stock sync`), pushes to repo, and triggers `VERCEL_DEPLOY_HOOK`.
- **Required GitHub Actions Secrets:** `SUPPLIER_LOGIN`, `SUPPLIER_PASSWORD`, `VERCEL_DEPLOY_HOOK`.

## 4. Authenticated Image Proxy (`api/product.js?img=`)
- Only proxies allowed supplier hosts (`kovry-opt.ru`, `carpet.msk.ru`) — SSRF-protected and tested in `tests/catalog.test.cjs`.
- Logs in to `kovry-opt.ru` on demand using `SUPPLIER_LOGIN`/`SUPPLIER_PASSWORD`.
- Resizes to standard widths (`160`, `320`, `480`, `640`, `1080`, `1920`) and converts to WebP via `sharp` (3–10× smaller than raw supplier JPEGs).
- Cached at Vercel CDN for 30 days.

## 5. Back-in-Stock Waitlist Loop (`lib/waitlist.cjs`, `lib/stock.cjs`)
- Owner can override stock per product/size in `owner.html` (`POST /api/catalog`, `action: 'stock-set'`) or add custom products (`own-save`) and custom photos/videos (`photo-add`, `video-set`).
- Saving stock changes or running daily cron (`api/finance.js?cron=1`) triggers `waitlist.check()`, notifying the owner and messaging subscribed Telegram buyers when a waited carpet returns to stock.

## 6. Current Operational Gap
- `data/import-report.json` shows the last import was **2026-11-28** (`kovry-opt.ru` only, 10 pages, merged with existing `carpet.msk.ru`).
- **Action needed:** Verify that GitHub Actions secrets (`SUPPLIER_LOGIN`, `SUPPLIER_PASSWORD`, `VERCEL_DEPLOY_HOOK`) are set and run `Sync supplier stock` manually before handoff so live stock is fresh for 2026-12-06.
