#!/usr/bin/env bash
# ============================================================================
#  KILIM · подготовка отдельного пользователя deploy на VPS (Debian 12/13)
#  Запуск: от root, одной вставкой (см. КОМАНДА-ДОСТУП-VPS.md)
#  Идемпотентно: повторный запуск ничего не ломает и не дублирует.
#
#  Что делает:
#   1. Определяет существующие сервис (/opt/kilim) и пользователя юнита — ничего не создаёт заново.
#   2. Создаёт пользователя deploy (без пароля, вход только по ключу, без полного sudo).
#   3. Добавляет ТОЛЬКО публичный ключ в ~deploy/.ssh/authorized_keys (append, без перезаписи).
#   4. Даёт deploy запись в /opt/kilim через ACL — владельцы и права файлов не меняются.
#   5. Пишет узкий sudoers-файл: рестарт/статус только своего сервиса, таймеры, журнал сервиса.
#   6. НЕ трогает /etc/kilim.env, sshd_config, существующие юниты и их настройки.
# ============================================================================
set -euo pipefail

KEY="${KEY:-ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOWlRn1serdP0/wfptcm7NB1Ql/t5NvNFe1LOSzpbbXj kilim-vps-deploy-20261209}"
APP_DIR="${APP_DIR:-/opt/kilim}"
ENV_FILE="${ENV_FILE:-/etc/kilim.env}"
DEPLOY_USER="${DEPLOY_USER:-deploy}"
SUDO_FILE="${SUDO_FILE:-/etc/sudoers.d/kilim-deploy}"
DRY="${DRY:-0}"
ROOT="${ROOT:-}"            # для проверки на копии ФС: ROOT=/tmp/fakeroot

say() { printf '\n== %s ==\n' "$*"; }
warn() { printf '  ! %s\n' "$*"; }
die() { printf '\nОШИБКА: %s\n' "$*" >&2; exit 1; }
act() { if [ "$DRY" = 1 ]; then printf '  (dry-run) %s\n' "$*"; else "$@"; fi; }

[ "$(id -u)" = 0 ] || [ "$DRY" = 1 ] || die "запускать от root: sudo bash (или префикс DRY=1 для предпросмотра)"
case "$KEY" in ssh-ed25519\ *|ssh-rsa\ *|ecdsa-sha2-*\ *) ;; *) die "KEY не похож на публичный SSH-ключ" ;; esac
[ -d "$APP_DIR" ] || die "нет каталога $APP_DIR — проверьте путь (APP_DIR=...)"

# ---------------------------------------------------------------- 1. сервис
say "1. Определяю существующий сервис и пользователя юнита"
SVC="${SVC:-}"
for u in kilim.service shop.service kilim-site.service; do
  [ -n "$SVC" ] && break
  if [ "$DRY" = 1 ] || systemctl cat "$u" >/dev/null 2>&1; then SVC="$u"; break; fi
done
if [ -z "$SVC" ]; then
  SVC="$(systemctl list-units --type=service --all --no-legend 2>/dev/null | awk '{print $1}' | grep -iE 'kilim|mirazh' | head -1 || true)"
fi
[ -n "$SVC" ] || die "не нашёл сервис сайта (искал kilim.service/shop.service). Укажите: SVC=имя.service"
UNIT_USER="$(systemctl cat "$SVC" 2>/dev/null | sed -n 's/^[[:space:]]*User=//p' | head -1 || true)"
UNIT_USER="${UNIT_USER:-root}"
ENV_IN_UNIT="$(systemctl cat "$SVC" 2>/dev/null | grep -c 'EnvironmentFile' || true)"
echo "  сервис: $SVC"
echo "  под каким пользователем работает: $UNIT_USER"
echo "  EnvironmentFile в юните: $([ "${ENV_IN_UNIT:-0}" -gt 0 ] && echo да || echo НЕТ — проверьте, откуда берутся переменные)"

# юниты синхронизации, если они уже есть (создавать новые нельзя)
SYNC_UNITS="$(systemctl list-unit-files --no-legend 2>/dev/null | awk '{print $1}' | grep -iE '^(kilim|shop|mirazh).*(stock|sync)' | tr '\n' ' ' || true)"
echo "  найденные юниты синхронизации: ${SYNC_UNITS:-нет}"

# ------------------------------------------------------------- 2. пользователь
say "2. Пользователь деплоя: $DEPLOY_USER"
if id "$DEPLOY_USER" >/dev/null 2>&1; then
  echo "  уже существует — настройки не меняю, кроме пароля и ключа"
else
  act useradd --create-home --shell /bin/bash --comment kilim-deploy "$DEPLOY_USER"
fi
act passwd -l "$DEPLOY_USER" >/dev/null 2>&1 || true
# страховка: у пользователя деплоя не должно быть полного sudo
for g in sudo wheel adm; do
  if id -nG "$DEPLOY_USER" 2>/dev/null | tr ' ' '\n' | grep -qx "$g"; then
    warn "пользователь входит в группу $g — уберу из неё (деплою полный sudo не нужен)"
    act gpasswd -d "$DEPLOY_USER" "$g" >/dev/null 2>&1 || true
  fi
done

