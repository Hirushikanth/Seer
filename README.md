# Seer

Personal finance and double-entry bookkeeping application. Planning baseline: **V0.2**, 27 December 2026.

The project folder keeps its original working name (`IRONVEIL`); the product is called **Seer** in all current documents. V0.1 documents are retained only as an archive.

## Layout

```
.
├── README.md               This index
├── apps/
│   ├── api/                NestJS API (placeholder GET /api/v1/health)
│   ├── web/                React, Vite, Tailwind and TanStack Query web app
│   └── worker/             Worker process skeleton (startup heartbeat only)
├── db/                     Prisma schema, hand-written SQL migrations, role provisioning, schema checks
├── docs/                   Documentation index and numbered documents
│   ├── README.md           Documentation index, statuses and reading order
│   ├── planning/           Accepted V0.2 planning set (01–08)
│   ├── compliance/         Security, privacy and compliance drafts for owner/legal review (09–13)
│   └── records/            Hosting decision, implementation and status records (14–16)
├── schema/                 Canonical PostgreSQL 16 schema and validation harness
├── semgrep/                Custom Semgrep rules and rule self-test fixtures
├── archive/v0.1/           Superseded V0.1 planning documents
├── .github/workflows/      CI workflow (push to main + manual dispatch)
├── docker-compose.yml      Local PostgreSQL 16 dev service (127.0.0.1:5432)
├── .env.example            Local environment template (no real secrets)
├── .gitleaks.toml          Secret scanner configuration (extends gitleaks defaults)
├── osv-scanner.toml        Dependency scanner ignores (documented dev-only advisories)
├── .nvmrc                  Node version (26.15.1)
├── tsconfig.base.json      Shared strict TypeScript settings
├── eslint.config.mjs       Shared ESLint flat config
└── package.json            npm workspaces root and scripts
```

## Development

Requirements: Node 26.15.1 (see `.nvmrc`) and npm 11. Docker is needed for the local PostgreSQL 16 database and the PostgreSQL 16 schema checks, not for lint, typecheck, build or unit tests.

```sh
nvm use               # Node 26.15.1
npm ci
npm run dev           # API on :3000 and web on :5173 (dev server proxies /api to the API)
npm run dev:worker    # worker placeholder logs one heartbeat and exits
```

| Script | Purpose |
|---|---|
| `npm run build` | Build all workspaces: API (`nest build`), web (`tsc` + `vite build`), worker (`tsc`), db (`prisma generate`) |
| `npm run lint` | ESLint flat config across all workspaces |
| `npm run typecheck` | `tsc --noEmit` in every workspace (includes `db/prisma7.config.ts`) |
| `npm test` | Jest unit tests (API), Vitest unit tests (web, worker), node:test invariants (db) |
| `npm run dev` / `dev:web` / `dev:api` / `dev:worker` | Local development processes |
| `npm run db:up` / `npm run db:down` | Start or stop the local PostgreSQL 16 container |
| `npm run db:generate` | Generate the Prisma client into `db/generated/prisma` (gitignored) |
| `npm run db:migrate` | Apply hand-written SQL migrations with `prisma migrate deploy` (owner credential) |
| `npm run db:migrate:status` | Show applied/pending migrations |
| `npm run db:verify` | Assert migrated tables, triggers, functions, grants, RLS, roles and seed data |
| `npm run db:provision-roles` | Create/rotate the five runtime login roles (one role membership each) |
| `npm run db:verify-roles` | Verify login role attributes, memberships and (with `SEER_VERIFY_LOGIN_CONNECTIONS=1`) real connections |
| `npm run db:check-pg16` | Full local PostgreSQL 16 database check on fresh containers (migrations, parity, roles, fail-on-error) |

## Database: Prisma, migrations and roles

The database lane lives in the `db/` workspace (**Prisma 7.10.1** pinned). `db/prisma/schema.prisma` describes the tables for the generated Prisma client; the DDL that Prisma's schema language cannot express (composite ownership foreign keys, deferred constraints, partial/`NULLS NOT DISTINCT`/expression indexes, check constraints, triggers, RLS policies, role grants, erasure functions) is applied by four hand-written SQL migrations under `db/prisma/migrations/` extracted from the canonical `schema/seer-v0.2.sql`:

