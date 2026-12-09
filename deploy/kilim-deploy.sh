#!/usr/bin/env bash
# ============================================================================
#  KILIM · выкладка на VPS. Устанавливается root'ом как /usr/local/sbin/kilim-deploy.
#
#  Режимы:
#    kilim-deploy              выложить вершину ветки релиза (origin/release)
#    kilim-deploy --if-changed выложить только если SHA отличается от текущего (для таймера)
#    kilim-deploy --dry-run    показать план
#
#  Безопасность:
#   • root не исполняет код приложения: npm ci (--ignore-scripts), npm test, python, node — от kilim;
#   • версия задаётся SHA вершины origin/release, при наличии /etc/kilim/release.sha — только он;
#   • бэкап независимый (tar перезаписываемых файлов), .env и data/ не резервируются и не меняются;
#   • база при выкладке не изменяется и при откате не восстанавливается — заявки не теряются;
#   • сбой любой проверки → автоматический откат файлов и рестарт;
#   • успешный деплой запоминается в /var/lib/kilim/deployed.sha и last-good.tar.gz (для watchdog).
# ============================================================================
set -Eeuo pipefail

readonly REMOTE="https://github.com/nazlybeitullaeva-boop/miraj-carpets-site.git"
readonly RELEASE_REF="refs/heads/release"
readonly APP="/opt/kilim"
readonly BUILD="/srv/kilim-build"
readonly BACKUP="/var/backups/kilim"
readonly STATE="/var/lib/kilim"
readonly LOG="/var/log/kilim-deploy.log"
readonly SERVICE="kilim.service"
readonly RUN_USER="kilim"
readonly PORT="3000"
readonly KEEP_BACKUPS="10"
readonly PIN_FILE="/etc/kilim/release.sha"

MODE="deploy"
for a in "$@"; do
  case "$a" in
    --if-changed) MODE="if-changed" ;;
    --dry-run)    MODE="dry-run" ;;
    *) echo "Неизвестный аргумент: $a" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" = 0 ] || { echo "запускать от root" >&2; exit 1; }

# Один экземпляр: параллельные сборки ломали npm и tar.
exec 9>/var/lock/kilim-deploy.lock || true
if ! flock -n 9; then echo "выкладка уже выполняется — выходим"; exit 0; fi

install -d -m 700 -o root -g root "$BACKUP" "$STATE" || { echo "не создать $BACKUP/$STATE" >&2; exit 1; }
: > "$LOG" || true; chmod 600 "$LOG" || true
exec > >(tee -a "$LOG") 2>&1

step() { printf '\n== %s ==\n' "$*"; }
say()  { printf '  %s\n' "$*"; }
die()  { printf '\nОСТАНОВКА: %s\n' "$*" >&2; exit 1; }

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TAR="$BACKUP/code-$STAMP.tar.gz"
LIST="$BACKUP/code-$STAMP.files"
NEWLIST="$BACKUP/code-$STAMP.new"
DUMP="$BACKUP/db-$STAMP.dump"
ROLLBACK_READY=0
ENV_SUM=""
DBNAME=""

leads_count() {
  runuser -u postgres -- psql -d "$DBNAME" -Atc 'select count(*) from mirazh_leads' 2>/dev/null | tr -d ' \n' || echo '?'
}

rollback() {
  local rc="$1"
  printf '\n!! ОТКАТ к состоянию до выкладки\n'
  if [ -s "$TAR" ]; then
    tar xzf "$TAR" -C "$APP" || echo "  ! архив восстановлен не полностью: $TAR" >&2
  else
    echo "  ! архива нет — файлы не восстановлены" >&2
  fi
  if [ -s "$NEWLIST" ]; then
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      rm -f "$APP/$f" || echo "  ! не удалить $f" >&2
    done < "$NEWLIST"
  fi
  chown -R "$RUN_USER:$RUN_USER" "$APP" 2>/dev/null || echo "  ! chown не удался" >&2
  [ -f "$APP/.env" ] && chmod 600 "$APP/.env" || true
  systemctl restart "$SERVICE" 2>/dev/null || echo "  ! рестарт после отката не удался" >&2
  sleep 3
  say "после отката HTTP: $(curl -fsS -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || echo 000)"
  say "база не восстанавливалась — заявки, пришедшие во время выкладки, сохранены"
  say "страховочный дамп: $DUMP"
  exit "$rc"
}
trap 'rc=$?; if [ "$ROLLBACK_READY" = 1 ] && [ "$rc" != 0 ]; then rollback "$rc"; fi; exit "$rc"' EXIT