# -------------------------------------------------------------------- 3. ключ
say "3. Публичный ключ (только добавление, файл не перезаписывается)"
HOME_DIR="$(getent passwd "$DEPLOY_USER" 2>/dev/null | cut -d: -f6 || true)"
HOME_DIR="${HOME_DIR:-/home/$DEPLOY_USER}"
SSH_DIR="$ROOT$HOME_DIR/.ssh"
AUTH="$SSH_DIR/authorized_keys"
act install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$SSH_DIR"
if [ "$DRY" = 1 ]; then echo "  (dry-run) создать $AUTH при отсутствии"; else touch "$AUTH"; fi
if [ -f "$AUTH" ] && grep -qF "$KEY" "$AUTH"; then
  echo "  ключ уже в authorized_keys"
else
  if [ "$DRY" = 1 ]; then echo "  (dry-run) добавить ключ в $AUTH"; else
    printf '%s\n' "$KEY" >> "$AUTH"; echo "  ключ добавлен"
  fi
fi
act chown "$DEPLOY_USER:$DEPLOY_USER" "$AUTH"
act chmod 600 "$AUTH"
echo "  отпечаток: SHA256:MN6S9tFqxSVnXNNwLkut31pfaf/oe84vvDAiY9kl7Vs (приватный ключ не покидает мой рабочий каталог)"

# ------------------------------------------------------- 4. доступ к /opt/kilim
say "4. Доступ к коду $APP_DIR (ACL, владельцы файлов не меняются)"
if command -v setfacl >/dev/null 2>&1; then
  act setfacl -R -m "u:$DEPLOY_USER:rwX" "$APP_DIR"
  act setfacl -R -d -m "u:$DEPLOY_USER:rwX" "$APP_DIR"
  echo "  ACL выдан: чтение/запись для $DEPLOY_USER (в т.ч. на новые файлы)"
else
  warn "нет setfacl (пакет acl). Ставлю: apt-get install -y acl"
  if [ "$DRY" = 1 ]; then echo "  (dry-run) apt-get install -y acl && setfacl ..."; else
    apt-get update -qq && apt-get install -y -qq acl >/dev/null
    setfacl -R -m "u:$DEPLOY_USER:rwX" "$APP_DIR"
    setfacl -R -d -m "u:$DEPLOY_USER:rwX" "$APP_DIR"
  fi
fi
act su -s /bin/bash "$DEPLOY_USER" -c "git config --global --add safe.directory '$APP_DIR'" || true

# --------------------------------------------------------------- 5. sudoers
say "5. Узкий sudoers: только свой сервис, таймеры и журнал"
SC="$(command -v systemctl || echo /usr/bin/systemctl)"
JN="$(command -v journalctl || echo /usr/bin/journalctl)"
{
  echo "# KILIM: права пользователя $DEPLOY_USER — только управление сайтом и чтение его журнала."
  echo "Defaults:$DEPLOY_USER !requiretty"
  printf '%s ALL=(root) NOPASSWD: %s restart %s, %s status %s, %s status %s --no-pager, %s is-active %s, %s list-timers, %s list-timers *, %s --no-pager -u %s *, %s -u %s *\n' \
    "$DEPLOY_USER" "$SC" "$SVC" "$SC" "$SVC" "$SC" "$SVC" "$SC" "$SVC" "$SC" "$SC" "$JN" "$SVC" "$JN" "$SVC"
  for u in $SYNC_UNITS; do
    printf '%s ALL=(root) NOPASSWD: %s start %s, %s stop %s, %s restart %s, %s status %s\n' \
      "$DEPLOY_USER" "$SC" "$u" "$SC" "$u" "$SC" "$u" "$SC" "$u"
  done
} > "${ROOT}/tmp/.kilim-sudoers.$$"
if [ "$DRY" = 1 ]; then
  echo "  (dry-run) будет записан $SUDO_FILE:"; sed 's/^/    /' "${ROOT}/tmp/.kilim-sudoers.$$"
  rm -f "${ROOT}/tmp/.kilim-sudoers.$$"
else
  if command -v visudo >/dev/null 2>&1; then
    visudo -cf "${ROOT}/tmp/.kilim-sudoers.$$" >/dev/null || { rm -f "${ROOT}/tmp/.kilim-sudoers.$$"; die "sudoers не прошёл проверку — ничего не записано"; }
  fi
  install -m 440 -o root -g root "${ROOT}/tmp/.kilim-sudoers.$$" "$SUDO_FILE"
  rm -f "${ROOT}/tmp/.kilim-sudoers.$$"
  echo "  записан и проверен: $SUDO_FILE (440)"
fi

# ------------------------------------------------------- 6. что не трогаю
say "6. Проверки без изменений"
if [ -f "$ENV_FILE" ]; then
  echo "  $ENV_FILE: существует, права $(stat -c '%a %U:%G' "$ENV_FILE") — НЕ изменяю"
else
  warn "$ENV_FILE отсутствует. Не создаю: переменные должны задать вы с секретами (root:root 600)."
fi
echo "  sshd_config не изменялся; вход по ключу работает без перезапуска sshd"
if id "$DEPLOY_USER" >/dev/null 2>&1; then
  echo "  группы $DEPLOY_USER: $(id -nG "$DEPLOY_USER")"
fi
echo "  каталоги /etc/systemd/system не менялись, новые юниты не создавались"

say "Готово. Проверка с вашей машины"
cat <<NEXT
  ssh -i ~/.ssh/kilim_vps $DEPLOY_USER@<IP> 'id; sudo systemctl status $SVC --no-pager | head -5; sudo systemctl list-timers --all | head'
  (ожидаемо: пользователь $DEPLOY_USER без sudo-shell, статус сервиса виден, список таймеров виден)
NEXT
