#!/usr/bin/env bash
# Подготовка чистого сервера Ubuntu 24.04 LTS (или Debian 12) для MeetRoom: пользователи, SSH, брандмауэр,
# автообновления, fail2ban, ядро, Docker или systemd-вариант. Запускать от root; скрипт идемпотентен.
#
#   sudo DEPLOY_USER=deploy DEPLOY_SSH_KEY="ssh-ed25519 AAAA… user@host" MODE=docker ./provision-ubuntu.sh
#
# Переменные: MODE=docker|systemd (по умолчанию docker), SSH_PORT (22), ALLOW_PROMETHEUS=0,
#             SKIP_FIREWALL=1 / SKIP_SERVICES=1 / SKIP_PACKAGES=1 — для проверки в контейнере без systemd и ядра.
set -euo pipefail

DEPLOY_USER="${DEPLOY_USER:-deploy}"
MODE="${MODE:-docker}"
SSH_PORT="${SSH_PORT:-22}"
ROOT_PREFIX="${ROOT_PREFIX:-}"          # префикс корня (для тестового прогона в песочнице)
log() { printf '\n== %s\n' "$*"; }
[[ $EUID -eq 0 ]] || { echo "Нужен root"; exit 1; }
[[ -n "${DEPLOY_SSH_KEY:-}" ]] || { echo "Задайте DEPLOY_SSH_KEY — публичный ключ пользователя $DEPLOY_USER (вход по паролю будет отключён!)"; exit 1; }

# ---------- 1. Пакеты ----------
if [[ -z "${SKIP_PACKAGES:-}" ]]; then
  log "Пакеты и автоматические обновления безопасности"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y
  apt-get install -y --no-install-recommends ufw fail2ban unattended-upgrades ca-certificates curl openssl logrotate
  dpkg-reconfigure -f noninteractive unattended-upgrades
fi

# ---------- 2. Пользователь для деплоя ----------
log "Пользователь $DEPLOY_USER (без пароля, вход только по ключу)"
id "$DEPLOY_USER" &>/dev/null || adduser --disabled-password --gecos "" "$DEPLOY_USER"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$ROOT_PREFIX/home/$DEPLOY_USER/.ssh"
AUTH="$ROOT_PREFIX/home/$DEPLOY_USER/.ssh/authorized_keys"
grep -qxF "$DEPLOY_SSH_KEY" "$AUTH" 2>/dev/null || echo "$DEPLOY_SSH_KEY" >> "$AUTH"
chown "$DEPLOY_USER:$DEPLOY_USER" "$AUTH"; chmod 600 "$AUTH"

# ---------- 3. SSH ----------
log "Ужесточение SSH (drop-in: не трогаем основной sshd_config)"
install -d "$ROOT_PREFIX/etc/ssh/sshd_config.d"
cat > "$ROOT_PREFIX/etc/ssh/sshd_config.d/99-meetroom-hardening.conf" <<SSH
Port ${SSH_PORT}
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowUsers ${DEPLOY_USER}
MaxAuthTries 3
LoginGraceTime 20
X11Forwarding no
AllowAgentForwarding no
AllowTcpForwarding local
ClientAliveInterval 300
ClientAliveCountMax 2
SSH
if command -v sshd >/dev/null; then
  mkdir -p /run/sshd
  sshd -t ${ROOT_PREFIX:+-f "$ROOT_PREFIX/etc/ssh/sshd_config.d/99-meetroom-hardening.conf"} && echo "sshd -t: конфигурация корректна"
fi
[[ -z "${SKIP_SERVICES:-}" ]] && systemctl reload ssh 2>/dev/null || true

# ---------- 4. Брандмауэр ----------
if [[ -z "${SKIP_FIREWALL:-}" ]]; then
  log "Брандмауэр ufw: открыты только SSH, 80 и 443"
  ufw default deny incoming
  ufw default allow outgoing
  ufw limit "${SSH_PORT}/tcp" comment 'SSH с ограничением частоты'
  ufw allow 80/tcp comment 'HTTP (редирект и ACME)'
  ufw allow 443/tcp comment 'HTTPS'
  ufw --force enable
  ufw status verbose
fi

# ---------- 5. fail2ban ----------
log "fail2ban: блокировка подбора SSH-паролей"
install -d "$ROOT_PREFIX/etc/fail2ban/jail.d"
cat > "$ROOT_PREFIX/etc/fail2ban/jail.d/meetroom.local" <<F2B
[sshd]
enabled  = true
port     = ${SSH_PORT}
maxretry = 4
findtime = 10m
bantime  = 1h
F2B
[[ -z "${SKIP_SERVICES:-}" ]] && systemctl enable --now fail2ban

# ---------- 6. Параметры ядра ----------
log "sysctl: защита сетевого стека"
cat > "$ROOT_PREFIX/etc/sysctl.d/99-meetroom.conf" <<SYS
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv4.icmp_echo_ignore_broadcasts = 1
kernel.kptr_restrict = 2
kernel.dmesg_restrict = 1
SYS
[[ -z "${SKIP_SERVICES:-}" ]] && sysctl --system >/dev/null

# ---------- 7. Приложение ----------
if [[ "$MODE" == "docker" ]]; then
  log "Docker Engine и compose-плагин"
  if [[ -z "${SKIP_PACKAGES:-}" ]] && ! command -v docker >/dev/null; then
    curl -fsSL https://get.docker.com | sh
  fi
  # Docker-демон по умолчанию обходит ufw через iptables: публикуем наружу только то, что указано в compose,
  # а Prometheus привязан к 127.0.0.1 (см. docker-compose.yml)
  usermod -aG docker "$DEPLOY_USER" 2>/dev/null || true
  install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" -m 750 "$ROOT_PREFIX/opt/meetroom"
else
  log "systemd-вариант: пользователь сервиса и каталоги"
  command -v node >/dev/null || { [[ -z "${SKIP_PACKAGES:-}" ]] && apt-get install -y nodejs npm; }
  id meetroom &>/dev/null || useradd --system --home /opt/meetroom --shell /usr/sbin/nologin meetroom
  install -d -o root -g meetroom -m 750 "$ROOT_PREFIX/etc/meetroom" "$ROOT_PREFIX/opt/meetroom"
  install -d -o meetroom -g meetroom -m 750 "$ROOT_PREFIX/var/backups/meetroom"
  if [[ -d "$(dirname "$0")/systemd" ]]; then
    install -m 644 "$(dirname "$0")"/systemd/*.service "$(dirname "$0")"/systemd/*.timer "$ROOT_PREFIX/etc/systemd/system/" 2>/dev/null || true
  fi
  echo "Положите код в /opt/meetroom/app (npm ci --omit=dev), настройки — в /etc/meetroom/meetroom.env (права 640), затем:"
  echo "  systemctl daemon-reload && systemctl enable --now meetroom meetroom-backup.timer meetroom-maintenance.timer"
fi

# ---------- 8. Ротация логов nginx/приложения (для systemd-варианта журнал ведёт journald) ----------
log "Готово. Проверьте вход по ключу в ДРУГОМ окне, прежде чем закрывать текущую сессию."
