# «Мираж» — интернет-галерея ковров и кабинет владельца

Витрина ковров (≈1600 моделей из Ирана, Турции и Китая) и CRM владельца в одном проекте.

- **Сайт:** https://uzor-doma.vercel.app
- **Кабинет владельца:** https://uzor-doma.vercel.app/owner.html
- **Владелец магазина:** Кемал. Связь с покупателями идёт через Telegram (основной канал), WhatsApp и телефон.

> Новый разработчик? Начните с **[docs/DEVELOPER.md](docs/DEVELOPER.md)**. Там описаны архитектура, бизнес-правила, API, база данных, тесты, деплой и частые задачи.
> Передача проекта и доступы: **[docs/HANDOVER.md](docs/HANDOVER.md)**.

## Быстрый старт (5 минут)

Нужны Node.js 22+ и npm.

```bash
npm install
npm test                               # 55 модульных тестов, база в памяти (pg-mem), без сети
node scripts/dev-server.cjs            # локальный стенд: http://localhost:4180
```

Локальный стенд работает с базой в памяти и тестовым ключом владельца `local-e2e-only`. Войти в кабинет: `/owner.html` → «Войти по ключу». Настоящие ключи и база для локальной работы не нужны.

Браузерные тесты на Playwright: `bash tests/e2e/run.sh`. Подробности — в [tests/e2e/README.md](tests/e2e/README.md).

## Карта проекта

| Путь | Что это |
|---|---|
| `index.html` | Вся витрина: одна страница. Разметка, стили и JS внутри файла (≈190 КБ). |
| `owner.html` + `assets/*.js` | Кабинет владельца: заявки, клиенты, цены, наличие, финансы, команда, подключения. |
| `api/*.js` | Серверные функции Vercel (лимит тарифа — 12 функций, сейчас занято 12). |
| `lib/*.cjs` | Бизнес-логика: ИИ, Telegram, заявки, CRM, наличие, SEO, авторизация, схема БД. |
| `data/catalog.json` | Каталог от поставщиков (генерирует `scripts/import_suppliers.py`). |
| `data/pricing.json` | Базовый прайс: цена за м² по коллекциям. Владелец меняет его в кабинете, правки хранятся в БД. |
| `data/collections.json` | Характеристики коллекций от заказчика: ворс, плотность, материал, назначение. |
| `assets/pricing.js` | Расчёт цен, общий для браузера и сервера. |
| `assets/site.css` | Скомпилированный Tailwind. **После правки классов** запустите `npm run build:css`. |
| `vercel.json` | Маршруты, заголовки безопасности (CSP), cron, таймауты функций. |
| `tests/` | Модульные тесты (`*.test.cjs`) и браузерные (`e2e/`). |
| `docs/` | Документация. |
| `private/` | Локальные доступы и переписка с заказчиком. **В Git не попадает** (`.gitignore`). |

## Деплой

Хостинг — Vercel, проект `uzor-doma`. База — Neon Postgres (бесплатный тариф), подключена через `DATABASE_URL`. Все ключи хранятся только в Vercel → Settings → Environment Variables; список с пояснениями — в [.env.example](.env.example).

Production сейчас собирается из ветки `claude/wonderful-albattani-fwpbhb`. Рекомендуемый порядок описан в [docs/HANDOVER.md](docs/HANDOVER.md): слить её в `main` и назначить `main` production-веткой в Vercel.

## Документация

- [docs/DEVELOPER.md](docs/DEVELOPER.md) — техническое описание для разработчика.
- [docs/HANDOVER.md](docs/HANDOVER.md) — доступы, передача проекта, смена ключей.
- [docs/LAUNCH.md](docs/LAUNCH.md) — что владелец подключает сам: Telegram-бот, ИИ, домен, фото в интерьере.
- [docs/STOCK-SYNC.md](docs/STOCK-SYNC.md) — ежедневное обновление каталога и наличия от поставщиков.
- [docs/PAYMENTS.md](docs/PAYMENTS.md) — модуль ЮKassa. Код готов, но **выключен**: оплата сейчас идёт переводом в переписке.
- [docs/TASK-GEMINI-INTERIORS.md](docs/TASK-GEMINI-INTERIORS.md) — как сделать фото ковров в интерьере.
- `docs/ACCEPTANCE-REPORT.md`, `docs/TASK-GEMINI-PHOTOS.md` — исторические документы, могут не соответствовать текущему коду.
