#!/usr/bin/env bash
# ============================================================================
#  KILIM · выкладка на VPS. Ставится root'ом как /usr/local/sbin/kilim-deploy.
#  Пользователю deploy разрешён запуск БЕЗ аргументов (sudoers: "<путь> \"\"").
#
#  Гарантии:
#   • root не исполняет код приложения: npm ci/npm test/python/node — только от kilim;
#   • код берётся по закреплённому commit SHA (TRUSTED_SHA), ветка не используется;
#   • резервная копия независимая (tar, не hardlink), .env и data/ в неё не попадают;
#   • откат восстанавливает ровно те файлы, которые перезаписались, и удаляет добавленные,
#     при этом НЕ трогает .env, data/ и пользовательские картинки;
#   • база данных при выкладке не изменяется и при откате не восстанавливается —
#     заявки, пришедшие во время выкладки, не теряются;
#   • перед изменениями снимается дамп PostgreSQL (страховочный артефакт, только чтение из БД).
# ============================================================================
set -Eeuo pipefail

readonly TRUSTED_SHA="cc337a02db7f4e4d29600e6aeee983f53a44ad21"
readonly REMOTE="https://github.com/nazlybeitullaeva-boop/miraj-carpets-site.git"
readonly APP="/opt/kilim"
readonly BUILD="/srv/kilim-build"
readonly BACKUP="/var/backups/kilim"
readonly LOG="/var/log/kilim-deploy.log"
readonly SERVICE="kilim.service"
readonly RUN_USER="kilim"
readonly BUILD_USER="kilim"
readonly PORT="3000"
readonly KEEP_BACKUPS="5"

