#!/usr/bin/env bash
# ============================================================================
#  KILIM · выкладка на VPS. Устанавливается root'ом как /usr/local/sbin/kilim-deploy.
#  Пользователю deploy разрешён ТОЛЬКО запуск этого файла без аргументов.
#
#  Модель безопасности:
#   • root делает только: снимок, бэкап БД, копирование файлов, chown, рестарт, откат;
#   • npm ci / npm test / python / node — только от непривилегированного пользователя kilim;
#   • код берётся по ФИКСИРОВАННОМУ commit SHA (TRUSTED_SHA), ветка GitHub не используется;
#   • .env и data/ на сервере не изменяются, .env сверяется по md5;
#   • откат автоматический и полный: файлы из снимка + дамп PostgreSQL + рестарт.
# ============================================================================
set -euo pipefail

# --- закреплённый коммит: менять только вместе с повторной проверкой кода ---
readonly TRUSTED_SHA="cc337a02db7f4e4d29600e6aeee983f53a44ad21"
readonly REMOTE="https://github.com/nazlybeitullaeva-boop/miraj-carpets-site.git"
readonly APP="/opt/kilim"
readonly BUILD="/srv/kilim-build"
readonly BACKUP="/var/backups/kilim"
readonly LOG="/var/log/kilim-deploy.log"
readonly SERVICE="kilim.service"
readonly RUN_USER="kilim"
readonly PORT="3000"
readonly BUILD_USER="kilim"