1. `20261228000001_core_tables` — 27 tables, constraints, indexes and composite/deferred foreign keys
2. `20261228000002_reference_data` — 10 currencies, 50 registered audit event types, 7 audit metadata keys
3. `20261228000003_triggers` — trigger functions and triggers (`SE001`–`SE136`)
4. `20261228000004_roles_rls` — five `NOLOGIN` roles, grants, `seed_builtin_categories`, `erase_user_data`, RLS policies

Use **`prisma migrate deploy`** (wrapper: `npm run db:migrate`) with the migration/owner credential. `prisma migrate dev` is not supported because its shadow database lives in the same cluster and the roles migration executes cluster-wide `CREATE ROLE`. Never edit an applied migration. Full rationale, the add-a-migration workflow and parity details are in [docs/records/15-Database-Migrations-and-CI.md](docs/records/15-Database-Migrations-and-CI.md).

```sh
cp .env.example .env          # local-only placeholders; .env is gitignored
npm run db:up                 # local PostgreSQL 16 on 127.0.0.1:5432
npm run db:migrate            # owner credential: applies the four SQL migrations
npm run db:verify             # schema/grants/RLS/seed checks on the migrated database
npm run db:provision-roles    # runtime logins: seer_app_user, seer_app_auth, seer_lifecycle_worker, seer_eraser, seer_audit_maintenance
SEER_VERIFY_LOGIN_CONNECTIONS=1 npm run db:verify-roles
```

**Runtime login credentials.** The migration/owner credential (`DATABASE_URL`) is only for migrations and provisioning. Each runtime login is a `LOGIN NOINHERIT` role with no superuser/createdb/createrole/replication/bypassrls attributes and is a member of **exactly one** `NOLOGIN` role (`app_user`, `app_auth`, `lifecycle_worker`, `eraser`, `audit_maintenance`), granted `WITH INHERIT FALSE, SET TRUE, ADMIN FALSE`:

| Login role | Member of | Password env var (never committed) |
|---|---|---|
| `seer_app_user` | `app_user` | `SEER_APP_USER_PASSWORD` |
| `seer_app_auth` | `app_auth` | `SEER_APP_AUTH_PASSWORD` |
| `seer_lifecycle_worker` | `lifecycle_worker` | `SEER_LIFECYCLE_WORKER_PASSWORD` |
| `seer_eraser` | `eraser` | `SEER_ERASER_PASSWORD` |
| `seer_audit_maintenance` | `audit_maintenance` | `SEER_AUDIT_MAINTENANCE_PASSWORD` |

`db/scripts/provision-login-roles.mjs` reads passwords from the environment (or generates them once with `--generate`), revokes any other membership, and is idempotent. The running application connects with the per-role URLs in `.env.example` and must `SET LOCAL ROLE` explicitly; before `SET ROLE` a login has no table privileges and it cannot assume any other runtime role. In production, store the passwords and owner URL in the host secret manager and run the same script.

## Schema and validation

- `schema/seer-v0.2.sql` — canonical schema; 136 trigger SQLSTATEs (`SE001`–`SE136`).
- `schema/tests/run.js` — 187 schema assertions (75 accepted flows, 112 expected rejections).
- `schema/tests/concurrency.js` — 16 multi-session checks on PostgreSQL 16.
- `schema/tests/run-pg16-docker.sh` — runs both suites in fresh `postgres:16` containers.
- `schema/tests/test-output*.txt` — saved results: 187/187 on PGlite and PostgreSQL 16.16; 16/16 concurrency on PostgreSQL 16.16.

These are schema validation tests, not application tests. Both suites load `schema/seer-v0.2.sql` into an **empty** database, and the role names are cluster-wide, so each suite needs its own fresh container/cluster:

