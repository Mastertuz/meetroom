#!/usr/bin/env bash
# Сравнение СУБД в одинаковых контейнерах (по 2 CPU). Результат: JSON + процессорное время сервера PostgreSQL на 1000 операций.
set -euo pipefail
cd "$(dirname "$0")"
NET=mr-dbcompare; PG=mr-pg
cleanup() { docker rm -f $PG >/dev/null 2>&1 || true; docker network rm $NET >/dev/null 2>&1 || true; }
trap cleanup EXIT; cleanup
docker network create $NET >/dev/null
echo "# SQLite"; docker run --rm --cpus 2 -v "$PWD:/b" -w /b node:24-alpine node --no-warnings bench.js sqlite
docker run -d --name $PG --network $NET --cpus 2 -e POSTGRES_PASSWORD=bench postgres:17-alpine >/dev/null
for _ in $(seq 60); do docker exec $PG pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
sleep 2
rm -f .wait
echo "# PostgreSQL"
docker run --rm --network $NET --cpus 2 -e PGHOST=$PG -e WAIT_FILE=/b/.wait -v "$PWD:/b" -w /b node:24-alpine node --no-warnings bench.js postgres > .out & BPID=$!
while [[ ! -f .wait ]]; do sleep 0.2; done
cpu() { docker exec $PG sed -n 's/^usage_usec //p' /sys/fs/cgroup/cpu.stat; }
A=$(cpu); rm -f .wait; wait $BPID; B=$(cpu)
cat .out; rm -f .out
echo "{\"pgServerCpuMsTotal\": $(( (B - A) / 1000 )), \"pgServerMemory\": \"$(docker stats --no-stream --format '{{.MemUsage}}' $PG)\"}"