if [ "$(id -u)" != 0 ]; then echo "запускать от root (через sudo)" >&2; exit 1; fi
if [ "$#" != 0 ]; then echo "аргументы не поддерживаются — выкладка всегда с тестами по закреплённому SHA" >&2; exit 2; fi
[[ "$TRUSTED_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "TRUSTED_SHA не задан" >&2; exit 1; }

install -d -m 700 -o root -g root "$BACKUP"
: > "$LOG"; chmod 600 "$LOG"
exec > >(tee -a "$LOG") 2>&1

step() { printf '\n== %s ==\n' "$*"; }
die() { printf '\nОСТАНОВКА: %s\n' "$*" >&2; exit 1; }

step "0. Контекст"
echo "  время:   $(date -u '+%Y-%m-%d %H:%M:%SZ')"
echo "  коммит:  $TRUSTED_SHA (закреплён в скрипте, ветка не используется)"
echo "  каталог: $APP, сервис: $SERVICE, пользователь сервиса: $RUN_USER"
[ -d "$APP" ] || die "нет $APP"
[ -f "$APP/.env" ] || die "нет $APP/.env"
ENV_MD5_BEFORE="$(md5sum "$APP/.env" | awk '{print $1}')"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SNAP="$BACKUP/snap-$STAMP"
DUMP="$BACKUP/db-$STAMP.dump"
RESTORE_NEEDED=0

# ---------------------------------------------------------------- 1. снимок
step "1. Снимок файлов (hardlink, мгновенно, место не расходуется)"
cp -al "$APP" "$SNAP" || die "не удалось сделать снимок $APP"
find "$SNAP" -name '.env' -delete || true            # секреты в резервные копии не попадают
echo "  снимок: $SNAP"

step "2. Бэкап PostgreSQL"
DBNAME="$(sed -n 's|^DATABASE_URL=.*/\([A-Za-z0-9_]*\)["'"'"']*$|\1|p' "$APP/.env" | tail -1)"
[ -n "$DBNAME" ] || die "не удалось определить имя базы из DATABASE_URL"
echo "  база: $DBNAME"
runuser -u postgres -- pg_dump -Fc -d "$DBNAME" > "$DUMP" || die "pg_dump не удался — выкладка отменена"
chmod 600 "$DUMP"
[ -s "$DUMP" ] || die "дамп пустой — выкладка отменена"
echo "  дамп: $DUMP ($(du -h "$DUMP" | cut -f1))"

rollback() {
  echo
  echo "!! ОТКАТ: возвращаю файлы, базу и сервис к состоянию $STAMP"
  rsync -a --delete "$SNAP"/ "$APP"/ || echo "  ! файлы восстановлены не полностью" >&2
  if [ -s "$DUMP" ]; then
    runuser -u postgres -- pg_restore --clean --if-exists -d "$DBNAME" "$DUMP" >/dev/null 2>&1 \
      || echo "  ! откат базы вернул не всё (см. $DUMP)" >&2
  fi
  chown -R "$RUN_USER:$RUN_USER" "$APP"
  chmod 600 "$APP/.env"
  systemctl restart "$SERVICE" || true
  sleep 3
  echo "  после отката HTTP: $(curl -fsS -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || echo 000)"
}
trap 'rc=$?; if [ "$RESTORE_NEEDED" = 1 ]; then rollback; fi; exit $rc' EXIT

# ------------------------------------------------------------- 3. сборка
step "3. Сборка в $BUILD от пользователя $BUILD_USER (root код не исполняет)"
install -d -m 750 -o "$BUILD_USER" -g "$BUILD_USER" "$BUILD"
chown -R "$BUILD_USER:$BUILD_USER" "$BUILD"
if [ ! -d "$BUILD/.git" ]; then
  runuser -u "$BUILD_USER" -- git init -q "$BUILD"
  runuser -u "$BUILD_USER" -- git -C "$BUILD" remote add origin "$REMOTE"
fi
runuser -u "$BUILD_USER" -- git -C "$BUILD" fetch -q --prune origin '+refs/heads/*:refs/remotes/origin/*' \
  || die "не удалось получить данные из GitHub"
runuser -u "$BUILD_USER" -- git -C "$BUILD" cat-file -e "${TRUSTED_SHA}^{commit}" 2>/dev/null \
  || die "коммит $TRUSTED_SHA отсутствует в репозитории — выкладка отменена"
runuser -u "$BUILD_USER" -- git -C "$BUILD" checkout -q -f "$TRUSTED_SHA" || die "не удалось перейти на $TRUSTED_SHA"
HEAD_SHA="$(runuser -u "$BUILD_USER" -- git -C "$BUILD" rev-parse HEAD)"
[ "$HEAD_SHA" = "$TRUSTED_SHA" ] || die "в сборке не тот коммит ($HEAD_SHA) — выкладка отменена"
echo "  сборка на коммите: $HEAD_SHA"
runuser -u "$BUILD_USER" -- bash -c "cd '$BUILD' && npm ci --no-audit --no-fund --ignore-scripts" || die "npm ci не удался"
# --ignore-scripts: lifecycle-скрипты зависимостей не исполняются даже под kilim
runuser -u "$BUILD_USER" -- bash -c "cd '$BUILD' && npm test" || die "тесты не прошли — на прод ничего не выложено"
echo "  тесты: пройдены"

# ----------------------------------------------------------- 4. выкладка
step "4. Выкладка кода (без .env, без data/, без node_modules)"
RESTORE_NEEDED=1
rsync -a --exclude '.env' --exclude 'data/' --exclude 'node_modules/' --exclude '.git/' "$BUILD"/ "$APP"/ || die "rsync кода не удался"
rsync -a --exclude '.env' "$BUILD/node_modules/" "$APP/node_modules/" || die "rsync зависимостей не удался"
chown -R "$RUN_USER:$RUN_USER" "$APP"
chmod 600 "$APP/.env"
[ "$ENV_MD5_BEFORE" = "$(md5sum "$APP/.env" | awk '{print $1}')" ] || die "файл .env изменился при выкладке"
echo "  файлы обновлены, .env не изменён (md5 совпадает), data/ не тронуты"

# ------------------------------------------------- 5. рестарт и проверка
step "5. Рестарт и проверка сборки"
systemctl restart "$SERVICE" || die "systemctl restart не удался"
sleep 4
PAGE="$(curl -fsS -m 10 "http://127.0.0.1:$PORT/" 2>/dev/null || true)"
CODE="$(curl -fsS -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || true)"
CODE="${CODE:-000}"
LAMP="$(printf '%s' "$PAGE" | grep -c 'stock-lamp' || true)"
DBAPI="$(printf '%s' "$PAGE" | grep -c 'stock-db' || true)"
echo "  HTTP: $CODE | маркеров stock-lamp: ${LAMP:-0} | stock-db: ${DBAPI:-0}"
{
  echo "  служба: $(systemctl is-active "$SERVICE" || true)"
  echo "  ответ API: $(curl -fsS -m 10 -X POST "http://127.0.0.1:$PORT/api/catalog" -H 'content-type: application/json' -H 'x-requested-with: Mirazh' -d '{"action":"stock-db","ids":["kovry-opt-48492"]}' 2>/dev/null | head -c 160 || true)"
}
if [ "$CODE" != "200" ] || [ "${LAMP:-0}" -lt 1 ] || [ "${DBAPI:-0}" -lt 1 ]; then
  echo "  ! новая сборка не подтвердилась"
  journalctl -u "$SERVICE" -n 20 --no-pager 2>/dev/null | tail -20 || true
  die "выкладка отменена, выполняется откат"
fi
RESTORE_NEEDED=0

step "6. Итог"
echo "  на проде коммит: $TRUSTED_SHA"
echo "  бэкап файлов: $SNAP"
echo "  бэкап БД:     $DUMP"
echo "  лог (600):    $LOG"
echo "  старые снимки можно удалять: find $BACKUP -maxdepth 1 -name 'snap-*' -mtime +14 -exec rm -rf {} +"