```sh
# PGlite (from schema/; install dependencies first with: npm ci)
cd schema && npm test

# PostgreSQL 16 via Docker, fresh container per suite: 187/187 and 16/16
schema/tests/run-pg16-docker.sh all

# Migrations lane on fresh PostgreSQL 16 containers: migrate deploy, schema verify,
# canonical parity, role provisioning/verification, fail-on-error check
npm run db:check-pg16
```

## CI

`.github/workflows/ci.yml` runs on **push to `main`** and **`workflow_dispatch`** only (no `pull_request` trigger), with `concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: true }` and `permissions: { contents: read }`:

| Job | What it proves |
|---|---|
| `static` | `npm ci`, lint, typecheck, build (incl. `prisma generate`), unit tests |
| `schema-suite` | 187 assertions on a fresh `postgres:16` service (`DATABASE_URL=... npm run test:pg`, must log `RESULT passed=187 failed=0`) |
| `concurrency-suite` | 16 multi-session checks on a separate fresh `postgres:16` service (`npm run test:concurrency`, must log `RESULT passed=16 failed=0`) |
| `migrations` | `prisma migrate deploy` on an empty `postgres:16` service, `db:verify`, catalog+seed parity against a second fresh cluster loaded with `schema/seer-v0.2.sql`, runtime role provisioning + verification, negative non-empty-database check |
| `scans` | `npm audit --omit=dev --audit-level=high` (root + schema), `npm audit --audit-level=high`, OSV-Scanner 2.8.1 over both lockfiles, gitleaks 8.30.1 (history + tree), Semgrep 1.190.0 custom rules for forbidden Prisma raw calls and unsafe SQL role/user-context concatenation |

Actions (checkout, setup-node, setup-python) are pinned by commit SHA, `postgres:16` by digest (`postgres:16@sha256:8c56…`), Node from `.nvmrc` (26.15.1), scanner binaries by version + SHA-256, and Semgrep by pinned PyPI version (1.190.0) in a Python 3.12 venv. Scanner configuration: `.gitleaks.toml`, `osv-scanner.toml` (four dev-only medium advisories with a 2027-03-31 expiry), `semgrep/prisma-security.yml` with fixtures in `semgrep/tests/fixtures/`. See [docs/records/15-Database-Migrations-and-CI.md](docs/records/15-Database-Migrations-and-CI.md) for details.

## Documents

Documents are grouped under `docs/planning/`, `docs/compliance/` and `docs/records/`; see [docs/README.md](docs/README.md) for the organized index, reading order and conventions.