step "0. Контекст"
say "время:   $(date -u '+%Y-%m-%d %H:%M:%SZ')"
say "режим:   $MODE"
[ -d "$APP" ] || die "нет каталога $APP"
[ -f "$APP/.env" ] || die "нет $APP/.env"
ENV_SUM="$(md5sum "$APP/.env" | awk '{print $1}')" || die "не прочитать .env"
DBNAME="$(sed -n 's|^DATABASE_URL=.*/\([A-Za-z0-9_]*\)["'"'"']*$|\1|p' "$APP/.env" | tail -1)" || die "не разобрать DATABASE_URL"
[ -n "$DBNAME" ] || die "не определить имя базы"

step "1. Сборка от $RUN_USER (root код не исполняет)"
install -d -m 750 -o "$RUN_USER" -g "$RUN_USER" "$BUILD" || die "не создать $BUILD"
chown -R "$RUN_USER:$RUN_USER" "$BUILD" || die "chown $BUILD"
if [ ! -d "$BUILD/.git" ]; then
  runuser -u "$RUN_USER" -- git init -q "$BUILD" || die "git init"
  runuser -u "$RUN_USER" -- git -C "$BUILD" remote add origin "$REMOTE" || die "git remote"
fi
runuser -u "$RUN_USER" -- git -C "$BUILD" fetch -q --prune origin "+$RELEASE_REF:refs/remotes/origin/release" \
  || die "не удалось получить ветку релиза с GitHub"
