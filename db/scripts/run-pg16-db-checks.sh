#!/usr/bin/env bash
# Local PostgreSQL 16 verification of the Prisma + hand-written SQL migration lane.
# Every database gets its own fresh postgres:16 container because the five role names are cluster-wide.
#
#   1. Empty DB: `prisma migrate deploy` applies the four migrations (fails the script on any SQL error).
#   2. Verify the migrated schema objects, roles, grants, RLS and reference data.
#   3. Fresh canonical DB: load schema/seer-v0.2.sql and compare catalog + seed data with the migrated DB.
#   4. Provision runtime login roles and verify membership/attributes (including real connections).
#   5. Negative check: on a fresh DB pre-populated with the canonical schema, `prisma migrate deploy`
#      must fail with a non-zero exit status.
#
# Usage: db/scripts/run-pg16-db-checks.sh   (or: npm run db:check-pg16)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

if ! command -v docker >/dev/null 2>&1; then
  if [ -x "$HOME/.docker/bin/docker" ]; then
    export PATH="$HOME/.docker/bin:$PATH"
  elif [ -x /Applications/Docker.app/Contents/Resources/bin/docker ]; then
    export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
  else
    echo "docker CLI not found; start Docker Desktop or add docker to PATH" >&2
    exit 1
  fi
fi

IMAGE="postgres:16"
PORT_MIGRATED="${SEER_DB_MIGRATED_PORT:-55433}"
PORT_CANONICAL="${SEER_DB_CANONICAL_PORT:-55434}"
PGPASSWORD="seer"
SUFFIX="$$"
CONTAINERS=()

cleanup() {
  for c in "${CONTAINERS[@]:-}"; do
    [ -n "$c" ] && docker rm -f "$c" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

if [ ! -x node_modules/.bin/prisma ]; then
  echo "Installing workspace dependencies first (npm ci)..."
  npm ci --no-audit --no-fund
fi

gen_pw() { node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('base64url'))"; }
export SEER_APP_USER_PASSWORD="$(gen_pw)"
export SEER_APP_AUTH_PASSWORD="$(gen_pw)"
export SEER_LIFECYCLE_WORKER_PASSWORD="$(gen_pw)"
export SEER_ERASER_PASSWORD="$(gen_pw)"
export SEER_AUDIT_MAINTENANCE_PASSWORD="$(gen_pw)"

# Starts a fresh container and stores its name in STARTED_CONTAINER (avoid command substitution so
# the EXIT trap sees CONTAINERS).
start_pg() {
  local name="$1" db="$2" port="$3"
  local cname="seer-db-${name}-${SUFFIX}"
  STARTED_CONTAINER="$cname"
  CONTAINERS+=("$cname")
  docker run -d --name "$cname" \
    -e POSTGRES_PASSWORD="$PGPASSWORD" -e POSTGRES_DB="$db" \
    -p "127.0.0.1:${port}:5432" "$IMAGE" >/dev/null
  for _ in $(seq 1 80); do
    if docker exec "$cname" pg_isready -U postgres -d "$db" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  echo "PostgreSQL container $cname did not become ready" >&2
  return 1
}

stop_pg() {
  local cname="$1"
  docker rm -f "$cname" >/dev/null 2>&1 || true
}

echo "== 1-2. Migrations on a fresh PostgreSQL 16 database: migrate deploy + schema verification =="
start_pg migrated seer_migrated "$PORT_MIGRATED"
MIGRATED_C="$STARTED_CONTAINER"
MIGRATED_URL="postgres://postgres:${PGPASSWORD}@127.0.0.1:${PORT_MIGRATED}/seer_migrated"
DATABASE_URL="$MIGRATED_URL" npm run --silent db:migrate
DATABASE_URL="$MIGRATED_URL" npm run --silent db:migrate:status
DATABASE_URL="$MIGRATED_URL" npm run --silent db:verify

echo
echo "== 3. Canonical schema parity (fresh postgres:16 cluster loaded with schema/seer-v0.2.sql) =="
start_pg canonical seer_canonical "$PORT_CANONICAL"
CANONICAL_C="$STARTED_CONTAINER"
CANONICAL_URL="postgres://postgres:${PGPASSWORD}@127.0.0.1:${PORT_CANONICAL}/seer_canonical"
node db/scripts/load-sql.mjs "$CANONICAL_URL" schema/seer-v0.2.sql
node db/scripts/compare-schema.mjs "$MIGRATED_URL" "$CANONICAL_URL"

echo
echo "== 4. Runtime login role provisioning and verification =="
DATABASE_URL="$MIGRATED_URL" npm run --silent db:provision-roles
DATABASE_URL="$MIGRATED_URL" SEER_VERIFY_LOGIN_CONNECTIONS=1 npm run --silent db:verify-roles

stop_pg "$CANONICAL_C"
stop_pg "$MIGRATED_C"

echo
echo "== 5. Negative check: migrations must fail on an SQL error =="
start_pg fail seer_fail "$PORT_MIGRATED"
FAIL_C="$STARTED_CONTAINER"
FAIL_URL="postgres://postgres:${PGPASSWORD}@127.0.0.1:${PORT_MIGRATED}/seer_fail"
# A sequence named `currencies` leaves the database looking empty to Prisma (no tables) but makes
# the first CREATE TABLE in migration 1 fail with a PostgreSQL error.
DATABASE_URL="$FAIL_URL" node --input-type=module -e "
  import pg from 'pg';
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query('CREATE SEQUENCE currencies');
  await c.end();
"
set +e
FAIL_OUTPUT="$(DATABASE_URL="$FAIL_URL" npm run --silent db:migrate 2>&1)"
FAIL_STATUS=$?
set -e
echo "$FAIL_OUTPUT" | tail -n 14
if [ "$FAIL_STATUS" -eq 0 ]; then
  echo "ERROR: prisma migrate deploy unexpectedly succeeded despite a failing migration" >&2
  exit 1
fi
echo "$FAIL_OUTPUT" | grep -q 'P3018' || { echo "ERROR: expected Prisma P3018 failed-migration error" >&2; exit 1; }
echo "Confirmed: prisma migrate deploy reported P3018 and exited ${FAIL_STATUS} (non-zero) on SQL error."
stop_pg "$FAIL_C"

echo
echo "ALL POSTGRESQL 16 DATABASE CHECKS PASSED"
