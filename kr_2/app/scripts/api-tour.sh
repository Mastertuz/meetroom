#!/usr/bin/env bash
# Экскурсия по API v1 в виде curl-запросов с реальными ответами (для отчёта ПР11–12 и ручной проверки).
#   BASE=http://localhost:3100 EMAIL=anna@corp.ru PASSWORD=Demo12345 ADMIN_EMAIL=admin@meetroom.local ADMIN_PASSWORD=... scripts/api-tour.sh
set -uo pipefail
BASE="${BASE:-http://localhost:3000}"; V1="$BASE/api/v1"
EMAIL="${EMAIL:?EMAIL}"; PASSWORD="${PASSWORD:?PASSWORD}"
pp() { python3 -c 'import sys,json
raw=sys.stdin.read()
try: print(json.dumps(json.loads(raw),ensure_ascii=False,indent=2)[:1400])
except Exception: print(raw[:400])'; }
step() { printf '\n\n### %s\n' "$*"; }
show() { # show <метод> <путь> [curl-параметры...] — печатает запрос, статус, ключевые заголовки и тело
  local m="$1" path="$2"; shift 2
  printf '$ curl -X %s %s\n' "$m" "$path"
  : > /tmp/h.txt; : > /tmp/b.txt
  local out; out="$(curl -s -X "$m" -D /tmp/h.txt -o /tmp/b.txt "$@" "$BASE$path")"
  head -1 /tmp/h.txt | tr -d '\r'
  grep -iE '^(etag|location|link|x-total-count|deprecation|idempotent-replay|x-request-id|retry-after|ratelimit-remaining|content-type):' /tmp/h.txt | tr -d '\r' | sed 's/^/  /'
  [[ -s /tmp/b.txt ]] && pp < /tmp/b.txt
}
DAY="$(python3 -c 'import datetime
d=datetime.date.today()+datetime.timedelta(days=2)
while d.weekday()>=5: d+=datetime.timedelta(days=1)
print(d.isoformat())')"
J=(-H 'Content-Type: application/json')

step "1. Вход"; TOKEN="$(curl -s "${J[@]}" -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" "$V1/auth/login" | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')"; echo "токен получен (${#TOKEN} символов)"
A=(-H "Authorization: Bearer $TOKEN")

step "2. Каталог комнат: фильтр по оборудованию, сортировка, пагинация"
show GET "/api/v1/rooms?equipment=projector,vc&sort=-capacity&limit=1"
step "3. Условный GET: ETag и 304"
ET="$(curl -sI "$V1/rooms/2" | tr -d '\r' | awk -F': ' 'tolower($1)=="etag"{print $2}')"; echo "ETag = $ET"
show GET "/api/v1/rooms/2" -H "If-None-Match: $ET"
step "4. Валидация: сортировка вне белого списка"
show GET "/api/v1/rooms?sort=password"
step "5. Создание брони с Idempotency-Key"
BODY="{\"roomId\":3,\"title\":\"Демо API\",\"start\":\"${DAY}T16:00\",\"end\":\"${DAY}T17:00\"}"
show POST "/api/v1/bookings" "${A[@]}" "${J[@]}" -H "Idempotency-Key: tour-$(date +%s)-key" -d "$BODY" 
KEY="tour-fixed-$(date +%s)"
step "6. Повтор запроса с тем же ключом (имитация обрыва сети): тот же ответ, второй брони нет"
DAY2="$(python3 -c "import datetime;print((datetime.date.fromisoformat('$DAY')+datetime.timedelta(days=1)).isoformat())")"
BODY2="{\"roomId\":3,\"title\":\"Демо повтор\",\"start\":\"${DAY2}T09:00\",\"end\":\"${DAY2}T10:00\"}"
show POST "/api/v1/bookings" "${A[@]}" "${J[@]}" -H "Idempotency-Key: $KEY" -d "$BODY2"
show POST "/api/v1/bookings" "${A[@]}" "${J[@]}" -H "Idempotency-Key: $KEY" -d "$BODY2"
step "7. Тот же ключ, другое тело — 422"
show POST "/api/v1/bookings" "${A[@]}" "${J[@]}" -H "Idempotency-Key: $KEY" -d "$BODY"
step "8. Конфликт по времени — 409"
show POST "/api/v1/bookings" "${A[@]}" "${J[@]}" -d "$BODY"
step "9. Не-JSON тело — 415, неприемлемый Accept — 406"
show POST "/api/v1/auth/login" -H 'Content-Type: text/plain' -d 'email=a'
show GET "/api/v1/rooms" -H 'Accept: text/html'
step "10. Без токена — 401, с токеном обычного пользователя на админский метод — 403"
show GET "/api/v1/notifications"
show GET "/api/v1/admin/stats" "${A[@]}"
step "11. Старый адрес без версии помечен как устаревший"
show GET "/api/rooms?limit=1"
step "12. Служебные эндпоинты"
show GET "/api/ready"
