#!/usr/bin/env bash
# ============================================================================
#  KILIM · фактическая сверка остатков с кабинетами поставщиков на сервере.
#  Ставится root'ом как /usr/local/sbin/kilim-stock-check (запускает root или
#  владелец сервера; пользователю deploy не выдаётся — в .env лежат секреты).
#
#  Что делает:
#   1. берёт SUPPLIER_LOGIN/SUPPLIER_PASSWORD и DATABASE_URL из /opt/kilim/.env
#      (значения не печатаются);
#   2. scripts/verify_live_stock.py --apply — вход в оба кабинета, чтение
#      фактического количества по каждому варианту, сверка с data/catalog.json,
#      запись подтверждённых статусов и отметки времени проверки;
#   3. scripts/sync-stock-db.cjs — разнос подтверждённых остатков в PostgreSQL
#      (оттуда их берут сайт, карточки, корзина, CRM, ассистент, Telegram);
#   4. печатает сводку: сколько подтверждено, сколько «уточняется», расхождения.
#
#  Без доступов ничего не выдумывает: выходит с кодом 3 и ничего не меняет.
# ============================================================================
set -euo pipefail
APP="${APP:-/opt/kilim}"
LOG="${LOG:-/var/log/kilim-stock-check.log}"
RUN_USER="${RUN_USER:-kilim}"

mkdir -p "$(dirname "$LOG")"
exec > >(tee -a "$LOG") 2>&1

step() { printf '\n== %s ==\n' "$*"; }
die() { printf '\nОСТАНОВКА: %s\n' "$*" >&2; exit 1; }

step "0. Контекст"
echo "  время: $(date -u '+%Y-%m-%d %H:%M:%SZ'), от кого: $(id -un)"
[ -d "$APP" ] || die "нет каталога $APP"
[ -f "$APP/.env" ] || die "нет $APP/.env"
[ -f "$APP/scripts/verify_live_stock.py" ] || die "на проде нет scripts/verify_live_stock.py — сначала выкладка (kilim-deploy)"

step "1. Переменные окружения (значения не печатаются)"
set -a; . "$APP/.env"; set +a
for k in SUPPLIER_LOGIN SUPPLIER_PASSWORD DATABASE_URL; do
  if [ -n "${!k:-}" ]; then echo "  $k: задан"; else echo "  $k: НЕ ЗАДАН"; fi
done
[ -n "${SUPPLIER_LOGIN:-}" ] && [ -n "${SUPPLIER_PASSWORD:-}" ] \
  || die "в $APP/.env нет SUPPLIER_LOGIN/SUPPLIER_PASSWORD — сверка остатков невозможна, статусы остаются «Наличие уточняется»"

step "2. Python-зависимости скрипта сверки"
python3 - <<'PY' || die "нет python-зависимостей (requests/bs4/json5). Установите: apt-get install -y python3-requests python3-bs4 && pip3 install --break-system-packages json5"
import requests, bs4, json5
print("  requests/bs4/json5: есть")
PY

step "3. Сверка с кабинетами поставщиков"
cd "$APP"
python3 scripts/verify_live_stock.py --apply || die "сверка не выполнена (см. вывод выше). Остатки не изменены, наличие по-прежнему не подтверждено"
chown "$RUN_USER:$RUN_USER" "$APP/data/catalog.json" 2>/dev/null || true

step "4. Разнос остатков в PostgreSQL"
if [ -n "${DATABASE_URL:-}" ]; then
  node scripts/sync-stock-db.cjs || die "синхронизация в базу не удалась — смотрите вывод"
else
  echo "  DATABASE_URL не задан — остатки в базу не заливались, сайт останется на «Наличие уточняется»"
fi

step "5. Сводка по каталогу"
python3 - <<'PY'
import json, collections
c = json.load(open('/opt/kilim/data/catalog.json'))
sizes = [(p.get('supplier'), s) for p in c for s in p.get('sizes', [])]
per = collections.defaultdict(collections.Counter)
for sup, s in sizes:
    per[sup][s.get('stockStatus') or '—'] += 1
for sup in sorted(per):
    print('  ' + str(sup) + ': ' + ', '.join(f'{k} — {v}' for k, v in per[sup].most_common()))
print('  всего вариантов:', len(sizes))
checks = [s.get('stockCheckedAt') for _, s in sizes if s.get('stockCheckedAt')]
print('  с отметкой проверки:', len(checks), ('последняя: ' + max(checks)) if checks else '')
PY

echo
echo "Готово. Сайт отдаёт наличие из базы: при открытии карточки запрашивается stock-db,"
echo "перед оформлением заказа наличие перепроверяется повторно."
