#!/usr/bin/env bash
# Самоподписанный сертификат для стенда и локальной проверки TLS.
# На боевом сервере вместо него используется сертификат Let's Encrypt (см. раздел «TLS» отчёта ПР7–8).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p certs
CN="${1:-localhost}"
if [[ -s certs/tls.crt && -s certs/tls.key ]]; then echo "certs/tls.crt уже существует — пропускаю"; exit 0; fi
openssl req -x509 -newkey rsa:2048 -nodes -days 90 -sha256 \
  -keyout certs/tls.key -out certs/tls.crt -subj "/CN=${CN}" \
  -addext "subjectAltName=DNS:${CN},DNS:localhost,IP:127.0.0.1" 2>/dev/null
chmod 644 certs/tls.crt
chmod 644 certs/tls.key   # читается пользователем nginx (uid 101) внутри контейнера; каталог на сервере закрыт правами 750
echo "Создан certs/tls.crt (CN=${CN}, 90 дней)"
