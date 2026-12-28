# API integration tests

The integration suite runs against a real PostgreSQL 16 database with the migrated schema, RLS,
roles and provisioned runtime login roles. It is separate from the unit suite: `npm test` stays
DB-free and fast, while integration tests run only through the launcher.

## Run locally

From the repository root (Docker Desktop must be running; the Docker CLI does not need to be on
`PATH` — the launcher also checks Docker Desktop's default install locations):

```sh
npm run test:integration --workspace @seer/api
```

The launcher (`apps/api/test/integration/run.sh`):

1. starts a disposable `postgres:16` container named `seer-api-test-<pid>-<epoch>` on a random free
   host port (`127.0.0.1`) with a one-time random admin password;
2. waits until the container health check (`pg_isready`) reports healthy;
3. applies the four migrations with `prisma migrate deploy` (`npm run db:migrate`);
4. provisions the five runtime login roles via `db/scripts/provision-login-roles.mjs` using
   randomly generated passwords;
5. writes `SEER_TEST_DB_OWNER_URL` and the five runtime role URLs
   (`SEER_TEST_DB_APP_USER_URL`, `SEER_TEST_DB_APP_AUTH_URL`,
   `SEER_TEST_DB_LIFECYCLE_WORKER_URL`, `SEER_TEST_DB_ERASER_URL`,
   `SEER_TEST_DB_AUDIT_MAINTENANCE_URL`) to a temp env file outside the repository
   (`$TMPDIR`/`/tmp`, mode 600), which the integration Jest config loads via
   `process.loadEnvFile`;
6. runs Jest with `jest.integration.config.cjs` (`test/integration/*.integration.spec.ts`);
7. on exit — success or failure — removes the container (`docker rm -f`) and deletes the temp
   directory, via an `EXIT` trap.

## CI mode (external database)

When `SEER_TEST_DB_OWNER_URL` is already set, the launcher skips the container and runs the same
migrations and role provisioning against the supplied database. The `api-integration` job in
`.github/workflows/ci.yml` uses its own fresh `postgres:16` service container this way, supplying
disposable CI-only `SEER_*_PASSWORD` values (the launcher reuses those env values when present and
generates random ones otherwise). Temp env files and directories are still removed on exit; no
container is created by the launcher in this mode.

## Why a disposable container?

Migration `20261228000004_roles_rls` creates the five NOLOGIN roles (`app_user`, `app_auth`,
`lifecycle_worker`, `eraser`, `audit_maintenance`) with `CREATE ROLE`, which PostgreSQL scopes to
the whole cluster, not to a database. Migrating a second database in an existing cluster fails with
"role already exists". Each local run and each CI job therefore needs its own fresh cluster. The
local development container (`seer-postgres`) is never touched by the harness.

## Cleanup guarantees

- Container: removed with `docker rm -f` from the `EXIT` trap, including when migrations, role
  provisioning or a test fail.
- Temp env file and directory: created under `mktemp -d` outside the repository and removed from
  the same trap.
- No secrets are committed: passwords are generated per run (or supplied as disposable CI-only env
  values) and written only to the temp env file, which is deleted on exit.
