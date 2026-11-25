#!/usr/bin/env bash
# Локальный прогон тех же шагов, что в .github/workflows/ci.yml (без публикации образа и выкладки).
#   app/scripts/ci-local.sh
set -euo pipefail
cd "$(dirname "$0")/.."
step() { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }

step "1/10 Стиль и сложность кода (ESLint)"; npm run -s lint && echo "  нарушений нет"
step "2/10 Тесты и пороги покрытия";        npm run coverage 2>&1 | grep -E "^ℹ (tests|pass|fail)|all files"
step "3/10 Документация и контраст";        npm run -s docs:check && npm run -s check:contrast | tail -1
step "4/10 Уязвимости зависимостей";        npm audit --audit-level=high
step "5/10 Конфигурация";                   for f in deploy/*.sh scripts/*.sh; do bash -n "$f"; done && echo "  shell: OK"
docker run --rm -v "$PWD/deploy/alloy:/c:ro" grafana/alloy:v1.5.1 fmt --test /c/config.alloy && echo "  alloy: OK"
python3 -m json.tool deploy/grafana/dashboards/meetroom.json >/dev/null && echo "  dashboard: OK"
step "6/10 Правила оповещений (promtool)";  docker run --rm --entrypoint promtool -v "$PWD/deploy/prometheus:/etc/prometheus:ro" prom/prometheus:v2.55.1 test rules /etc/prometheus/alerts.test.yml
step "7/10 Порог производительности";       npm run -s perf:gate
step "8/10 Сборка образа, уязвимости, состав (SBOM)"
VERSION="ci-$(date +%Y%m%d%H%M%S)"
docker build -q --build-arg APP_VERSION="$VERSION" -t "meetroom:$VERSION" .
if [[ "${SKIP_TRIVY:-0}" == 1 ]]; then echo "  сканирование пропущено (SKIP_TRIVY=1)"; else
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "${TRIVY_CACHE:-trivy-cache}:/root/.cache/trivy" aquasec/trivy:0.58.1 image --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 --quiet "meetroom:$VERSION"
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "${TRIVY_CACHE:-trivy-cache}:/root/.cache/trivy" aquasec/trivy:0.58.1 image --format cyclonedx --quiet "meetroom:$VERSION" > sbom.json
  python3 -c "import json;print('  SBOM: компонентов', len(json.load(open('sbom.json'))['components']))"
fi
step "9/10 Временный стенд и смоук-тест"
export HTTP_PORT="${HTTP_PORT:-18080}" HTTPS_PORT="${HTTPS_PORT:-18443}"
STACK="meetroom-ci"
./deploy/gen-selfsigned.sh localhost >/dev/null
trap 'MEETROOM_TAG=$VERSION docker compose -p $STACK down -v >/dev/null 2>&1' EXIT
[[ -f .env ]] || ./deploy/init-env.sh >/dev/null
MEETROOM_TAG="$VERSION" docker compose -p "$STACK" up -d --wait --wait-timeout 90 app nginx backup
ADMIN_PASSWORD="$(sed -n 's/^ADMIN_PASSWORD=//p' .env)" CURL_OPTS=-k ./deploy/smoke.sh "https://localhost:$HTTPS_PORT" "http://localhost:$HTTP_PORT"
step "10/10 Нагрузочная проверка стенда (k6, smoke)"
docker run --rm -i --network "${STACK}_public" -e BASE=https://nginx:8443 -e PROFILE=smoke -e THINK=0.3 grafana/k6:0.55.0 run --quiet --no-color - < tests/load/k6.js | grep -E "✓|✗" 
echo; echo "CI-прогон пройден: образ meetroom:$VERSION"
