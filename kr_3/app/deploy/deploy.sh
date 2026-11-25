#!/usr/bin/env bash
# Развёртывание релиза с проверкой и автоматическим откатом.
#
#   deploy/deploy.sh <тег> [--no-build] [--restore-on-fail]
#
# Шаги: проверка окружения → сборка образа → копия БД перед обновлением → запуск с ожиданием healthcheck →
#       смоук-тест (в том числе версия) → наблюдение за ошибками OBSERVE секунд → при любой ошибке откат на предыдущий тег (и, с --restore-on-fail, восстановление БД).
# Переменные: HTTPS_PORT/HTTP_PORT (по умолчанию 443/80), WAIT (секунды ожидания, 90), CURL_OPTS (-k для самоподписанного сертификата).
set -euo pipefail
cd "$(dirname "$0")/.."

TAG="${1:?Укажите тег релиза, например: deploy/deploy.sh 2.0.1}"; shift || true
BUILD=1; RESTORE=0
for a in "$@"; do case "$a" in --no-build) BUILD=0;; --restore-on-fail) RESTORE=1;; *) echo "Неизвестный параметр: $a"; exit 2;; esac; done

STATE=.deploy-state
HTTPS_PORT="${HTTPS_PORT:-443}"; HTTP_PORT="${HTTP_PORT:-80}"; WAIT="${WAIT:-90}"; OBSERVE="${OBSERVE:-20}"; MAX_ERRORS="${MAX_ERRORS:-0}"
export HTTPS_PORT HTTP_PORT
log() { printf '[%s] %s\n' "$(date +%T)" "$*"; }

CURRENT=""; [[ -f $STATE ]] && CURRENT="$(sed -n 's/^current=//p' "$STATE")"
BACKUP_FILE=""

compose() { docker compose "$@"; }
up() {
  MEETROOM_TAG="$1" compose up -d --wait --wait-timeout "$WAIT" app nginx backup || return 1
  # nginx определяет адрес app при старте/перезагрузке конфигурации; после пересоздания контейнера адрес мог смениться
  compose exec -T nginx nginx -s reload >/dev/null 2>&1 || true
}

smoke() {
  local base="https://localhost:${HTTPS_PORT}"
  [[ "${HTTPS_PORT}" == 443 ]] && base="https://localhost"
  local ADMIN_PASSWORD_VAL; ADMIN_PASSWORD_VAL="$(sed -n 's/^ADMIN_PASSWORD=//p' .env)"
  ADMIN_EMAIL="$(sed -n 's/^ADMIN_EMAIL=//p' .env)" ADMIN_PASSWORD="$ADMIN_PASSWORD_VAL" EXPECT_VERSION="${1:-}" CURL_OPTS="${CURL_OPTS:--k}" \
    deploy/smoke.sh "$base" "http://localhost:${HTTP_PORT}"
}

rollback() {
  log "ОТКАТ: релиз $TAG не прошёл проверку"
  if [[ -z "$CURRENT" ]]; then
    log "Предыдущего релиза нет — останавливаю неудачный (данные в томе сохранены)"
    MEETROOM_TAG="$TAG" compose stop app nginx backup || true
    return
  fi
  if [[ $RESTORE -eq 1 && -n "$BACKUP_FILE" ]]; then
    log "Восстанавливаю БД из копии ${BACKUP_FILE##*/}"
    MEETROOM_TAG="$CURRENT" compose stop nginx backup app || true
    MEETROOM_TAG="$CURRENT" compose run --rm --no-deps -T --entrypoint node app scripts/restore.js "$BACKUP_FILE"
  fi
  log "Возвращаю релиз $CURRENT"
  up "$CURRENT"
  smoke "$CURRENT" && log "Откат выполнен, работает релиз $CURRENT" || log "ВНИМАНИЕ: после отката смоук-тест не пройден, нужно вмешательство"
}

# ---- 1. Проверка окружения ----
log "Деплой релиза $TAG (текущий: ${CURRENT:-нет})"
[[ -f .env ]] || { echo "Нет .env — выполните deploy/init-env.sh"; exit 1; }
[[ -s deploy/certs/tls.crt ]] || { echo "Нет сертификата — выполните deploy/gen-selfsigned.sh или положите tls.crt/tls.key в deploy/certs"; exit 1; }
[[ -s deploy/secrets/metrics_token ]] || { echo "Нет deploy/secrets/metrics_token — выполните deploy/init-env.sh"; exit 1; }
MEETROOM_TAG="$TAG" compose config -q

# ---- 2. Образ ----
if [[ $BUILD -eq 1 ]]; then
  log "Сборка образа ${MEETROOM_IMAGE:-meetroom}:$TAG"
  MEETROOM_TAG="$TAG" compose build app
fi
docker image inspect "${MEETROOM_IMAGE:-meetroom}:$TAG" >/dev/null

# ---- 3. Копия БД перед обновлением (если стенд уже работает) ----
if [[ -n "$CURRENT" ]] && compose ps --status running --quiet app | grep -q .; then
  log "Копия БД перед обновлением"
  out="$(MEETROOM_TAG="$CURRENT" compose run --rm --no-deps -T backup node scripts/backup.js /backups --keep="${BACKUP_KEEP:-28}")"
  echo "$out"
  BACKUP_FILE="$(grep -o '"backup":"[^"]*"' <<<"$out" | tail -1 | cut -d'"' -f4)"
fi

# ---- 4. Запуск и проверка ----
log "Запуск контейнеров (ожидание healthcheck до ${WAIT} с)"
if ! up "$TAG"; then
  compose logs --tail 30 app || true
  rollback; exit 1
fi
log "Смоук-тест"
if ! smoke "$TAG"; then rollback; exit 1; fi

# ---- 5. Наблюдение после выкладки: релиз, который «поднялся, но сыплет ошибками», тоже откатывается ----
observe() {
  local since; since="$(date -u +%FT%TZ)"
  local end=$((SECONDS + OBSERVE)) fails=0
  while (( SECONDS < end )); do
    curl -fsS ${CURL_OPTS:--k} --max-time 5 -o /dev/null "https://localhost:${HTTPS_PORT}/api/ready" || fails=$((fails + 1))
    sleep 2
  done
  local errors; errors="$(MEETROOM_TAG="$TAG" compose logs --no-log-prefix --since "$since" app 2>/dev/null | grep -c '"level":"error"' || true)"
  log "Наблюдение ${OBSERVE} с: неудачных проверок готовности $fails, ошибок в журнале $errors"
  (( fails == 0 && errors <= MAX_ERRORS ))
}
if ! observe; then rollback; exit 1; fi

printf 'current=%s\nprevious=%s\ndeployed_at=%s\n' "$TAG" "$CURRENT" "$(date -u +%FT%TZ)" > "$STATE"
log "Релиз $TAG развёрнут успешно"
