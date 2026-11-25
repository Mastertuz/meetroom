#!/usr/bin/env bash
# Ручной откат на предыдущий релиз из .deploy-state: deploy/rollback.sh [--restore-latest-backup]
set -euo pipefail
cd "$(dirname "$0")/.."
PREV="$(sed -n 's/^previous=//p' .deploy-state)"
[[ -n "$PREV" ]] || { echo "В .deploy-state нет предыдущего релиза"; exit 1; }
if [[ "${1:-}" == "--restore-latest-backup" ]]; then
  FILE="/backups/$(docker compose run --rm --no-deps -T --entrypoint sh backup -c 'ls /backups | grep -E "^meetroom-.*\.db$" | sort | tail -1')"
  docker compose stop nginx backup app
  MEETROOM_TAG="$PREV" docker compose run --rm --no-deps -T --entrypoint node app scripts/restore.js "$FILE"
fi
exec deploy/deploy.sh "$PREV" --no-build
