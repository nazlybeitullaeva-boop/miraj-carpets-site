#!/usr/bin/env bash
# ============================================================================
#  KILIM · ежедневный бэкап базы (и конфигурации) с проверкой целостности.
#  Устанавливается в /usr/local/sbin/kilim-backup, запускается таймером от root.
# ============================================================================
set -Eeuo pipefail
readonly APP="/opt/kilim"
readonly BACKUP="/var/backups/kilim"
readonly LOG="/var/log/kilim-backup.log"
readonly KEEP="14"

[ "$(id -u)" = 0 ] || { echo "root only" >&2; exit 1; }
install -d -m 700 -o root -g root "$BACKUP" || exit 1
touch "$LOG" 2>/dev/null || true; chmod 600 "$LOG" 2>/dev/null || true
exec >> "$LOG" 2>&1

ts() { date -u '+%Y-%m-%d %H:%M:%SZ'; }
[ -f "$APP/.env" ] || { echo "[$(ts)] нет $APP/.env"; exit 1; }
DBNAME="$(sed -n 's|^DATABASE_URL=.*/\([A-Za-z0-9_]*\)["'"'"']*$|\1|p' "$APP/.env" | tail -1)"
[ -n "$DBNAME" ] || { echo "[$(ts)] не определить имя базы"; exit 1; }

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP="$BACKUP/auto-db-$STAMP.dump"
runuser -u postgres -- pg_dump -Fc -d "$DBNAME" > "$DUMP" || { echo "[$(ts)] pg_dump failed"; rm -f "$DUMP"; exit 1; }
chmod 600 "$DUMP" || true
[ -s "$DUMP" ] || { echo "[$(ts)] пустой дамп"; rm -f "$DUMP"; exit 1; }
runuser -u postgres -- pg_restore -l "$DUMP" >/dev/null 2>&1 || { echo "[$(ts)] дамп не читается"; exit 1; }
echo "[$(ts)] OK: $DUMP ($(du -h "$DUMP" | cut -f1)), заявок: $(runuser -u postgres -- psql -d "$DBNAME" -Atc 'select count(*) from mirazh_leads' 2>/dev/null | tr -d ' \n')"

# конфигурация сервиса (секреты остаются на сервере, файл 600 root)
tar czf "$BACKUP/env-$STAMP.tar.gz" -C "$APP" .env || true
chmod 600 "$BACKUP/env-$STAMP.tar.gz" 2>/dev/null || true

ls -1t "$BACKUP"/auto-db-*.dump 2>/dev/null | tail -n "+$((KEEP + 1))" | xargs -r rm -f -- || true
ls -1t "$BACKUP"/env-*.tar.gz 2>/dev/null | tail -n "+$((KEEP + 1))" | xargs -r rm -f -- || true
exit 0
