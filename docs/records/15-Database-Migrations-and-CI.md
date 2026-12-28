# Seer — Database Migrations, Runtime Roles and CI

Implementation record for the M0 database-and-CI lane · 28 December 2026

This is a non-planning document. It records how the accepted database design (`docs/planning/04-Database-Design.md`,
`docs/planning/08-Security-and-Testing-Strategy.md`) is implemented by the `db/` workspace, the role-provisioning
scripts and `.github/workflows/ci.yml`. The canonical schema remains `schema/seer-v0.2.sql`
(Appendix A); the migrations reproduce it on an empty PostgreSQL 16 database and a catalog-parity
check proves the result is identical.

## 1. Layout and pinned versions

```
db/
├── package.json                         @seer/db workspace (Prisma 7.10.1, pg 8.23.1)
├── prisma7.config.ts                    Prisma 7 config: loads root .env, points at prisma/
├── prisma/
│   ├── schema.prisma                    Prisma models (generated client, typed CRUD)
│   └── migrations/
│       ├── migration_lock.toml
│       ├── 20261228000001_core_tables/migration.sql
│       ├── 20261228000002_reference_data/migration.sql
│       ├── 20261228000003_triggers/migration.sql
│       └── 20261228000004_roles_rls/migration.sql
├── scripts/
│   ├── provision-login-roles.mjs        creates/rotates the five runtime login roles (no secrets in repo)
│   ├── verify-login-roles.mjs           asserts membership, attributes and real connection behaviour
│   ├── verify-schema.mjs                asserts migrated objects, grants, RLS, roles and seed data
│   ├── compare-schema.mjs               catalog + seed parity between migrated and canonical databases
│   ├── load-sql.mjs                     loads schema/seer-v0.2.sql into a fresh database
│   └── run-pg16-db-checks.sh            local fresh-container PostgreSQL 16 verification
└── test/migrations.test.mjs             static invariants (migration set, role mapping) for `npm test`
```