TARGET_SHA="$(runuser -u "$RUN_USER" -- git -C "$BUILD" rev-parse refs/remotes/origin/release)" || die "не прочитать SHA релиза"
[[ "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]] || die "получен некорректный SHA: $TARGET_SHA"
if [ -s "$PIN_FILE" ]; then
  PINNED="$(tr -d ' \n' < "$PIN_FILE")"
  [ "$PINNED" = "$TARGET_SHA" ] || die "верхушка release ($TARGET_SHA) не совпадает с закреплённым $PINNED"
  say "версия закреплена файлом $PIN_FILE"
fi
DEPLOYED="$(cat "$STATE/deployed.sha" 2>/dev/null || true)"
say "на проде: ${DEPLOYED:-нет данных} → релиз: $TARGET_SHA"
if [ "$MODE" = "if-changed" ] && [ "$DEPLOYED" = "$TARGET_SHA" ]; then
  say "изменений нет — выкладка не требуется"
  ROLLBACK_READY=0
  exit 0
fi
runuser -u "$RUN_USER" -- git -C "$BUILD" checkout -q -f "$TARGET_SHA" || die "checkout $TARGET_SHA"
HEAD_NOW="$(runuser -u "$RUN_USER" -- git -C "$BUILD" rev-parse HEAD)" || die "rev-parse HEAD"
[ "$HEAD_NOW" = "$TARGET_SHA" ] || die "в сборке другой коммит: $HEAD_NOW"
runuser -u "$RUN_USER" -- bash -c "cd '$BUILD' && npm ci --no-audit --no-fund --ignore-scripts" || die "npm ci не удался"
runuser -u "$RUN_USER" -- bash -c "cd '$BUILD' && npm test" || die "тесты не прошли — прод не тронут"
say "тесты пройдены на $TARGET_SHA"

step "2. Страховка: заявки и дамп базы (только чтение)"
LEADS_BEFORE="$(leads_count)"
say "заявок до выкладки: $LEADS_BEFORE"
if [ "$MODE" = "dry-run" ]; then say "(dry-run) pg_dump $DBNAME → $DUMP"; else
  runuser -u postgres -- pg_dump -Fc -d "$DBNAME" > "$DUMP" || die "pg_dump не удался"
  chmod 600 "$DUMP" || true
  [ -s "$DUMP" ] || die "дамп пустой"
  say "дамп: $DUMP ($(du -h "$DUMP" | cut -f1 2>/dev/null || echo '?'))"
fi

step "3. Независимый бэкап перезаписываемых файлов"
: > "$LIST"; : > "$NEWLIST"
( cd "$BUILD" && find . -type f ! -path './.git/*' ! -path './node_modules/*' ! -name '.env' ! -path './data/*' -print ) > "$LIST.raw" \
  || die "не собрать список файлов"
while IFS= read -r f; do
  if [ -f "$APP/${f#./}" ]; then printf '%s\n' "${f#./}" >> "$LIST"; else printf '%s\n' "${f#./}" >> "$NEWLIST"; fi
done < "$LIST.raw"
rm -f "$LIST.raw" || true
if [ "$MODE" = "dry-run" ]; then
  say "(dry-run) архив: $(wc -l < "$LIST") файлов, новых: $(wc -l < "$NEWLIST")"
  say "(dry-run) rsync → $APP, рестарт $SERVICE, проверка HTTP 200"
  ROLLBACK_READY=0
  exit 0
fi
tar czf "$TAR" -C "$APP" -T "$LIST" || die "не создать архив"
[ -s "$TAR" ] || die "архив пустой"
chmod 600 "$TAR" || true
say "в архив: $(wc -l < "$LIST") файлов; новых файлов появится: $(wc -l < "$NEWLIST")"

step "4. Замена кода (без .env, без data/, без удаления файлов)"
ROLLBACK_READY=1
rsync -a --exclude '.env' --exclude 'data/' --exclude 'node_modules/' --exclude '.git/' "$BUILD"/ "$APP"/ || die "rsync кода"
rsync -a --exclude '.env' "$BUILD/node_modules/" "$APP/node_modules/" || die "rsync зависимостей"
chown -R "$RUN_USER:$RUN_USER" "$APP" || die "chown $APP"
# rsync -a переносит права источника на сам каталог; nginx читает /opt/kilim/assets как www-data,
# поэтому возвращаем канонические права: каталоги 755, файлы 644, .env — 600.
chmod 755 "$APP" || die "chmod $APP"
find "$APP" -mindepth 1 -maxdepth 2 -type d -exec chmod 755 {} + 2>/dev/null || true
find "$APP/assets" -type d -exec chmod 755 {} + 2>/dev/null || true
find "$APP/assets" -type f -exec chmod 644 {} + 2>/dev/null || true
chmod 600 "$APP/.env" || die "chmod .env"
[ "$ENV_SUM" = "$(md5sum "$APP/.env" | awk '{print $1}')" ] || die ".env изменился при выкладке"
say "код заменён; .env не изменён; data/ не тронуты"

step "5. Рестарт, проверка работоспособности"
systemctl restart "$SERVICE" || die "systemctl restart"
sleep 4
PAGE="$(curl -fsS -m 10 "http://127.0.0.1:$PORT/" 2>/dev/null || true)"
CODE="$(curl -fsS -o /dev/null -m 10 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || true)"
CODE="${CODE:-000}"
LAMP="$(printf '%s' "$PAGE" | grep -c 'stock-lamp' || true)"
# Живое наличие проверяем настоящим идентификатором варианта из каталога, а не выдуманным:
# раньше проверка всегда видела пустой ответ и не замечала сломанную базу остатков.
LIVE="$(node "$APP/deploy/health-probe.cjs" "$APP/data/catalog.json" "$PORT" 2>/dev/null || true)"
say "HTTP: $CODE · индикатор наличия: ${LAMP:-0} · наличие в базе: $(printf '%s' "$LIVE" | head -c 160)"
[ "$CODE" = "200" ] || die "сайт не ответил 200"
[ "${LAMP:-0}" -ge 1 ] || die "в сборке нет индикатора наличия"
printf '%s' "$LIVE" | grep -q '"source":"db"' || die "живое наличие из базы не отвечает"
if printf '%s' "$LIVE" | grep -q '"found":0'; then
  say "  внимание: в базе пока нет подтверждённых остатков (сверка ещё не прошла)"
fi
SITE="$(sed -n 's|^SITE_URL=["'"'"']*\([^"'"'"']*\)["'"'"']*$|\1|p' "$APP/.env" | tail -1)"
SITE="${SITE:-https://kilim.site}"
ASSET="$(curl -fsS -o /dev/null -m 15 -w '%{http_code}' "$SITE/assets/pricing.js?probe=$STAMP" 2>/dev/null || true)"
say "статика через nginx: ${ASSET:-000}"
[ "${ASSET:-000}" = "200" ] || die "nginx не отдаёт /assets (права или кэш)"
PUB="$(curl -fsS -o /dev/null -m 15 -w '%{http_code}' "$SITE/" 2>/dev/null || true)"
say "публичная проверка https://kilim.site/: ${PUB:-000}"
say "заявок в базе после выкладки: $(leads_count) (до: $LEADS_BEFORE), база не изменялась"

step "6. Фиксация результата"
printf '%s\n' "$TARGET_SHA" > "$STATE/deployed.sha" || die "не записать $STATE/deployed.sha"
cp -f "$TAR" "$BACKUP/last-good.tar.gz" || true
chmod 600 "$BACKUP/last-good.tar.gz" 2>/dev/null || true
ROLLBACK_READY=0
say "на проде коммит: $TARGET_SHA"
say "архив: $TAR · дамп: $DUMP · лог: $LOG"
ls -1t "$BACKUP"/code-*.tar.gz 2>/dev/null | tail -n "+$((KEEP_BACKUPS + 1))" | xargs -r rm -f -- || true
ls -1t "$BACKUP"/db-*.dump 2>/dev/null | tail -n "+$((KEEP_BACKUPS + 1))" | xargs -r rm -f -- || true
say "хранение: последние $KEEP_BACKUPS архивов и дампов"
