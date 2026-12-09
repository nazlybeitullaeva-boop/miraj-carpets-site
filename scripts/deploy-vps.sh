#!/usr/bin/env bash
# Деплой KILIM на VPS: бэкап → деплой кода → тесты → миграции → данные → сервис → проверка.
# Скрипт запускает ЧЕЛОВЕК на сервере; из репозитория ничего не выполняется само.
#
# Использование:
#   sudo -u kilim ./scripts/deploy-vps.sh --dry-run     # показать шаги, ничего не менять
#   sudo -u kilim ./scripts/deploy-vps.sh               # обычный деплой
#   sudo -u kilim ./scripts/deploy-vps.sh --no-seed     # без seed-infra/sync (например, при откате)
#
# Что нужно заранее: /etc/kilim.env (права 600) с DATABASE_URL, TELEGRAM_*, SITE_URL;
# путь к рабочей копии в APP_DIR (по умолчанию /opt/kilim).
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/kilim}"
BRANCH="${BRANCH:-audit/2026-12-09-fixes}"
SERVICE="${SERVICE:-shop}"        # имя systemd-сервиса сайта (см. docs/PAYMENTS.md)
ENV_FILE="${ENV_FILE:-/etc/kilim.env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/kilim}"
PORT="${PORT:-3000}"

DRY=0; SEED=1; SUDO=""
if [ "$(id -u)" != "0" ] && command -v sudo >/dev/null; then SUDO="sudo"; fi   # деплой-пользователю разрешён только systemctl
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --no-seed) SEED=0 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "Неизвестный аргумент: $arg" >&2; exit 2 ;;
  esac
done

step() { echo; echo "== $* =="; }
run() {
  if [ "$DRY" = "1" ]; then echo "  (dry-run) $*"; else echo "  $ $*"; "$@"; fi
}
die() { echo "ОШИБКА: $*" >&2; exit 1; }

step "0. Проверки окружения"
[ -d "$APP_DIR/.git" ] || die "нет git-репозитория в $APP_DIR"
[ -f "$ENV_FILE" ] || die "нет $ENV_FILE с переменными окружения"
perms=$(stat -c '%a' "$ENV_FILE")
[ "$perms" = "600" ] || echo "ВНИМАНИЕ: $ENV_FILE имеет права $perms, нужно 600"
set -a; . "$ENV_FILE"; set +a
[ -n "${DATABASE_URL:-}" ] || die "в $ENV_FILE нет DATABASE_URL"
command -v node >/dev/null || die "нет node"
command -v pg_dump >/dev/null || echo "ВНИМАНИЕ: нет pg_dump (apt install postgresql-client) — бэкап не сделать"

cd "$APP_DIR"
CURRENT=$(git rev-parse --short HEAD)
echo "  текущий коммит: $CURRENT, ветка деплоя: $BRANCH"

step "1. Бэкап базы (ТЗ §35) — без него дальше не идём"
run mkdir -p "$BACKUP_DIR"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
if [ "$DRY" = "1" ]; then
  echo "  (dry-run) node scripts/backup-db.cjs $BACKUP_DIR"
else
  node scripts/backup-db.cjs "$BACKUP_DIR"
  ls -lh "$BACKUP_DIR" | tail -3
  [ -n "$(ls -A "$BACKUP_DIR" 2>/dev/null)" ] || die "бэкап не создан — остановка"
fi

step "2. Код: fetch + fast-forward на нужную ветку"
run git fetch --prune origin
run git checkout "$BRANCH"
run git pull --ff-only origin "$BRANCH"
NEW=$(git rev-parse --short HEAD)
echo "  будет развёрнут: $NEW (было $CURRENT)"

step "3. Зависимости"
if [ -f package-lock.json ]; then run npm ci --omit=dev; else run npm install --omit=dev; fi

step "4. Тесты перед выкладкой (401 тест, без сети)"
run npm test

step "5. Миграции (идемпотентно)"
run node -e "require('./lib/db.cjs').db().then(p=>p.query(require('./lib/schema.cjs'))).then(()=>console.log('schema ok'))"

if [ "$SEED" = "1" ]; then
  step "6. Данные владельца и склад"
  run node scripts/seed-infra.cjs
  run node scripts/sync-stock-db.cjs
else
  step "6. Данные владельца и склад — пропущено (--no-seed)"
fi

step "7. Перезапуск сервиса"
run $SUDO systemctl restart "$SERVICE"
run $SUDO systemctl --no-pager --lines=15 status "$SERVICE" || true

step "8. Проверка после выкладки"
if [ "$DRY" = "1" ]; then
  echo "  (dry-run) curl http://127.0.0.1:$PORT/ и блок «Состояние системы» в CRM"
else
  sleep 2
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/" || echo 000)
  echo "  GET / → HTTP $code"
  [ "$code" = "200" ] || die "сайт не отвечает 200 (journalctl -u $SERVICE -n 80)"
  $SUDO systemctl list-timers 'kilim*' --no-pager || true
  echo "  не забыть: CRM → «Инфраструктура» → «Состояние системы» должно быть заполнено"
fi

step "Готово: $CURRENT → $NEW"
echo "Откат кода:    git checkout $CURRENT && systemctl restart $SERVICE"
echo "Откат данных:  восстановить дамп из $BACKUP_DIR (pg_restore --clean --if-exists)"
