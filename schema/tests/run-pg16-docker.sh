#!/usr/bin/env bash
# Run the Seer schema suites on real PostgreSQL 16 using Docker.
# Each suite gets its own fresh postgres:16 container because role names are cluster-wide.
# Usage: schema/tests/run-pg16-docker.sh [all|schema|concurrency]
set -euo pipefail

SUITE="${1:-all}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

if ! command -v docker >/dev/null 2>&1 && [ -x /Applications/Docker.app/Contents/Resources/bin/docker ]; then
  export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
fi

PORT="${SEER_PG_PORT:-55432}"
PASSWORD="seer"
IMAGE="postgres:16"

if [ ! -d schema/node_modules ]; then
  (cd schema && npm ci --no-audit --no-fund)
fi

run_suite() {
  local name="$1" db="$2" script="$3"
  local cname="seer-pg16-${name}-$$"
  echo "== ${name} on PostgreSQL 16 (fresh container, database ${db}) =="
  docker run -d --name "$cname" \
    -e POSTGRES_PASSWORD="$PASSWORD" -e POSTGRES_DB="$db" \
    -p "127.0.0.1:${PORT}:5432" "$IMAGE" >/dev/null
  local status=0
  for _ in $(seq 1 60); do
    if docker exec "$cname" pg_isready -U postgres -d "$db" >/dev/null 2>&1; then break; fi
    sleep 0.5
  done
  if ! docker exec "$cname" pg_isready -U postgres -d "$db" >/dev/null 2>&1; then
    echo "PostgreSQL did not become ready" >&2
    status=1
  else
    DATABASE_URL="postgres://postgres:${PASSWORD}@127.0.0.1:${PORT}/${db}" node "$script" || status=$?
  fi
  docker rm -f "$cname" >/dev/null 2>&1 || true
  return "$status"
}

case "$SUITE" in
  all)
    run_suite schema seer schema/tests/run.js
    run_suite concurrency seer_conc schema/tests/concurrency.js
    ;;
  schema)
    run_suite schema seer schema/tests/run.js
    ;;
  concurrency)
    run_suite concurrency seer_conc schema/tests/concurrency.js
    ;;
  *)
    echo "Usage: $0 [all|schema|concurrency]" >&2
    exit 2
    ;;
esac