| Tool | Pinned version | Where |
|---|---|---|
| Node | 26.15.1 (`.nvmrc`) | local, CI `actions/setup-node` `node-version-file: .nvmrc` |
| Prisma CLI + `@prisma/client` | 7.10.1 | `db/package.json` |
| `pg` (verification scripts) | 8.23.1 | `db/package.json` |
| TypeScript | 6.0.3 | root + workspaces |
| PostgreSQL | `postgres:16@sha256:8c56a5f8982cf54400049fdfa1887ac6c3894f9a3c2e1c96646a69a7b9751084` (16.16) | `docker-compose.yml` tag + every CI service container |
| `actions/checkout` | `3d3c42e5aac5ba805825da76410c181273ba90b1` (v7.0.1) | CI |
| `actions/setup-node` | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` (v7.2.0) | CI |
| `actions/setup-python` | `6d4fd22b20465ccc0f7354476588e8df7c9ca0e0` (v7.1.0) | CI scans job |
| OSV-Scanner | 2.8.1 (binary SHA-256 verified) | CI scans job |
| gitleaks | 8.30.1 (binary SHA-256 verified) | CI scans job |
| Semgrep | 1.190.0 (PyPI, installed into an isolated Python 3.12 venv) | CI scans job + local |

`db/` is a workspace of the root npm project (`workspaces: ["apps/*", "db"]`) so one `npm ci`
installs Prisma, `pg` and the workspace links for both the API and the worker. Library code is not
generated into `apps/api`, keeping the NestJS build independent for now. `npm run build` runs
`prisma generate` in `@seer/db`, which writes the generated TypeScript client to `db/generated/prisma`
(gitignored and excluded from ESLint and `typecheck`). `prisma generate` works without `DATABASE_URL`.

Prisma note: the npm `latest` CLI at the time of writing is `prisma@8.0.1`, but there is no matching
`@prisma/client@8.0.1`; the matched stable pair `7.10.1` is pinned. Root `package.json` pins
`overrides` for `effect@3.22.1` and `mysql2@3.25.0`, the patched versions of two high-severity
advisories in Prisma CLI transitive dependencies (`GHSA-7589-6fvf-x4pw`, `GHSA-f763-mv98-7rv9`).
`prisma validate`, `prisma generate`, `prisma migrate deploy` and `prisma migrate status` were
re-tested with the overrides; the CLI works normally.

## 2. Migration chain

Each migration is a hand-written SQL file copied from `schema/seer-v0.2.sql` (the canonical source
is not modified). Prisma wraps each file in a transaction, so a failing statement rolls the whole
migration back and `prisma migrate deploy` exits non-zero (P3018) without recording it as applied.

| Migration | Canonical source | Contents |
|---|---|---|
| `20261228000001_core_tables` | part 1, without the three seed blocks | 27 tables, all indexes (plain, unique, partial, `NULLS NOT DISTINCT`, expression index), check constraints, composite ownership foreign keys, deferred `corrections`/`transactions_correction_fk` constraints, identity sequences |
| `20261228000002_reference_data` | part 1 seed blocks | 10 currencies (JPY 0 decimals, others 2), 50 `audit_event_types`, 7 `audit_metadata_keys` |
| `20261228000003_triggers` | part 2 | 17 trigger functions (including `check_correction`) and 17 triggers (including the deferred `corrections_validate` constraint trigger) — 136 `SE001`–`SE136` SQLSTATEs |
| `20261228000004_roles_rls` | part 3 + Prisma ledger guard | five `NOLOGIN` roles, `app_user_id()`, all table/column/sequence/function grants, `seed_builtin_categories(uuid)`, `erase_user_data(uuid)`, RLS enable+force on 24 tables and 21 policies; a guarded `DO` block revokes any privilege on Prisma's `_prisma_migrations` ledger from all runtime roles and `PUBLIC` |

Built-in categories are not global seed data: they are copied per user at signup by
`seed_builtin_categories(uuid)` under `app_auth`, as designed in `docs/planning/04-Database-Design.md` §5.3.

`compare-schema.mjs` compares the migrated database with a fresh database loaded directly from
`schema/seer-v0.2.sql` across 15 categories: columns (187), constraints (169), indexes (73),
triggers (17), functions (20, including definitions and ACLs), relations/owners/RLS flags (32),
column privileges (16), policies (21), sequences (5), schema ACL, role attributes (5), role
memberships (0 at that point), and the three reference tables (10 + 50 + 7 rows). It excludes only
`_prisma_migrations`, which is verified separately by `verify-schema.mjs` (four finished migrations,
no privileges for runtime roles).

## 3. Supported Prisma workflow (and why not `prisma migrate dev`)

Use **`prisma migrate deploy`** (`npm run db:migrate`) with the owner/migration credential. It
applies pending migrations in order and needs no shadow database.

`prisma migrate dev` is not supported for this schema: it creates and migrates a **shadow database
in the same PostgreSQL cluster**, and `20261228000004_roles_rls` executes `CREATE ROLE`. Roles are
cluster-wide, so the shadow database (and the dev database) share the same five role names; the
shadow migration fails with "role already exists" and a reset cannot drop roles that own grants.
Production must never use `migrate dev` or `migrate reset`.

Adding or changing schema objects:

1. Create `db/prisma/migrations/<YYYYMMDDHHMMSS>_<name>/migration.sql` by hand (or generate an empty
   folder with a timestamped name) and write the SQL, including grants, RLS and triggers where
   relevant. Never edit an already-applied migration: Prisma checksums every file.
2. Run `npm run db:check-pg16` for migrations on fresh PostgreSQL 16 containers, catalog parity and
   role provisioning, then `schema/tests/run-pg16-docker.sh all` for the 187-assertion and
   16-check suites.
3. If tables change, refresh `db/prisma/schema.prisma` from a migrated database with
   `prisma db pull --print` and re-apply the normalisations described in the schema header (Prisma
   cannot express partial `NULLS NOT DISTINCT` semantics, check constraints, deferred composite FKs
   in the same way, expression indexes such as `users_username_lower_key`, triggers, RLS or grants;
   those live only in SQL). Then run `npm run db:generate` and `npm run typecheck`.
4. On a failed production migration, repair manually and use `prisma migrate resolve` as documented
   by Prisma; never edit the migration checksum.

`db/prisma7.config.ts` reads the repository-root `.env` when present via `process.loadEnvFile`
(environment variables already set take precedence), and omits the datasource when `DATABASE_URL`
is absent so `npm run build` works without database configuration.

## 4. Runtime login roles and provisioning

`docs/planning/04-Database-Design.md` §4 defines five `NOLOGIN` roles. Production login credentials are separate
from the migration/owner credential and are created by `db/scripts/provision-login-roles.mjs`:

| Login role | Member of (exactly one) | Password env var (never committed) | Used by |
|---|---|---|---|
| `seer_app_user` | `app_user` | `SEER_APP_USER_PASSWORD` | authenticated financial/reporting/settings routes (`SET LOCAL ROLE app_user` + `set_config('app.user_id', $1, true)`) |
| `seer_app_auth` | `app_auth` | `SEER_APP_AUTH_PASSWORD` | identity/security routes and rate limits |
| `seer_lifecycle_worker` | `lifecycle_worker` | `SEER_LIFECYCLE_WORKER_PASSWORD` | scheduled worker and retention purges |
| `seer_eraser` | `eraser` | `SEER_ERASER_PASSWORD` | separate connection calling `erase_user_data(uuid)` only |
| `seer_audit_maintenance` | `audit_maintenance` | `SEER_AUDIT_MAINTENANCE_PASSWORD` | audit-retention job only |

Each login role is created/altered as `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
NOBYPASSRLS NOINHERIT`, and granted its single role `WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`.
Any other membership of that login role is revoked, so re-running the script restores the exact
"member of exactly one role" state and rotates passwords. Behavioural consequences:

- Before `SET ROLE`, a login can read nothing (no inherited table privileges; RLS also denies).
- A login can `SET ROLE` only its designated role; attempts to assume the other four fail.
- `BYPASSRLS` is not inherited; it applies only while acting as the designated `BYPASSRLS` role
  after `SET ROLE`/`SET LOCAL ROLE`.
- The migration/owner credential must never be one of these logins; the script refuses to run while
  connected as any runtime login or NOLOGIN role and only uses `OWNER_DATABASE_URL` (falling back
  to `DATABASE_URL`) for DDL.

Passwords come from the environment (`SEER_*_PASSWORD`, minimum 16 characters) and are passed to
`ALTER ROLE ... PASSWORD %L` through a transaction-local setting; they are never embedded in SQL
text, committed, or printed when supplied via env. `--generate` creates random passwords for
missing variables and prints them once for storage in the host's secret manager.

Local use (after `cp .env.example .env` and `npm run db:up`; `.env.example` contains local-only
placeholders):

```sh
npm run db:migrate                      # owner credential: applies the four SQL migrations
npm run db:verify                       # object/grant/RLS/seed assertions on the migrated DB
npm run db:provision-roles              # creates/rotates seer_app_user ... seer_audit_maintenance
SEER_VERIFY_LOGIN_CONNECTIONS=1 npm run db:verify-roles
```

Production (for example the Neon Launch owner credential in `docs/records/14-Hosting-Decision.md`): put each
`SEER_*_PASSWORD` and the owner connection string in the host secret store / CI deploy secrets,
run `prisma migrate deploy` with the owner URL, run the provisioning script once with those values,
then give each process only its own role's connection string (`APP_USER_DATABASE_URL`,
`APP_AUTH_DATABASE_URL`, `LIFECYCLE_WORKER_DATABASE_URL`, `ERASER_DATABASE_URL`,
`AUDIT_MAINTENANCE_DATABASE_URL` in `.env.example`). Rotate by updating the env values and
re-running the provisioning script; nothing else changes.

`verify-login-roles.mjs` checks from `pg_roles`/`pg_auth_members` that every login has exactly one
membership (its designated role, `SET` true, `INHERIT` false, `ADMIN` false), has no elevated
attributes, and the five NOLOGIN roles retain the schema's attributes. With
`SEER_VERIFY_LOGIN_CONNECTIONS=1` it also connects as each login and proves: own `SET ROLE`
succeeds, the other four are denied, and `SELECT` on `currencies` is denied before `SET ROLE`.

## 5. Local PostgreSQL 16 verification

```sh
npm run db:check-pg16                   # migrations, schema verify, canonical parity, roles, fail-on-error
schema/tests/run-pg16-docker.sh all     # 187-assertion suite + 16-check concurrency suite, fresh containers each
```

`db/scripts/run-pg16-db-checks.sh` starts disposable `postgres:16` containers (default ports 55433
and 55434), generates random throwaway login passwords, and:

1. applies all migrations to an empty database with `prisma migrate deploy` (non-zero exit on any SQL
   error), then runs `db:verify`;
2. loads `schema/seer-v0.2.sql` into a second fresh container and requires catalog + seed parity;
3. provisions the five login roles on the migrated database and verifies catalog attributes,
   membership and real connections;
4. creates a conflicting `currencies` sequence on a third fresh container and requires
   `prisma migrate deploy` to fail with Prisma P3018 / SQLSTATE 42P07 (proving SQL errors fail the
   deploy rather than being skipped).

Why the 187-assertion and concurrency suites do not run directly on the migrated database:
`schema/tests/run.js` and `concurrency.js` load `schema/seer-v0.2.sql` themselves into an **empty**
database (so `CREATE TABLE` would conflict on an already-migrated database), and the task forbids
modifying the canonical schema or harness. The parity check closes that gap: the migrated database
is identical to the canonical schema in every compared catalog object, ACL and seed row, and the
suites run on fresh clusters loaded from that canonical schema. CI therefore validates both sides:
migrations + parity in the `migrations` job, and the suites in `schema-suite` / `concurrency-suite`.

## 6. GitHub Actions CI

`.github/workflows/ci.yml`:

- **Triggers:** `push` to `main` and `workflow_dispatch` only. There is no `pull_request` trigger.
- **Concurrency:** `group: ci-${{ github.ref }}`, `cancel-in-progress: true`.
- **Permissions:** `contents: read` at workflow level only; no secrets or write tokens are used.
- **Pinning:** actions by full commit SHA, `postgres:16` by index digest, Node from `.nvmrc`
  (26.15.1), scanner versions listed in §1 (OSV-Scanner and gitleaks binaries verified against
  SHA-256 checksums in the workflow; Semgrep 1.190.0 installed from PyPI into a fresh Python 3.12
  venv).

| Job | Fresh database / environment | Steps and pass criteria |
|---|---|---|
| `static` | none | `npm ci`, `npm run lint`, `npm run typecheck`, `npm run build` (includes `prisma generate`), `npm test` (Jest API, Vitest web/worker, node:test db) |
| `schema-suite` | its own `postgres:16` service (`seer_schema`) | `schema/` `npm ci`, `DATABASE_URL=... npm run test:pg`; log must contain `RESULT passed=187 failed=0` |
| `concurrency-suite` | its own fresh `postgres:16` service (`seer_concurrency`) | `schema/` `npm ci`, `DATABASE_URL=... npm run test:concurrency`; log must contain `RESULT passed=16 failed=0` |
| `migrations` | two fresh `postgres:16` services: `postgres-migrated` (5432, `seer_migrated`) and `postgres-canonical` (5433, `seer_canonical`) | `npm ci`; `DATABASE_URL=... npm run db:migrate` + `db:migrate:status`; `db:verify`; load canonical SQL into the second cluster; `compare-schema.mjs`; provision roles with disposable CI-only passwords and verify them with real connections; negative check that `prisma migrate deploy` fails (P3005) on the non-empty canonical database |
| `scans` | none | `npm audit --omit=dev --audit-level=high` (root and schema), `npm audit --audit-level=high`; OSV-Scanner v2.8.1 over both lockfiles; gitleaks v8.30.1 history + working tree; Semgrep v1.190.0 custom rules over `apps db` |

Each job gets a separate service container, so the five cluster-wide role names never collide
between the schema, concurrency and migrations jobs.

### Scanner configuration

- **`.gitleaks.toml`** extends the default gitleaks ruleset with no project allowlists; scans 0
  leaks on history and working tree. No secrets are committed; `.env.example` has local-only
  placeholders.
- **`osv-scanner.toml`** — production dependency gate is `npm audit --omit=dev --audit-level=high`
  (0 vulnerabilities after the `effect`/`mysql2` overrides). OSV-Scanner scans both lockfiles with
  four documented ignored advisories (six medium findings) in dev-only Jest tooling: `glob` 10.5.0
  and 13.0.7 (`GHSA-3g3m-2fjr-6pw4`, `GHSA-qxr8-q827-836c`) and `minimatch` 9.0.9/10.2.6
  (`GHSA-c859-jr93-m5j4`, `GHSA-g3hv-75wg-m249`). Their fixes are major versions Jest does not yet
  declare; each ignore expires 2027-03-31 so it must be revisited. `npm audit --audit-level=high`
  (all dependencies, high threshold) also passes; the remaining moderate findings are the same
  dev-only packages.
- **`semgrep/prisma-security.yml`** implements `docs/planning/08-Security-and-Testing-Strategy.md` §5 (installed
  with `pip install semgrep==1.190.0` in a Python 3.12 venv on CI rather than the 1.66 GB container
  image, so local and CI runs execute the same pinned CLI):
  - `seer-prisma-query-raw-unsafe` — any `$queryRawUnsafe` / `$executeRawUnsafe` call;
  - `seer-prisma-raw-untrusted` — `Prisma.raw(...)` unless the argument is a string literal;
  - `seer-sql-unsafe-role-concatenation` — `SET [LOCAL|SESSION] ROLE`/`AUTHORIZATION` built by
    template interpolation or concatenation;
  - `seer-sql-unsafe-user-context-concatenation` — `SET app.user_id` built by interpolation or
    concatenation (the sanctioned pattern is `SELECT set_config('app.user_id', $1, true)` inside
    the transaction).
  Fixtures in `semgrep/tests/fixtures/` (`bad.ts`, `good.ts`) are excluded from the CI scan
  (`.semgrepignore` and rule path exclusions); CI scans `apps` and `db` only, so `db/scripts`
  follow the fixed-role-whitelist pattern rather than interpolating role names.

## 7. Local verification results (28 December 2026)

Recorded from actual runs on macOS arm64 with Docker Desktop and the pinned `postgres:16` image
(PostgreSQL 16.16):

- `npm run db:check-pg16`: migrations applied (4/4); schema verify OK (27 tables, 24 forced-RLS, 21
  policies, 17 triggers, 20 functions, 5 roles, 10 currencies, 50 audit event types, 7 metadata
  keys); schema parity OK across all 15 categories; login roles provisioned and connection checks
  passed; negative migration failed with P3018 / `42P07`.
- `schema/tests/run-pg16-docker.sh all`: schema suite 187 passed / 0 failed (75 accepted flows, 112
  expected rejections); concurrency suite 16 passed / 0 failed.
- `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`: all green (API Jest 2 tests, web
  Vitest 2 tests, worker Vitest 2 tests, db node:test 2 tests).
- Scans: `npm audit --omit=dev --audit-level=high` 0 vulnerabilities; `npm audit --audit-level=high`
  exit 0 (moderate dev-only findings only); OSV-Scanner v2.8.1 with `osv-scanner.toml` exit 0;
  gitleaks v8.30.1 no leaks on git history or working tree; Semgrep 1.190.0 over the fixtures
  reports 15 findings on `bad.ts` covering all four custom rules and 0 on `good.ts`; over `apps db`
  (21 tracked files) reports 0 findings.
