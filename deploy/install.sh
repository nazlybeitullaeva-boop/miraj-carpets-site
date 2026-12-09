#!/usr/bin/env bash
# ============================================================================
#  KILIM · однократная настройка CI/CD на VPS (запускается от root один раз).
#
#  Что делает:
#   1. ставит 4 root-скрипта строго из закреплённого коммита и сверяет sha256;
#   2. создаёт каталоги состояния и бэкапов (root 700) и рабочую копию сборки (kilim);
#   3. добавляет deploy узкий sudoers (только kilim-deploy, без аргументов) и чтение журнала;
#   4. включает три таймера: авто-деплой из ветки release (5 мин), сторож (2 мин), бэкап БД (03:30);
#   5. делает первую выкладку и, если есть доступы поставщиков, сверку остатков.
#
#  Дальше участие владельца не требуется: обновление = merge в ветку release на GitHub.
#  Идемпотентно: повторный запуск ничего не ломает и не дублирует.
# ============================================================================
set -Eeuo pipefail

readonly PIN="caf7d4d930568a74053e3fbf765f998c91855f70"
readonly RAW="https://raw.githubusercontent.com/nazlybeitullaeva-boop/miraj-carpets-site/$PIN/deploy"
readonly H_DEPLOY="ce94b570f8afc2c5be654857917a901a4d8b0154e2906aea8a92a1b9b54ffa3e"
readonly H_WATCHDOG="fd7dc80c5dc330a638cda90c0d81414c306ac58e0aadd9a33f2398aabcc37fa3"
readonly H_BACKUP="e5bef091996f8a03a3e028d65ea18231a5f62733a742abc6a4f5809d2662acac"
readonly H_STOCK="1e7d2541e2474b744fd1e242349446716d4ec4edfe04235072d5cb3d476d9ae0"

[ "$(id -u)" = 0 ] || { echo "запускать от root" >&2; exit 1; }
step() { printf '\n== %s ==\n' "$*"; }
die()  { printf '\nОСТАНОВКА: %s\n' "$*" >&2; exit 1; }

step "1. Скрипты из коммита $PIN (с проверкой sha256)"
fetch() { # $1=имя файла в deploy/, $2=/usr/local/sbin/..., $3=sha256
  curl -fsSL "$RAW/$1" -o "$2.tmp" || die "не скачать $1"
  echo "$3  $2.tmp" | sha256sum -c - >/dev/null || { rm -f "$2.tmp"; die "sha256 не совпал: $1"; }
  install -m 750 -o root -g root "$2.tmp" "$2" || die "не установить $2"
  rm -f "$2.tmp"
  echo "  $2 — ok"
}
fetch kilim-deploy.sh      /usr/local/sbin/kilim-deploy      "$H_DEPLOY"
fetch kilim-watchdog.sh    /usr/local/sbin/kilim-watchdog    "$H_WATCHDOG"
fetch kilim-backup.sh      /usr/local/sbin/kilim-backup      "$H_BACKUP"
fetch kilim-stock-check.sh /usr/local/sbin/kilim-stock-check "$H_STOCK"

step "2. Каталоги состояния"
install -d -m 700 -o root -g root /var/backups/kilim /var/lib/kilim /etc/kilim || die "каталоги"
id kilim >/dev/null 2>&1 || { useradd --system --create-home --home-dir /home/kilim --shell /usr/sbin/nologin kilim || die "нет пользователя kilim"; }
install -d -m 750 -o kilim -g kilim /srv/kilim-build || die "каталог сборки"
id deploy >/dev/null 2>&1 || { useradd --create-home --shell /bin/bash --comment kilim-deploy deploy || die "нет пользователя deploy"; }
echo "  /var/backups/kilim, /var/lib/kilim, /etc/kilim (700 root), /srv/kilim-build (kilim)"

step "3. Права deploy (без root-шелла)"
echo 'deploy ALL=(root) NOPASSWD: /usr/local/sbin/kilim-deploy ""' > /etc/sudoers.d/kilim-deploy || die "sudoers"
chmod 440 /etc/sudoers.d/kilim-deploy
/usr/sbin/visudo -cf /etc/sudoers.d/kilim-deploy >/dev/null || { rm -f /etc/sudoers.d/kilim-deploy; die "sudoers не прошёл проверку"; }
usermod -aG systemd-journal deploy 2>/dev/null || true
echo "  deploy: только kilim-deploy без аргументов + чтение журнала"