| # | Document | Status | Purpose |
|---|---|---|---|
| 01 | [docs/planning/01-PRD.md](docs/planning/01-PRD.md) | Accepted V0.2 | Product requirements, rules and acceptance criteria |
| 02 | [docs/planning/02-Domain-Model.md](docs/planning/02-Domain-Model.md) | Accepted V0.2 | Entities, lifecycle and invariants |
| 03 | [docs/planning/03-System-Architecture.md](docs/planning/03-System-Architecture.md) | Accepted V0.2 | Architecture, roles, rate limits and deployment model |
| 04 | [docs/planning/04-Database-Design.md](docs/planning/04-Database-Design.md) | Accepted V0.2 | Database design with Appendix A equal to the canonical schema |
| 05 | [docs/planning/05-ADRs.md](docs/planning/05-ADRs.md) | Accepted V0.2 | Architecture decision records 001–017 |
| 06 | [docs/planning/06-Implementation-Plan.md](docs/planning/06-Implementation-Plan.md) | Accepted V0.2 | Milestones, estimates and open gates |
| 07 | [docs/planning/07-API-Contract.md](docs/planning/07-API-Contract.md) | Accepted V0.2 | API contract with embedded OpenAPI 3.1.0 definition |
| 08 | [docs/planning/08-Security-and-Testing-Strategy.md](docs/planning/08-Security-and-Testing-Strategy.md) | V0.2 plan | Threats, test matrix, CI gates and decisions D1/D2 |
| 09 | [docs/compliance/09-Threat-Model.md](docs/compliance/09-Threat-Model.md) | M0 draft — owner/legal review | Threat model (TM-01–TM-28) with controls, residual risk and test references |
| 10 | [docs/compliance/10-Data-Map-and-Retention.md](docs/compliance/10-Data-Map-and-Retention.md) | M0 draft — owner/legal review | Data map, retention schedule, processors/regions and erasure protocol summary |
| 11 | [docs/compliance/11-DPMP-Records.md](docs/compliance/11-DPMP-Records.md) | M0 draft — owner/legal review | DPMP baseline: ROPA, complaints channel, breach runbook, review calendar, DPO assessment |
| 12 | [docs/compliance/12-Privacy-Notice-Draft-v0.1.md](docs/compliance/12-Privacy-Notice-Draft-v0.1.md) | M0 draft — owner/legal review | Draft v0.1 privacy notice and privacy contact channel proposal |
| 13 | [docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md](docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md) | M0 draft — owner/legal review | Processor agreement checklist, s.26 transfer instrument analysis and Gazette verification |
| 14 | [docs/records/14-Hosting-Decision.md](docs/records/14-Hosting-Decision.md) | M0 decision recorded; provisioning pending | ADR-017 hosting decision: Render Free + Render Cron + Neon Launch + AWS S3 Object Lock |
| 15 | [docs/records/15-Database-Migrations-and-CI.md](docs/records/15-Database-Migrations-and-CI.md) | M0 implementation record | Prisma + SQL migrations, role provisioning, local PostgreSQL 16 checks and CI jobs/scanners |
| 16 | [docs/records/16-M0-Status-and-Evidence.md](docs/records/16-M0-Status-and-Evidence.md) | M0 status board | Per-item M0 status, CI run evidence, open items and deferrals |

## Current status

- Planning set is complete. M0 scaffold exists (web, API, worker and db workspaces and tooling); no product features yet.
- Schema harness is green locally on PGlite and PostgreSQL 16.16.
- Database lane is implemented: Prisma 7.10.1 workspace, four hand-written SQL migrations reproducing the canonical schema, runtime login provisioning/verification scripts, and local PostgreSQL 16 checks (migrations, parity, roles, fail-on-error).
- CI workflow (`.github/workflows/ci.yml`) and scanner configuration exist: static checks, both schema suites on separate fresh `postgres:16` services, migrations + parity + role provisioning on fresh `postgres:16` services, and dependency/secret/Semgrep scans.
- CI is green on `main` at `427792e`: runs [52305683696](https://github.com/Hirushikanth/Seer/actions/runs/52305683696) (push) and [52305960174](https://github.com/Hirushikanth/Seer/actions/runs/52305960174) (dispatch) — 187/187 schema assertions, 16/16 concurrency, migrations/parity/roles, scans. M0 per-item status and evidence: [docs/records/16-M0-Status-and-Evidence.md](docs/records/16-M0-Status-and-Evidence.md).
- Planning decisions resolved 28 December 2026: **D1** revised to a limited built-in password check (reject passwords containing the username or a small built-in list of obvious common passwords; no large/downloaded blocklist); **D2** accepted — per-username recovery-code block dropped, only the per-address limit remains. See `docs/planning/08-Security-and-Testing-Strategy.md` section 10.
- Hosting decision recorded 28 December 2026: Render Free web + Render Cron + Neon Launch (PostgreSQL 16, Singapore) + AWS S3 Object Lock 35 days (`docs/records/14-Hosting-Decision.md`); accounts, provisioning and the first restore drill are still pending.
- M0 privacy/security baseline drafts exist in `docs/compliance/09-Threat-Model.md`–`docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md` for owner-led legal review.
- Remaining release gates for M0: provider accounts + provisioning (Render, Neon Launch, AWS S3 Object Lock), WORM bucket, first restore drill, and owner-led legal/privacy review. Later gates: Argon2id benchmark on chosen host (M1) and application-level race/isolation tests as those code paths are built.
