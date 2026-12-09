#!/usr/bin/env bash
# ============================================================================
#  KILIM · сторож: проверяет сайт каждые 2 минуты и при трёх подряд сбоях
#  перезапускает сервис, а если не помогло — откатывает последний хороший архив.
#  Устанавливается в /usr/local/sbin/kilim-watchdog, запускается таймером от root.
# ============================================================================
set -Eeuo pipefail
readonly APP="/opt/kilim"
readonly BACKUP="/var/backups/kilim"
readonly STATE="/var/lib/kilim"
readonly SERVICE="kilim.service"
readonly RUN_USER="kilim"
readonly PORT="3000"
readonly LOG="/var/log/kilim-watchdog.log"
readonly LIMIT=3

[ "$(id -u)" = 0 ] || { echo "root only" >&2; exit 1; }
install -d -m 700 -o root -g root "$STATE" "$BACKUP" 2>/dev/null || true
touch "$LOG" 2>/dev/null || true
chmod 600 "$LOG" 2>/dev/null || true
exec >> "$LOG" 2>&1

ts() { date -u '+%Y-%m-%d %H:%M:%SZ'; }
code() { curl -fsS -o /dev/null -m 8 -w '%{http_code}' "http://127.0.0.1:$PORT/" 2>/dev/null || true; }
FAILFILE="$STATE/watchdog.failures"
ALERT="$STATE/watchdog.alert"

C="$(code)"; C="${C:-000}"
if [ "$C" = "200" ]; then
  [ -f "$FAILFILE" ] && rm -f "$FAILFILE"
  [ -f "$ALERT" ] && rm -f "$ALERT"
  exit 0
fi

N=$(( $(cat "$FAILFILE" 2>/dev/null || echo 0) + 1 ))
printf '%s\n' "$N" > "$FAILFILE"
echo "[$(ts)] сбой #$N: HTTP ${C}"

if [ "$N" -lt "$LIMIT" ]; then exit 0; fi

echo "[$(ts)] перезапуск $SERVICE после $N сбоев"
systemctl restart "$SERVICE" || echo "[$(ts)] рестарт не удался"
sleep 6
C2="$(code)"; C2="${C2:-000}"
echo "[$(ts)] после рестарта HTTP ${C2}"
[ "$C2" = "200" ] && { rm -f "$FAILFILE"; exit 0; }

if [ -s "$BACKUP/last-good.tar.gz" ]; then
  echo "[$(ts)] АВАРИЙНЫЙ ОТКАТ из $BACKUP/last-good.tar.gz"
  tar xzf "$BACKUP/last-good.tar.gz" -C "$APP" || echo "[$(ts)] распаковка не удалась"
  chown -R "$RUN_USER:$RUN_USER" "$APP" 2>/dev/null || true
  [ -f "$APP/.env" ] && chmod 600 "$APP/.env" || true
  systemctl restart "$SERVICE" || true
  sleep 6
  C3="$(code)"; C3="${C3:-000}"
  echo "[$(ts)] после отката HTTP ${C3}"
  [ "$C3" = "200" ] && { rm -f "$FAILFILE"; exit 0; }
fi

echo "[$(ts)] сайт недоступен, автоматические меры не помогли — нужно вмешательство владельца" | tee "$ALERT"
exit 1
