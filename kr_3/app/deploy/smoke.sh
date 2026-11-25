#!/usr/bin/env bash
# Дымовая проверка развёрнутого стенда: вызывается после деплоя и в CI.
# Использование: deploy/smoke.sh https://localhost:8443 [http://localhost:8080]
# Переменные: ADMIN_EMAIL, ADMIN_PASSWORD (для проверки входа), CURL_OPTS (например -k для самоподписанного сертификата).
set -uo pipefail
BASE="${1:?укажите базовый URL, например https://localhost:8443}"
HTTP_BASE="${2:-}"
CURL=(curl -sS --max-time 10 ${CURL_OPTS:-})
fail=0
check() { # check "описание" команда...
  local name="$1"; shift
  if out="$("$@" 2>&1)"; then printf '  OK    %s\n' "$name"; else printf '  FAIL  %s\n        %s\n' "$name" "${out:0:300}"; fail=1; fi
}
has() { grep -qiE "$1"; }

echo "Смоук-тест: $BASE"
check "GET /api/health = ok" bash -c "${CURL[*]} '$BASE/api/health' | grep -q '\"status\":\"ok\"'"
[[ -z "${EXPECT_VERSION:-}" ]] || check "работает именно версия ${EXPECT_VERSION}" bash -c "${CURL[*]} '$BASE/api/health' | grep -q '\"version\":\"${EXPECT_VERSION}\"'"
check "GET /api/ready = ready, схема применена" bash -c "${CURL[*]} '$BASE/api/ready' | grep -Eq '\"schemaVersion\":[1-9]'"
check "GET /api/v1/rooms отдаёт список комнат" bash -c "${CURL[*]} '$BASE/api/v1/rooms' | grep -q '\"rooms\"'"
check "заголовок HSTS присутствует (только для https)" bash -c "[[ '$BASE' != https://* ]] || ${CURL[*]} -D- -o /dev/null '$BASE/api/health' | grep -qi '^strict-transport-security'"
check "заголовок CSP от приложения проходит через nginx" bash -c "${CURL[*]} -D- -o /dev/null '$BASE/' | grep -qi '^content-security-policy'"
check "версия nginx не раскрывается" bash -c "! ${CURL[*]} -D- -o /dev/null '$BASE/' | grep -qiE '^server: nginx/[0-9]'"
check "/metrics снаружи закрыт (404)" bash -c "[[ \"\$(${CURL[*]} -o /dev/null -w '%{http_code}' '$BASE/metrics')\" == 404 ]]"
check "X-Request-Id возвращается клиенту" bash -c "${CURL[*]} -D- -o /dev/null '$BASE/api/health' | grep -qi '^x-request-id'"
check "документация API открывается" bash -c "${CURL[*]} '$BASE/docs/' | grep -q 'Документация API'"
ASSET="$("${CURL[@]}" "$BASE/" | grep -oE '/js/app\.js\?v=[0-9a-f]+' | head -1)"
check "файлы с отпечатком кэшируются навсегда и отдаются из кэша nginx" bash -c "${CURL[*]} -o /dev/null '$BASE$ASSET'; ${CURL[*]} -D- -o /dev/null '$BASE$ASSET' | tr -d '\r' > /tmp/smoke.h; grep -qi 'immutable' /tmp/smoke.h && grep -qi '^x-cache: HIT' /tmp/smoke.h"
check "без входа доступ к броням закрыт (401)" bash -c "[[ \"\$(${CURL[*]} -o /dev/null -w '%{http_code}' '$BASE/api/v1/bookings/my')\" == 401 ]]"
if [[ -n "$HTTP_BASE" ]]; then
  check "HTTP перенаправляет на HTTPS (301)" bash -c "[[ \"\$(${CURL[*]} -o /dev/null -w '%{http_code}' '$HTTP_BASE/')\" == 301 ]]"
fi
if [[ -n "${ADMIN_PASSWORD:-}" ]]; then
  check "вход администратора выдаёт токен" bash -c "${CURL[*]} -X POST -H 'Content-Type: application/json' -d '{\"email\":\"${ADMIN_EMAIL:-admin@meetroom.local}\",\"password\":\"$ADMIN_PASSWORD\"}' '$BASE/api/v1/auth/login' -D /tmp/smoke.l | grep -q '\"token\"'"
  check "cookie сессии: HttpOnly, Secure, SameSite=Strict" bash -c "grep -i '^set-cookie' /tmp/smoke.l | grep -i HttpOnly | grep -i Secure | grep -qi 'SameSite=Strict'"
fi
[[ $fail -eq 0 ]] && echo "Все проверки пройдены" || echo "ЕСТЬ ОШИБКИ"
exit $fail