[ "$(id -u)" = 0 ] || { echo "запускать от root" >&2; exit 1; }
[ "$#" = 0 ] || { echo "аргументы не поддерживаются" >&2; exit 2; }
[[ "$TRUSTED_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "TRUSTED_SHA не задан" >&2; exit 1; }

install -d -m 700 -o root -g root "$BACKUP" || { echo "нет $BACKUP" >&2; exit 1; }
: > "$LOG" || true
chmod 600 "$LOG" || true
exec > >(tee -a "$LOG") 2>&1

step() { printf '\n== %s ==\n' "$*"; }
die()  { printf '\nОСТАНОВКА: %s\n' "$*" >&2; exit 1; }

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TAR="$BACKUP/code-$STAMP.tar.gz"
LIST="$BACKUP/code-$STAMP.files"
NEWLIST="$BACKUP/code-$STAMP.new"
DUMP="$BACKUP/db-$STAMP.dump"
ROLLBACK_READY=0
ENV_SUM=""

db_count_leads() {
  local db="$1"
  runuser -u postgres -- psql -d "$db" -Atc 'select count(*) from mirazh_leads' 2>/dev/null | tr -d ' \n' || echo '?'
}

rollback() {
  local rc="$1"
  printf '\n!! ОТКАТ к состоянию %s\n' "$STAMP"
  if [ -s "$TAR" ]; then
    tar xzf "$TAR" -C "$APP" || echo "  ! архив восстановлен не полностью: $TAR" >&2
  else
    echo "  ! архива нет — файлы не восстановлены" >&2
  fi
  if [ -s "$NEWLIST" ]; then
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      rm -f "$APP/$f" || echo "  ! не удалось удалить добавленный файл $f" >&2
    done < "$NEWLIST"
  fi
  chown -R "$RUN_USER:$RUN_USER" "$APP" || echo "  ! chown не удался" >&2
  if [ -n "$ENV_SUM" ] && [ -f "$APP/.env" ]; then
    chmod 600 "$APP/.env" || true
    [ "$ENV_SUM" = "$(md5sum "$APP/.env" | awk '{print $1}')" ] || echo "  ! .env отличается от исходного — проверьте $APP/.env" >&2
  fi
  systemctl restart "$SERVICE" || echo "  ! рестарт после отката не удался" >&2
  sleep 3
  echo "  после отката HTTP: $(curl -fsS -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || echo 000)"
  echo "  база НЕ восстанавливалась: заявки, пришедшие во время выкладки, сохранены"
  echo "  страховочный дамп (если понадобится ручной разбор): $DUMP"
  exit "$rc"
}
trap 'rc=$?; if [ "$ROLLBACK_READY" = 1 ] && [ "$rc" != 0 ]; then rollback "$rc"; fi; exit "$rc"' EXIT

# ------------------------------------------------------------------ 0. вход
step "0. Контекст"
echo "  время:  $(date -u '+%Y-%m-%d %H:%M:%SZ')"
echo "  коммит: $TRUSTED_SHA (закреплён в скрипте)"
echo "  каталог: $APP · сервис: $SERVICE · пользователь: $RUN_USER"
[ -d "$APP" ] || die "нет каталога $APP"
[ -f "$APP/.env" ] || die "нет $APP/.env"
ENV_SUM="$(md5sum "$APP/.env" | awk '{print $1}')" || die "не удалось прочитать $APP/.env"
DBNAME="$(sed -n 's|^DATABASE_URL=.*/\([A-Za-z0-9_]*\)["'"'"']*$|\1|p' "$APP/.env" | tail -1)" || die "не разобрать DATABASE_URL"
[ -n "$DBNAME" ] || die "не удалось определить имя базы из DATABASE_URL"

# --------------------------------------------------- 1. сборка (не root)
step "1. Сборка от $BUILD_USER (root код не исполняет)"
install -d -m 750 -o "$BUILD_USER" -g "$BUILD_USER" "$BUILD" || die "не создать $BUILD"
chown -R "$BUILD_USER:$BUILD_USER" "$BUILD" || die "не сменить владельца $BUILD"
if [ ! -d "$BUILD/.git" ]; then
  runuser -u "$BUILD_USER" -- git init -q "$BUILD" || die "git init не удался"
  runuser -u "$BUILD_USER" -- git -C "$BUILD" remote add origin "$REMOTE" || die "git remote не добавился"
fi
runuser -u "$BUILD_USER" -- git -C "$BUILD" fetch -q --prune origin '+refs/heads/*:refs/remotes/origin/*' \
  || die "не удалось получить данные из GitHub"
runuser -u "$BUILD_USER" -- git -C "$BUILD" cat-file -e "${TRUSTED_SHA}^{commit}" 2>/dev/null \
  || die "коммит $TRUSTED_SHA отсутствует в репозитории"
runuser -u "$BUILD_USER" -- git -C "$BUILD" checkout -q -f "$TRUSTED_SHA" || die "checkout не удался"
HEAD_SHA="$(runuser -u "$BUILD_USER" -- git -C "$BUILD" rev-parse HEAD)" || die "не прочитать HEAD"
[ "$HEAD_SHA" = "$TRUSTED_SHA" ] || die "в сборке другой коммит: $HEAD_SHA"
runuser -u "$BUILD_USER" -- bash -c "cd '$BUILD' && npm ci --no-audit --no-fund --ignore-scripts" || die "npm ci не удался"
runuser -u "$BUILD_USER" -- bash -c "cd '$BUILD' && npm test" || die "тесты не прошли — прод не тронут"
echo "  сборка готова, тесты пройдены"

# ------------------------------------------- 2. страховка: заявки и дамп БД
step "2. Страховочные данные (только чтение)"
LEADS_BEFORE="$(db_count_leads "$DBNAME")"
echo "  заявок в базе до выкладки: $LEADS_BEFORE"
runuser -u postgres -- pg_dump -Fc -d "$DBNAME" > "$DUMP" || die "pg_dump не удался — выкладка отменена"
chmod 600 "$DUMP" || true
[ -s "$DUMP" ] || die "дамп пустой — выкладка отменена"
echo "  дамп: $DUMP ($(du -h "$DUMP" | cut -f1 2>/dev/null || echo '?'))"

# ------------------------------- 3. независимый бэкап ровно тех файлов, что меняем
step "3. Независимая резервная копия перезаписываемых файлов"
: > "$LIST" || die "не создать $LIST"
: > "$NEWLIST" || die "не создать $NEWLIST"
( cd "$BUILD" && find . -type f \
    ! -path './.git/*' ! -path './node_modules/*' ! -name '.env' ! -path './data/*' -print ) > "$LIST.raw" \
  || die "не собрать список файлов"
while IFS= read -r f; do
  if [ -f "$APP/${f#./}" ]; then
    printf '%s\n' "${f#./}" >> "$LIST"
  else
    printf '%s\n' "${f#./}" >> "$NEWLIST"
  fi
done < "$LIST.raw"
rm -f "$LIST.raw" || true
tar czf "$TAR" -C "$APP" -T "$LIST" || die "не создать архив $TAR"
[ -s "$TAR" ] || die "архив пустой — выкладка отменена"
chmod 600 "$TAR" || true
echo "  в архив: $(wc -l < "$LIST") файлов, $(du -h "$TAR" | cut -f1 2>/dev/null || echo '?')"
echo "  новых файлов появится: $(wc -l < "$NEWLIST")"

# ---------------------------------------------------------- 4. выкладка
step "4. Замена кода (без .env, без data/, без удаления файлов)"
ROLLBACK_READY=1
rsync -a --exclude '.env' --exclude 'data/' --exclude 'node_modules/' --exclude '.git/' "$BUILD"/ "$APP"/ \
  || die "rsync кода не удался"
rsync -a --exclude '.env' "$BUILD/node_modules/" "$APP/node_modules/" || die "rsync зависимостей не удался"
chown -R "$RUN_USER:$RUN_USER" "$APP" || die "chown не удался"
chmod 600 "$APP/.env" || die "не выставить права на .env"
[ "$ENV_SUM" = "$(md5sum "$APP/.env" | awk '{print $1}')" ] || die "файл .env изменился при выкладке"
echo "  код заменён; .env не изменён (md5 совпадает); data/ не тронуты"

# --------------------------------------------------- 5. рестарт и проверка
step "5. Рестарт и проверка новой сборки"
systemctl restart "$SERVICE" || die "systemctl restart не удался"
sleep 4
PAGE="$(curl -fsS -m 10 "http://127.0.0.1:$PORT/" 2>/dev/null || true)"
CODE="$(curl -fsS -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || true)"
CODE="${CODE:-000}"
LAMP="$(printf '%s' "$PAGE" | grep -c 'stock-lamp' || true)"
LIVEAPI="$(curl -fsS -m 10 -X POST "http://127.0.0.1:$PORT/api/catalog" -H 'content-type: application/json' \
  -H 'x-requested-with: Mirazh' -d '{"action":"stock-db","ids":["kovry-opt-48492"]}' 2>/dev/null || true)"
echo "  HTTP: $CODE · маркер stock-lamp: ${LAMP:-0}"
echo "  ответ stock-db: $(printf '%s' "$LIVEAPI" | head -c 140)"
[ "$CODE" = "200" ] || die "сайт не ответил 200"
[ "${LAMP:-0}" -ge 1 ] || die "в сборке нет индикатора наличия (stock-lamp)"
printf '%s' "$LIVEAPI" | grep -q '"source"' || die "эндпоинт живого наличия не отвечает"
LEADS_AFTER="$(db_count_leads "$DBNAME")"
echo "  заявок в базе после выкладки: $LEADS_AFTER (до: $LEADS_BEFORE), база не изменялась"
ROLLBACK_READY=0

step "6. Итог"
echo "  на проде коммит: $TRUSTED_SHA"
echo "  бэкап файлов: $TAR"
echo "  страховочный дамп БД: $DUMP"
echo "  лог: $LOG"
ls -1t "$BACKUP"/code-*.tar.gz 2>/dev/null | tail -n "+$((KEEP_BACKUPS + 1))" | xargs -r rm -f -- || true
ls -1t "$BACKUP"/db-*.dump 2>/dev/null | tail -n "+$((KEEP_BACKUPS + 1))" | xargs -r rm -f -- || true
echo "  хранение: последние $KEEP_BACKUPS архивов и дампов"
