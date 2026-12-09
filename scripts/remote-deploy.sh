#!/usr/bin/env bash
# ============================================================================
#  KILIM · выкладка новой версии на VPS (запускается пользователем deploy на сервере)
#
#  Что делает по шагам и что проверяет — видно в консоли:
#   1. проверки: репозиторий, ветка, чистота рабочего дерева;
#   2. git fetch + переход на бранч деплоя (без перезаписи локальных правок);
#   3. npm ci и npm test — при красных тестах деплой останавливается;
#   4. рестарт сервиса через sudo и проверка, что сайт отвечает;
#   5. синхронизация склада: запускается, только если доступны переменные окружения
#      (SUPPLIER_LOGIN/SUPPLIER_PASSWORD/DATABASE_URL). Иначе честно пишет, чего не хватает,
#      и НЕ трогает остатки.
#   6. отчёт: коммит, статус сервиса, таймеры, последний прогон синхронизации.
#
#  Запуск:  ./scripts/remote-deploy.sh            (обычная выкладка)
#           ./scripts/remote-deploy.sh --no-tests (только код и рестарт)
#           ./scripts/remote-deploy.sh --dry-run  (показать план)
# ============================================================================
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/kilim}"
BRANCH="${BRANCH:-audit/2026-12-09-fixes}"
SERVICE="${SERVICE:-${SVC:-}}"
ENV_FILE="${ENV_FILE:-/etc/kilim.env}"
DRY=0; TESTS=1
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --no-tests) TESTS=0 ;;
    *) echo "Неизвестный аргумент: $a" >&2; exit 2 ;;
  esac
done

step() { printf '\n== %s ==\n' "$*"; }
run() { if [ "$DRY" = 1 ]; then printf '  (dry-run) %s\n' "$*"; else printf '  $ %s\n' "$*"; "$@"; fi; }
die() { printf '\nОСТАНОВКА: %s\n' "$*" >&2; exit 1; }

step "0. Окружение"
[ -d "$APP_DIR/.git" ] || die "нет git-репозитория в $APP_DIR"
if [ -z "$SERVICE" ]; then
  for u in kilim.service shop.service kilim-site.service; do
    systemctl list-unit-files --no-legend 2>/dev/null | awk '{print $1}' | grep -qx "$u" && { SERVICE="$u"; break; }
  done
fi
[ -n "$SERVICE" ] || die "не нашёл сервис сайта; укажите SERVICE=имя.service"
echo "  каталог: $APP_DIR"
echo "  ветка:   $BRANCH"
echo "  сервис:  $SERVICE"
echo "  кто я:   $(id -un) ($(id -nG))"

cd "$APP_DIR"
step "1. Состояние репозитория"
git rev-parse --abbrev-ref HEAD
if [ -n "$(git status --porcelain)" ]; then
  git status --short | head -20
  die "в рабочем дереве есть незакоммиченные изменения — сначала разберитесь с ними (git stash / git checkout)"
fi
BEFORE="$(git rev-parse --short HEAD)"
echo "  текущий коммит: $BEFORE"

step "2. Код с GitHub"
run git fetch --prune origin
run git checkout "$BRANCH"
run git merge --ff-only "origin/$BRANCH"
AFTER="$(git rev-parse --short HEAD)"
echo "  было: $BEFORE → стало: $AFTER"

step "3. Зависимости и тесты"
run npm ci --omit=dev=false
if [ "$TESTS" = 1 ]; then
  run npm test
else
  echo "  тесты пропущены по --no-tests"
fi

step "4. Рестарт сервиса и проверка сайта"
run sudo systemctl restart "$SERVICE"
run sudo systemctl is-active "$SERVICE"
sleep 2
HEALTH="$(curl -fsS -m 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ || true)"
echo "  локальный HTTP: ${HEALTH:-нет ответа}"
[ "$HEALTH" = "200" ] || echo "  ! сайт локально не ответил 200 — смотрите журнал ниже"

step "5. Синхронизация склада (только при наличии доступов)"
READABLE=0
if [ -r "$ENV_FILE" ]; then
  set -a; . "$ENV_FILE"; set +a
  READABLE=1
fi
if [ "$READABLE" = 1 ] && [ -n "${SUPPLIER_LOGIN:-}" ] && [ -n "${SUPPLIER_PASSWORD:-}" ]; then
  echo "  доступы к кабинетам поставщиков найдены — запускаю фактическую сверку"
  run python3 scripts/verify_live_stock.py --apply || die "сверка не прошла: остатки не обновлялись"
  [ -n "${DATABASE_URL:-}" ] && run node scripts/sync-stock-db.cjs
elif [ "$READABLE" = 1 ]; then
  echo "  ! в $ENV_FILE нет SUPPLIER_LOGIN/SUPPLIER_PASSWORD — фактическая сверка НЕ выполнена,"
  echo "    остатки не обновлялись (статусы остаются «Наличие уточняется»)"
else
  echo "  ! $ENV_FILE недоступен пользователю deploy (это нормально: в нём секреты)."
  echo "    Сверку запускает root или тот пользователь, под которым работает сервис."
fi

step "6. Отчёт"
echo "  коммит:  $(git rev-parse --short HEAD) ($(git log -1 --format=%s | cut -c1-70))"
sudo systemctl status "$SERVICE" --no-pager 2>/dev/null | head -6 || true
echo
echo "  таймеры синхронизации:"
sudo systemctl list-timers --all 2>/dev/null | grep -iE 'kilim|shop|stock|sync|NEXT' || echo "    (таймеров синхронизации нет)"
echo
echo "  последние строки журнала сервиса:"
sudo journalctl -u "$SERVICE" --no-pager -n 15 2>/dev/null | tail -15 || true
