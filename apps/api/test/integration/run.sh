#!/usr/bin/env bash
# API integration-test harness.
#
# Local mode (default): starts a disposable postgres:16 container on a random free host port with a
# one-time random admin password, waits for it to be healthy, applies the four migrations with
# `prisma migrate deploy`, provisions the five runtime login roles with randomly generated
# passwords, writes the owner and runtime role connection URLs to a temporary env file outside the
# repository, runs the API integration Jest suite, and on exit (success or failure) removes the
# container and the temp directory.
#
# External-database mode: when SEER_TEST_DB_OWNER_URL is already set (CI service container), no
# container is started; the same migrations and role provisioning run against that database (using
# SEER_*_PASSWORD from the environment when present, otherwise generating random passwords), then
# the suite runs.
#
# Why a disposable container: the five NOLOGIN roles created by migration 4 are cluster-wide
# objects, so a fresh database inside an existing cluster cannot be migrated. Each run needs its
# own cluster.
set -euo pipefail

API_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ROOT="$(cd "$API_DIR/../.." && pwd)"
cd "$ROOT"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/seer-api-integration.XXXXXX")"
chmod 700 "$TMP_DIR"
ENV_FILE="$TMP_DIR/integration.env"
CONTAINER=""
DOCKER=""

cleanup() {
  local status=$?
  if [ -n "$CONTAINER" ] && [ -n "$DOCKER" ]; then
    "$DOCKER" rm -f "$CONTAINER" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_DIR"
  exit "$status"
}
trap cleanup EXIT

gen_pw() {
  node -e "process.stdout.write(require('node:crypto').randomBytes(24).toString('base64url'))"
}

OWNER_URL="${SEER_TEST_DB_OWNER_URL:-}"
if [ -n "$OWNER_URL" ]; then
  echo "== External PostgreSQL mode (SEER_TEST_DB_OWNER_URL is set); not starting a container =="
else
  if command -v docker >/dev/null 2>&1; then
    DOCKER="docker"
  elif [ -x "$HOME/.docker/bin/docker" ]; then
    DOCKER="$HOME/.docker/bin/docker"
  elif [ -x /Applications/Docker.app/Contents/Resources/bin/docker ]; then
    DOCKER="/Applications/Docker.app/Contents/Resources/bin/docker"
  else
    echo "docker CLI not found; start Docker Desktop or provide SEER_TEST_DB_OWNER_URL for external-database mode" >&2
    exit 1
  fi

  HOST_PORT="$(node -e "const net = require('node:net'); const s = net.createServer(); s.listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); });")"
  ADMIN_PASSWORD="$(gen_pw)"
  CONTAINER="seer-api-test-$$-$(date +%s)"

  echo "== Starting disposable postgres:16 container $CONTAINER on 127.0.0.1:${HOST_PORT} =="
  "$DOCKER" run -d --name "$CONTAINER" \
    --label seer.test-harness=api-integration \
    -e POSTGRES_USER=postgres \
    -e POSTGRES_PASSWORD="$ADMIN_PASSWORD" \
    -e POSTGRES_DB=seer_api_test \
    --health-cmd "pg_isready -h 127.0.0.1 -U postgres -d seer_api_test" \
    --health-interval 1s \
    --health-timeout 3s \
    --health-retries 60 \
    -p "127.0.0.1:${HOST_PORT}:5432" \
    postgres:16 >/dev/null

  HEALTH="starting"
  for _ in $(seq 1 120); do
    HEALTH="$("$DOCKER" inspect --format '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo unknown)"
    if [ "$HEALTH" = "healthy" ]; then
      break
    fi
    if [ "$HEALTH" = "unhealthy" ]; then
      echo "PostgreSQL container $CONTAINER became unhealthy" >&2
      "$DOCKER" logs "$CONTAINER" >&2 || true
      exit 1
    fi
    sleep 0.5
  done
  if [ "$HEALTH" != "healthy" ]; then
    echo "PostgreSQL container $CONTAINER did not become healthy (last status: $HEALTH)" >&2
    "$DOCKER" logs "$CONTAINER" >&2 || true
    exit 1
  fi

  OWNER_URL="postgres://postgres:${ADMIN_PASSWORD}@127.0.0.1:${HOST_PORT}/seer_api_test"
fi

# Disposable passwords: reuse externally supplied CI values when present, otherwise generate.
SEER_APP_USER_PASSWORD="${SEER_APP_USER_PASSWORD:-$(gen_pw)}"
SEER_APP_AUTH_PASSWORD="${SEER_APP_AUTH_PASSWORD:-$(gen_pw)}"
SEER_LIFECYCLE_WORKER_PASSWORD="${SEER_LIFECYCLE_WORKER_PASSWORD:-$(gen_pw)}"
SEER_ERASER_PASSWORD="${SEER_ERASER_PASSWORD:-$(gen_pw)}"
SEER_AUDIT_MAINTENANCE_PASSWORD="${SEER_AUDIT_MAINTENANCE_PASSWORD:-$(gen_pw)}"
export SEER_APP_USER_PASSWORD SEER_APP_AUTH_PASSWORD SEER_LIFECYCLE_WORKER_PASSWORD \
  SEER_ERASER_PASSWORD SEER_AUDIT_MAINTENANCE_PASSWORD

echo "== Applying migrations (prisma migrate deploy) =="
DATABASE_URL="$OWNER_URL" npm run --silent db:migrate

echo "== Provisioning runtime login roles =="
OWNER_DATABASE_URL="$OWNER_URL" node db/scripts/provision-login-roles.mjs

SEER_TEST_DB_OWNER_URL="$OWNER_URL" ENV_FILE="$ENV_FILE" \
  node --input-type=module -e '
    import { writeFileSync } from "node:fs";
    const ownerUrl = process.env.SEER_TEST_DB_OWNER_URL;
    const quote = (value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`;
    const entries = [["SEER_TEST_DB_OWNER_URL", ownerUrl]];
    const roles = [
      ["SEER_TEST_DB_APP_USER_URL", "seer_app_user", process.env.SEER_APP_USER_PASSWORD],
      ["SEER_TEST_DB_APP_AUTH_URL", "seer_app_auth", process.env.SEER_APP_AUTH_PASSWORD],
      ["SEER_TEST_DB_LIFECYCLE_WORKER_URL", "seer_lifecycle_worker", process.env.SEER_LIFECYCLE_WORKER_PASSWORD],
      ["SEER_TEST_DB_ERASER_URL", "seer_eraser", process.env.SEER_ERASER_PASSWORD],
      ["SEER_TEST_DB_AUDIT_MAINTENANCE_URL", "seer_audit_maintenance", process.env.SEER_AUDIT_MAINTENANCE_PASSWORD],
    ];
    for (const [key, login, password] of roles) {
      const url = new URL(ownerUrl);
      url.username = login;
      url.password = password;
      entries.push([key, url.toString()]);
    }
    const contents = entries.map(([key, value]) => `${key}=${quote(value)}`).join("\n") + "\n";
    writeFileSync(process.env.ENV_FILE, contents, { mode: 0o600 });
  '

echo "== Running API integration test suite =="
(
  cd "$API_DIR"
  SEER_TEST_ENV_FILE="$ENV_FILE" npm run --silent test:integration:jest
)