step "4. Зависимости (rsync, python для сверки остатков)"
export DEBIAN_FRONTEND=noninteractive
command -v rsync >/dev/null || apt-get install -y -qq rsync >/dev/null 2>&1 || true
apt-get install -y -qq python3-requests python3-bs4 python3-pip >/dev/null 2>&1 || true
runuser -u kilim -- python3 -c 'import json5' 2>/dev/null \
  || runuser -u kilim -- pip3 install -q --user --break-system-packages json5 2>/dev/null \
  || echo "  ! json5 не установился — сверка остатков не запустится, деплой это не затрагивает"
echo "  готово"

step "5. Таймеры systemd (авто-деплой, сторож, бэкап)"
write_unit() { printf '%s\n' "$2" > "/etc/systemd/system/$1" || die "не записать $1"; }

write_unit kilim-autodeploy.service '[Unit]
Description=KILIM: автоматическая выкладка ветки release
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/kilim-deploy --if-changed
Nice=10'
write_unit kilim-autodeploy.timer '[Unit]
Description=KILIM: проверка обновлений релиза каждые 5 минут
[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
AccuracySec=30s
Persistent=true
[Install]
WantedBy=timers.target'

write_unit kilim-watchdog.service '[Unit]
Description=KILIM: сторож доступности сайта
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/kilim-watchdog'
write_unit kilim-watchdog.timer '[Unit]
Description=KILIM: проверка сайта каждые 2 минуты
[Timer]
OnBootSec=3min
OnUnitActiveSec=2min
AccuracySec=20s
[Install]
WantedBy=timers.target'

write_unit kilim-backup.service '[Unit]
Description=KILIM: ежедневный бэкап базы
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/kilim-backup
Nice=10'
write_unit kilim-backup.timer '[Unit]
Description=KILIM: бэкап базы ежедневно в 03:30
[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true
RandomizedDelaySec=5m
[Install]
WantedBy=timers.target'

write_unit kilim-stock.service '[Unit]
Description=KILIM: сверка остатков с поставщиками
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/kilim-stock-check
Nice=15'
write_unit kilim-stock.timer '[Unit]
Description=KILIM: сверка остатков каждые 6 часов
[Timer]
OnBootSec=10min
OnUnitActiveSec=6h
AccuracySec=5min
Persistent=true
[Install]
WantedBy=timers.target'

systemctl daemon-reload || die "daemon-reload"
systemctl enable --now kilim-autodeploy.timer kilim-watchdog.timer kilim-backup.timer kilim-stock.timer >/dev/null 2>&1 || die "не включить таймеры"
echo "  включены: kilim-autodeploy.timer (5 мин), kilim-watchdog.timer (2 мин), kilim-backup.timer (03:30), kilim-stock.timer (6 ч)"

step "6. Первая выкладка ветки release"
if /usr/local/sbin/kilim-deploy; then
  echo "  выкладка выполнена"
else
  echo "  ! выкладка не удалась — смотрите /var/log/kilim-deploy.log (прод не тронут или откачен)"
fi

step "7. Сверка остатков (если есть доступы поставщиков)"
/usr/local/sbin/kilim-stock-check || echo "  сверка не выполнена — причина выше (нужны SUPPLIER_LOGIN/SUPPLIER_PASSWORD в /opt/kilim/.env)"

step "8. Состояние"
systemctl is-active kilim.service || true
systemctl list-timers --all --no-pager 2>/dev/null | grep -E 'kilim|NEXT' || true
curl -s -o /dev/null -w "  локально HTTP: %{http_code}\n" http://127.0.0.1:3000/ || true
curl -s -o /dev/null -w "  публично HTTP: %{http_code}\n" https://kilim.site/ || true
echo
echo "Готово. Дальше: обновление кода = merge в ветку release на GitHub."
echo "Сервер сам проверит обновление в течение 5 минут: тесты → бэкап → выкладка → проверка → откат при сбое."
echo "Сторож проверяет сайт каждые 2 минуты, бэкап базы — ежедневно 03:30, логи: /var/log/kilim-*.log"
