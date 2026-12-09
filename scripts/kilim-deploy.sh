#!/usr/bin/env bash
# ============================================================================
#  KILIM · выкладка на VPS. Ставится root'ом как /usr/local/sbin/kilim-deploy.
#  Пользователю deploy разрешён только запуск этого файла (одна строка sudoers).
#
#  Схема:
#    /srv/kilim-src   — рабочая копия ветки (root, обновляется из GitHub по HTTPS)
#    /opt/kilim       — прод (SystemD kilim.service), /opt/kilim/.env не трогаем
#
#  Шаги: git → npm ci → тесты → бэкап кода → rsync (без .env) → права → рестарт →
#        проверка 200 и маркеров сборки; при неудаче — автоматический откат.
#
#  Использование (root или через sudo для deploy):
#    kilim-deploy              обычная выкладка с тестами
#    kilim-deploy --no-tests   без тестов (например, повтор после сбоя сети)
#    kilim-deploy --dry-run    показать план, ничего не менять
# ============================================================================
set -euo pipefail

SRC="${SRC:-/srv/kilim-src}"
APP="${APP:-/opt/kilim}"
BRANCH="${BRANCH:-audit/2026-12-09-fixes}"
REMOTE="${REMOTE:-https://github.com/nazlybeitullaeva-boop/miraj-carpets-site.git}"
SERVICE="${SERVICE:-kilim.service}"
RUN_USER="${RUN_USER:-kilim}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/kilim}"
LOG="${LOG:-/var/log/kilim-deploy.log}"
PORT="${PORT:-3000}"

DRY=0; TESTS=1
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --no-tests) TESTS=0 ;;
    *) echo "Неизвестный аргумент: $a" >&2; exit 2 ;;
  esac
done

mkdir -p "$(dirname "$LOG")" "$BACKUP_DIR"
exec > >(tee -a "$LOG") 2>&1
trap 'echo "СБОЙ на строке $LINENO" >&2' ERR

step() { printf '\n== %s ==\n' "$*"; }
run() { if [ "$DRY" = 1 ]; then printf '  (dry-run) %s\n' "$*"; else printf '  $ %s\n' "$*"; "$@"; fi; }
die() { printf '\nОСТАНОВКА: %s\n' "$*" >&2; exit 1; }

step "0. Контекст"
echo "  время:    $(date -u '+%Y-%m-%d %H:%M:%SZ')"
echo "  от кого:  $(id -un)"
echo "  источник: $REMOTE ($BRANCH)"
echo "  каталог:  $SRC → $APP"
echo "  сервис:   $SERVICE"
[ -d "$APP" ] || die "нет каталога $APP"
[ -f "$APP/.env" ] || die "нет $APP/.env — выкладка без него бессмысленна"
ENV_SUM_BEFORE="$(md5sum "$APP/.env" | awk '{print $1}')"

step "1. Код из GitHub"
if [ ! -d "$SRC/.git" ]; then
  run mkdir -p "$(dirname "$SRC")"
  run git clone --branch "$BRANCH" "$REMOTE" "$SRC"
else
  run git -C "$SRC" fetch --prune origin
  run git -C "$SRC" checkout -f "$BRANCH"
  run git -C "$SRC" reset --hard "origin/$BRANCH"
fi
COMMIT="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo '?')"
echo "  коммит: $COMMIT — $(git -C "$SRC" log -1 --format=%s 2>/dev/null | cut -c1-80)"

step "2. Зависимости"
run npm --prefix "$SRC" ci --no-audit --no-fund

step "3. Тесты"
if [ "$TESTS" = 1 ]; then
  if [ "$DRY" = 1 ]; then
    echo "  (dry-run) npm test в $SRC"
  else
    ( cd "$SRC" && npm test ) || die "тесты не прошли — на прод ничего не выложено"
  fi
else
  echo "  пропущено (--no-tests)"
fi

step "4. Бэкап текущего кода"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE="$BACKUP_DIR/code-$STAMP.tar.gz"
run tar czf "$ARCHIVE" -C "$(dirname "$APP")" --exclude="$(basename "$APP")/.env" --exclude="$(basename "$APP")/node_modules" "$(basename "$APP")"
[ "$DRY" = 1 ] || echo "  бэкап: $ARCHIVE ($(du -h "$ARCHIVE" | cut -f1))"

step "5. Выкладка (без .env, без node_modules)"
run rsync -a --delete --exclude '.env' --exclude 'node_modules' --exclude '.git' "$SRC"/ "$APP"/
run rsync -a --delete "$SRC"/node_modules/ "$APP"/node_modules/
if [ "$DRY" = 1 ]; then
  echo "  (dry-run) chown -R $RUN_USER:$RUN_USER $APP; chmod 600 $APP/.env"
else
  chown -R "$RUN_USER:$RUN_USER" "$APP"
  chmod 600 "$APP/.env"
fi
ENV_SUM_AFTER="$(md5sum "$APP/.env" 2>/dev/null | awk '{print $1}' || echo missing)"
[ "$ENV_SUM_BEFORE" = "$ENV_SUM_AFTER" ] || die "файл .env изменился при выкладке — остановка (проверьте $APP/.env)"

step "6. Рестарт и проверка"
run systemctl restart "$SERVICE"
[ "$DRY" = 1 ] || sleep 3
CODE="$(curl -fsS -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || true)"
CODE="${CODE:-000}"
echo "  локальный HTTP: $CODE"
MARK="$(curl -fsS -m 10 "http://127.0.0.1:$PORT/" 2>/dev/null | grep -c 'stock-lamp' || true)"
echo "  маркер новой сборки (stock-lamp): ${MARK:-0}"

if [ "$DRY" = 1 ]; then
  echo "  (dry-run) откат не потребуется"
elif [ "$CODE" != "200" ] || [ "${MARK:-0}" -lt 1 ]; then
  echo "  ! сборка не поднялась — откатываюсь на бэкап"
  tar xzf "$ARCHIVE" -C "$(dirname "$APP")"
  chown -R "$RUN_USER:$RUN_USER" "$APP"
  systemctl restart "$SERVICE"
  sleep 3
  echo "  после отката HTTP: $(curl -fsS -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || echo 000)"
  journalctl -u "$SERVICE" -n 15 --no-pager 2>/dev/null | tail -15
  die "выкладка отменена, прод на предыдущей версии"
fi

step "7. Итог"
echo "  коммит на проде: $COMMIT"
if [ "$DRY" = 1 ]; then
  echo "  (dry-run) systemctl is-active/status $SERVICE"
else
  systemctl is-active "$SERVICE" || true
  systemctl status "$SERVICE" --no-pager 2>/dev/null | head -5 || true
fi
echo "  лог выкладки: $LOG"
