#!/usr/bin/env bash
# Готовит на VPS отдельного пользователя для деплоя с минимальными правами.
# Запускать ОДИН раз от root на сервере (Debian 12/13):
#
#   sudo bash scripts/setup-deploy-user.sh "ssh-ed25519 AAAA... kilim-vps-deploy-20261209"
#
# Что делает (идемпотентно, повторный запуск безопасен):
#   1. создаёт системного пользователя kilim — под ним работает сам сайт (systemd);
#   2. создаёт пользователя deploy без sudo на произвольные команды;
#   3. кладёт публичный ключ в ~deploy/.ssh/authorized_keys (права 700/600, без пароля);
#   4. делает /opt/kilim групповой папкой kilim с setgid — deploy пишет, сервис читает;
#   5. разрешает deploy ТОЛЬКО: systemctl restart/status сайта и timer-список, journalctl по сайту;
#   6. проверяет, что в sshd включён вход по ключу.
#
# Ничего не удаляет и не меняет существующие настройки sshd.
set -euo pipefail

KEY="${1:-}"
APP_DIR="${APP_DIR:-/opt/kilim}"
SERVICE="${SERVICE:-shop}"
RUN_USER="${RUN_USER:-kilim}"
DEPLOY_USER="${DEPLOY_USER:-deploy}"
ROOTFS="${ROOTFS:-}"          # для проверки на тестовой копии: ROOTFS=/tmp/root
DRY=0
[ "${2:-}" = "--dry-run" ] && DRY=1

say() { printf '\n== %s ==\n' "$*"; }
die() { echo "ОШИБКА: $*" >&2; exit 1; }
do_run() { if [ "$DRY" = "1" ]; then echo "  (dry-run) $*"; else "$@"; fi; }

[ "$(id -u)" = "0" ] || [ "$ROOTFS" != "" ] || die "запускать от root (sudo)"
[ -n "$KEY" ] || die "передайте публичный ключ первым аргументом в кавычках"
case "$KEY" in ssh-ed25519\ *|ssh-rsa\ *) ;; *) die "это не публичный SSH-ключ" ;; esac

say "1. Пользователь сервиса: $RUN_USER"
if id "$RUN_USER" >/dev/null 2>&1; then
  echo "  уже есть"
else
  do_run useradd --system --create-home --home-dir "/home/$RUN_USER" --shell /usr/sbin/nologin "$RUN_USER"
fi

say "2. Пользователь деплоя: $DEPLOY_USER"
if id "$DEPLOY_USER" >/dev/null 2>&1; then
  echo "  уже есть"
else
  do_run useradd --create-home --shell /bin/bash "$DEPLOY_USER"
fi
do_run usermod -aG "$RUN_USER" "$DEPLOY_USER"      # общая группа для /opt/kilim
do_run passwd -l "$DEPLOY_USER" >/dev/null 2>&1 || true   # пароль не нужен: вход только по ключу

say "3. Ключ для деплоя"
HOME_DIR="$(getent passwd "$DEPLOY_USER" 2>/dev/null | cut -d: -f6 || true)"
[ -n "$HOME_DIR" ] || HOME_DIR="/home/$DEPLOY_USER"
SSH_DIR="$ROOTFS$HOME_DIR/.ssh"
AUTH="$SSH_DIR/authorized_keys"
do_run install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$SSH_DIR"
do_run touch "$AUTH"
if grep -qF "$KEY" "$AUTH" 2>/dev/null; then
  echo "  ключ уже добавлен"
else
  if [ "$DRY" = "1" ]; then echo "  (dry-run) добавить ключ в $AUTH"; else
    printf '%s\n' "$KEY" >> "$AUTH"
    echo "  ключ добавлен"
  fi
fi
do_run chown "$DEPLOY_USER:$DEPLOY_USER" "$AUTH"
do_run chmod 600 "$AUTH"

say "4. Каталог приложения: $APP_DIR"
do_run install -d -m 2775 -o "$DEPLOY_USER" -g "$RUN_USER" "$APP_DIR"
echo "  владелец $DEPLOY_USER:$RUN_USER, права 2775 (setgid: новые файлы остаются в группе $RUN_USER)"
echo "  если каталог уже существует — проверьте: chown -R $DEPLOY_USER:$RUN_USER $APP_DIR"

say "5. Ограниченный sudo для деплоя"
SUDO_FILE="$ROOTFS/etc/sudoers.d/kilim-deploy"
if [ "$DRY" = "1" ]; then
  echo "  (dry-run) записать $SUDO_FILE"
else
  install -d -m 755 "$(dirname "$SUDO_FILE")"
  cat > "$SUDO_FILE" <<SUDOERS
# Разрешено пользователю $DEPLOY_USER только управление сервисом сайта.
Defaults:$DEPLOY_USER !requiretty
$DEPLOY_USER ALL=(root) NOPASSWD: /usr/bin/systemctl restart $SERVICE, /usr/bin/systemctl status $SERVICE, /usr/bin/systemctl status $SERVICE *, /usr/bin/systemctl list-timers *, /usr/bin/journalctl -u $SERVICE *, /usr/bin/journalctl --no-pager -u $SERVICE *
SUDOERS
  chmod 440 "$SUDO_FILE"
  visudo -cf "$SUDO_FILE" >/dev/null || { rm -f "$SUDO_FILE"; die "sudoers-файл не прошёл проверку — удалён"; }
  echo "  записан и проверен: $SUDO_FILE"
fi

say "6. Проверка sshd"
SSHD_CONF="$ROOTFS/etc/ssh/sshd_config"
if [ -f "$SSHD_CONF" ]; then
  grep -qiE '^\s*PubkeyAuthentication\s+yes' "$SSHD_CONF" || grep -qiE '^\s*#?\s*PubkeyAuthentication' "$SSHD_CONF" \
    && echo "  вход по ключу разрешён (по умолчанию yes)" \
    || echo "  ВНИМАНИЕ: проверьте PubkeyAuthentication в $SSHD_CONF"
else
  echo "  $SSHD_CONF не найден (проверка пропущена)"
fi

say "Готово"
cat <<NEXT
Дальше — на сервере:
  1) первый деплой кода:
       sudo -u $DEPLOY_USER git clone git@github.com:nazlybeitullaeva-boop/miraj-carpets-site.git $APP_DIR
       sudo -u $DEPLOY_USER git -C $APP_DIR checkout audit/2026-12-09-fixes
  2) переменные окружения (владелец root, читает сервис):
       sudo install -m 600 -o root -g root /dev/null /etc/kilim.env   # затем вписать значения
  3) юнит сайта слушает $RUN_USER и файл /etc/kilim.env, затем:
       sudo systemctl enable --now $SERVICE
  4) обычная выкладка новой версии:
       ssh $DEPLOY_USER@<IP> 'cd $APP_DIR && ./scripts/deploy-vps.sh'
NEXT
