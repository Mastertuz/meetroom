#!/usr/bin/env bash
# Локальный прогон тех же шагов, что в .github/workflows/ci.yml (без публикации образа и выкладки).
#   app/scripts/ci-local.sh
set -euo pipefail
cd "$(dirname "$0")/.."
step() { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }

step "1/7 Тесты и покрытие";             npm run coverage 2>&1 | grep -E "^ℹ (tests|pass|fail)|all files"
step "2/7 OpenAPI и контраст";           npm run -s lint:openapi && npm run -s check:contrast | tail -1
step "3/7 Аудит зависимостей";           npm audit --omit=dev --audit-level=high
step "4/7 Синтаксис shell-скриптов";     for f in deploy/*.sh scripts/*.sh; do bash -n "$f" && echo "  OK $f"; done
step "5/7 Правила оповещений (promtool)"; docker run --rm --entrypoint promtool -v "$PWD/deploy/prometheus:/etc/prometheus:ro" prom/prometheus:v2.55.1 test rules /etc/prometheus/alerts.test.yml
step "6/7 Сборка образа и сканирование"
VERSION="ci-$(date +%Y%m%d%H%M%S)"
docker build -q --build-arg APP_VERSION="$VERSION" -t "meetroom:$VERSION" .
if [[ "${SKIP_TRIVY:-0}" == 1 ]]; then echo "  сканирование пропущено (SKIP_TRIVY=1)"; else
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:0.58.1 image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 --quiet "meetroom:$VERSION"
fi
step "7/7 Деплой во временный стенд и смоук-тест"
export HTTP_PORT="${HTTP_PORT:-18080}" HTTPS_PORT="${HTTPS_PORT:-18443}"
STACK="meetroom-ci"
./deploy/gen-selfsigned.sh localhost >/dev/null
CI_ENV="$(mktemp -d)"; trap 'MEETROOM_TAG=$VERSION docker compose -p $STACK down -v >/dev/null 2>&1; rm -rf "$CI_ENV"' EXIT
[[ -f .env ]] || ./deploy/init-env.sh >/dev/null
MEETROOM_TAG="$VERSION" docker compose -p "$STACK" up -d --wait --wait-timeout 90 app nginx backup
ADMIN_PASSWORD="$(sed -n 's/^ADMIN_PASSWORD=//p' .env)" CURL_OPTS=-k ./deploy/smoke.sh "https://localhost:$HTTPS_PORT" "http://localhost:$HTTP_PORT"
echo; echo "CI-прогон пройден: образ meetroom:$VERSION"
