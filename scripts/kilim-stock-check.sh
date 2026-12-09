#!/usr/bin/env bash
# ============================================================================
#  KILIM · фактическая сверка остатков с кабинетами поставщиков.
#  Ставится root'ом как /usr/local/sbin/kilim-stock-check (root-only, deploy не имеет прав).
#
#  Модель безопасности: root НЕ исполняет код приложения. Python и Node запускаются
#  от непривилегированного пользователя сервиса (kilim) через runuser; секреты берутся
#  из /opt/kilim/.env внутри процесса kilim и в лог не попадают.
#
#  Шаги: проверка доступов → сверка с кабинетами (verify_live_stock.py --apply) →
#        разнос подтверждённых остатков в PostgreSQL (sync-stock-db.cjs) → сводка.
# ============================================================================
set -euo pipefail

readonly APP="/opt/kilim"
readonly LOG="/var/log/kilim-stock-check.log"
readonly RUN_USER="kilim"

[ "$(id -u)" = 0 ] || { echo "запускать от root" >&2; exit 1; }
[ "$#" = 0 ] || { echo "аргументы не поддерживаются" >&2; exit 2; }
install -m 600 /dev/null "$LOG" 2>/dev/null || true
exec > >(tee -a "$LOG") 2>&1

step() { printf '\n== %s ==\n' "$*"; }
die() { printf '\nОСТАНОВКА: %s\n' "$*" >&2; exit 1; }

step "0. Контекст"
echo "  время: $(date -u '+%Y-%m-%d %H:%M:%SZ')"
[ -f "$APP/.env" ] || die "нет $APP/.env"
[ -f "$APP/scripts/verify_live_stock.py" ] || die "в $APP нет scripts/verify_live_stock.py — сначала выкладка"

step "1. Доступы (значения не печатаются)"
runuser -u "$RUN_USER" -- bash -c 'set -a; . /opt/kilim/.env; set +a
  for k in SUPPLIER_LOGIN SUPPLIER_PASSWORD DATABASE_URL; do
    if [ -n "${!k:-}" ]; then echo "  $k: задан"; else echo "  $k: НЕ ЗАДАН"; fi
  done
  [ -n "${SUPPLIER_LOGIN:-}" ] && [ -n "${SUPPLIER_PASSWORD:-}" ]' \
  || die "в /opt/kilim/.env нет SUPPLIER_LOGIN/SUPPLIER_PASSWORD — сверка невозможна, статусы остаются «Наличие уточняется»"

step "2. Python-зависимости (от $RUN_USER)"
runuser -u "$RUN_USER" -- python3 -c 'import requests, bs4, json5; print("  requests/bs4/json5: есть")' \
  || die "нет python-зависимостей для $RUN_USER: apt-get install -y python3-requests python3-bs4 && runuser -u $RUN_USER -- pip3 install --user --break-system-packages json5"

step "3. Сверка с кабинетами обоих поставщиков"
runuser -u "$RUN_USER" -- bash -c 'set -a; . /opt/kilim/.env; set +a; cd /opt/kilim && python3 scripts/verify_live_stock.py --apply' \
  || die "сверка не выполнена (см. вывод). Остатки не изменены, наличие не подтверждено"

step "4. Разнос подтверждённых остатков в PostgreSQL"
runuser -u "$RUN_USER" -- bash -c 'set -a; . /opt/kilim/.env; set +a; cd /opt/kilim && node scripts/sync-stock-db.cjs' \
  || die "синхронизация в базу не удалась"

step "5. Сводка"
runuser -u "$RUN_USER" -- python3 - <<'PY'
import json, collections
c = json.load(open('/opt/kilim/data/catalog.json'))
sizes = [(p.get('supplier'), s) for p in c for s in p.get('sizes', [])]
per = collections.defaultdict(collections.Counter)
for sup, s in sizes:
    per[sup][s.get('stockStatus') or '—'] += 1
for sup in sorted(per):
    print('  ' + str(sup) + ': ' + ', '.join(f'{k} — {v}' for k, v in per[sup].most_common()))
print('  всего вариантов:', len(sizes))
stamps = [s.get('stockCheckedAt') for _, s in sizes if s.get('stockCheckedAt')]
print('  с отметкой проверки:', len(stamps), ('последняя: ' + max(stamps)) if stamps else '')
PY
echo
echo "Готово: подтверждённые остатки разнесены по базе — их видят сайт, карточки, корзина, CRM, ассистент и бот."
