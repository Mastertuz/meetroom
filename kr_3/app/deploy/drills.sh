#!/usr/bin/env bash
# Учения по отказоустойчивости: преднамеренно ломаем стенд и измеряем простой и потерю данных.
#   HTTP_PORT=8080 HTTPS_PORT=8443 deploy/drills.sh
# Сценарии: D1 — убийство процесса; D2 — остановка приложения и срабатывание алерта; D3 — неудачный релиз и автооткат;
#           D4 — потеря БД и восстановление из копии; D5 — плановое обновление (простой при выкладке).
# Предполагается, что стенд уже развёрнут (deploy/deploy.sh <тег>), Prometheus запущен (--profile monitoring).
SEL=("$@")   # какие сценарии запускать, например: deploy/drills.sh D1 D5 (по умолчанию все)
sel() { [[ ${#SEL[@]} -eq 0 || " ${SEL[*]} " == *" $1 "* ]]; }
set -uo pipefail
cd "$(dirname "$0")/.."
export HTTP_PORT="${HTTP_PORT:-80}" HTTPS_PORT="${HTTPS_PORT:-443}" CURL_OPTS="${CURL_OPTS:--k}"
export NODE_TLS_REJECT_UNAUTHORIZED=0
BASE="https://localhost:${HTTPS_PORT}"; [[ "$HTTPS_PORT" == 443 ]] && BASE="https://localhost"
CURRENT="$(sed -n 's/^current=//p' .deploy-state)"
export MEETROOM_TAG="$CURRENT"
ADMIN_EMAIL="$(sed -n 's/^ADMIN_EMAIL=//p' .env)"; ADMIN_PASSWORD="$(sed -n 's/^ADMIN_PASSWORD=//p' .env)"
now() { python3 -c 'import time; print(time.time())'; }
elapsed() { python3 -c "print(round($(now) - $1, 1))"; }
hr() { printf '\n==== %s ====\n' "$*"; }
ready() { [[ "$(curl -sk -o /dev/null -m 2 -w '%{http_code}' "$BASE/api/ready")" == 200 ]]; }
wait_ready() { local t0; t0="$(now)"; until ready; do sleep 0.2; [[ "$(python3 -c "print($(now) - $t0 > 120)")" == True ]] && return 1; done; }
token() { curl -sk -X POST -H 'Content-Type: application/json' -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" "$BASE/api/v1/auth/login" | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])'; }

# Запускает опрос в фоне, выполняет команды из аргумента (eval), даёт 3 с на стабилизацию и печатает итог опроса.
with_poll() {
  local label="$1"; shift
  node deploy/test/poll.js "$BASE/api/ready" > /tmp/poll.out & local pid=$!
  sleep 1
  eval "$@"
  sleep 3
  kill -INT "$pid"; wait "$pid" 2>/dev/null
  echo "[$label] итог опроса /api/ready: $(cat /tmp/poll.out)"
}

[[ -n "$CURRENT" ]] || { echo "Нет .deploy-state — сначала разверните стенд"; exit 1; }
echo "Стенд: $BASE, релиз $CURRENT"; ready || { echo "Стенд не отвечает"; exit 1; }

if sel D1; then
hr "D1. Аварийное завершение процесса приложения (kill -9 внутри контейнера, политика restart: unless-stopped)"
# Важно: «docker kill» Docker считает ручной остановкой и НЕ перезапускает контейнер — поэтому убиваем процесс изнутри.
with_poll D1 'docker compose exec -T app sh -c "kill -9 \$(pidof node)" ; sleep 0.5; wait_ready; echo "    приложение снова готово"'
docker inspect meetroom-app-1 --format '    RestartCount={{.RestartCount}} Status={{.State.Status}} Health={{.State.Health.Status}}'
fi

if sel D2; then
hr "D2. Остановка приложения на 95 с (проверка оповещения MeetRoomDown в Prometheus)"
d2() {
  docker compose stop -t 5 app >/dev/null
  echo "    приложение остановлено, nginx отвечает: $(curl -sk -o /dev/null -w '%{http_code}' "$BASE/api/health") (502/504: апстрим недоступен)"
  sleep 95
  if curl -s localhost:9090/-/ready >/dev/null 2>&1; then
    echo "    Prometheus, активные оповещения: $(curl -s localhost:9090/api/v1/alerts | python3 -c 'import sys,json; print([(a["labels"]["alertname"], a["state"]) for a in json.load(sys.stdin)["data"]["alerts"]])')"
  else echo "    Prometheus не запущен — проверка оповещения пропущена"; fi
  docker compose start app >/dev/null; wait_ready; echo "    приложение снова готово"
}
with_poll D2 d2
fi

if sel D3; then
hr "D3. Неудачный релиз 2.0.1-bad: ожидается автоматический откат на $CURRENT"
docker build -q -f deploy/test/Dockerfile.bad -t meetroom:2.0.1-bad deploy/test >/dev/null
t0="$(now)"
WAIT=30 deploy/deploy.sh 2.0.1-bad --no-build 2>&1 | grep -vE '^ (Container|Volume|Network)' | sed 's/^/    /'
echo "[D3] длительность попытки деплоя и отката: $(elapsed "$t0") с; после этого работает: $(sed -n 's/^current=//p' .deploy-state)"
export MEETROOM_TAG="$CURRENT"
fi

if sel D4; then
hr "D4. Потеря БД и восстановление из копии"
TOKEN="$(token)"
DAY="$(python3 - <<'PY'
import datetime
d = datetime.date.today() + datetime.timedelta(days=1)
while d.weekday() >= 5: d += datetime.timedelta(days=1)
print(d.isoformat())
PY
)"
code=$(curl -sk -o /tmp/booking.json -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"roomId\":2,\"title\":\"Важная встреча (учения D4)\",\"start\":\"${DAY}T12:00\",\"end\":\"${DAY}T13:00\"}" "$BASE/api/v1/bookings")
echo "    бронь создана: HTTP $code"
out="$(docker compose run --rm --no-deps -T backup node scripts/backup.js /backups --keep=28)"; echo "    копия: $out"
BACKUP_FILE="$(grep -o '"backup":"[^"]*"' <<<"$out" | tail -1 | cut -d'"' -f4)"
t_disaster="$(now)"
docker compose stop -t 5 nginx backup app >/dev/null
docker compose run --rm --no-deps -T --entrypoint sh app -c 'rm -f /data/meetroom.db /data/meetroom.db-wal /data/meetroom.db-shm && ls -la /data'
docker compose up -d --wait app nginx backup >/dev/null 2>&1
echo "    после «аварии» приложение подняло пустую БД; броней у администратора: $(curl -sk -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/bookings/my" | python3 -c 'import sys,json; print(json.load(sys.stdin)["page"]["total"])')"
docker compose stop -t 5 nginx backup app >/dev/null
docker compose run --rm --no-deps -T --entrypoint node app scripts/restore.js "$BACKUP_FILE" | sed 's/^/    /'
docker compose up -d --wait app nginx backup >/dev/null 2>&1
echo "    после восстановления броней у администратора: $(curl -sk -H "Authorization: Bearer $TOKEN" "$BASE/api/v1/bookings/my" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d["page"]["total"], [b["title"] for b in d["bookings"]])')"
echo "[D4] время восстановления (RTO, от остановки до работающего сервиса с данными): $(elapsed "$t_disaster") с"
fi

if sel D5; then
NEXT="2.0.$(( ${CURRENT##*.} + 1 ))"
hr "D5. Плановое обновление до $NEXT (тот же код, новый тег): простой при выкладке"
d5() { deploy/deploy.sh "$NEXT" 2>&1 | grep -E 'Деплой релиза|Релиз .* развёрнут|OK |FAIL|ОТКАТ' | sed 's/^/    /'; }
with_poll D5 d5
fi

echo
echo "Итоговый релиз: $(sed -n 's/^current=//p' .deploy-state)"
