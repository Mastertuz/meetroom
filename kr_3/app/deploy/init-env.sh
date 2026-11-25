#!/usr/bin/env bash
# Создаёт .env со случайными секретами и файл токена метрик. Секреты в репозиторий не попадают (.gitignore).
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -f .env ]]; then echo ".env уже существует — не перезаписываю"; exit 0; fi
rand() { openssl rand -hex "$1"; }
METRICS_TOKEN="$(rand 24)"
cat > .env <<ENV
NODE_ENV=production
JWT_SECRET=$(rand 32)
JWT_TTL_SECONDS=900
ADMIN_EMAIL=${ADMIN_EMAIL:-admin@meetroom.local}
ADMIN_PASSWORD=$(rand 12)
METRICS_TOKEN=${METRICS_TOKEN}
CACHE_TTL_MS=30000
LOGIN_MAX_ATTEMPTS=10
API_RATE_LIMIT=300
LOG_REQUESTS=1
AUDIT_RETENTION_DAYS=180
NOTIFICATION_RETENTION_DAYS=30
ACTIVITY_RETENTION_DAYS=90
GRAFANA_PASSWORD=$(rand 12)
ENV
chmod 600 .env
mkdir -p deploy/secrets
printf '%s' "${METRICS_TOKEN}" > deploy/secrets/metrics_token
chmod 644 deploy/secrets/metrics_token
echo "Создан .env (права 600) и deploy/secrets/metrics_token. Пароль администратора: grep ADMIN_PASSWORD .env"
