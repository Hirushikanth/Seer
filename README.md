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
├── docs/                   Accepted V0.2 planning set and security/testing plan
├── schema/                 Canonical PostgreSQL 16 schema and validation harness
├── archive/v0.1/           Superseded V0.1 planning documents
├── docker-compose.yml      Local PostgreSQL 16 dev service (127.0.0.1:5432)
├── .env.example            Local environment template (no secrets)
├── .nvmrc                  Node version (26.15.1)
├── tsconfig.base.json      Shared strict TypeScript settings
├── eslint.config.mjs       Shared ESLint flat config
└── package.json            npm workspaces root and scripts
```

## Development

Requirements: Node 26.15.1 (see `.nvmrc`) and npm 11. Docker is not needed for lint, typecheck, build or unit tests.

```sh
nvm use               # Node 26.15.1
npm install
npm run dev           # API on :3000 and web on :5173 (dev server proxies /api to the API)
npm run dev:worker    # worker placeholder logs one heartbeat and exits
```

| Script | Purpose |
|---|---|
| `npm run build` | Build all workspaces: API (`nest build`), web (`tsc` + `vite build`), worker (`tsc`) |
| `npm run lint` | ESLint flat config across all workspaces |
| `npm run typecheck` | `tsc --noEmit` in every workspace |
| `npm test` | Jest unit tests (API) and Vitest unit tests (web, worker) |
| `npm run dev` / `dev:web` / `dev:api` / `dev:worker` | Local development processes |
| `npm run db:up` / `npm run db:down` | Start or stop the local PostgreSQL 16 container |

Local database: `docker-compose.yml` runs `postgres:16` on `127.0.0.1:5432` with local-only credentials. The schema harness in `schema/` uses port 55432, so the two do not clash. Copy `.env.example` to `.env` for `DATABASE_URL` and `PORT`; `.env` is gitignored. Prisma and database migrations are not set up yet.

## Documents

| # | Document | Status | Purpose |
|---|---|---|---|
| 01 | [docs/01-PRD.md](docs/01-PRD.md) | Accepted V0.2 | Product requirements, rules and acceptance criteria |
| 02 | [docs/02-Domain-Model.md](docs/02-Domain-Model.md) | Accepted V0.2 | Entities, lifecycle and invariants |
| 03 | [docs/03-System-Architecture.md](docs/03-System-Architecture.md) | Accepted V0.2 | Architecture, roles, rate limits and deployment model |
| 04 | [docs/04-Database-Design.md](docs/04-Database-Design.md) | Accepted V0.2 | Database design with Appendix A equal to the canonical schema |
| 05 | [docs/05-ADRs.md](docs/05-ADRs.md) | Accepted V0.2 | Architecture decision records 001–017 |
| 06 | [docs/06-Implementation-Plan.md](docs/06-Implementation-Plan.md) | Accepted V0.2 | Milestones, estimates and open gates |
| 07 | [docs/07-API-Contract.md](docs/07-API-Contract.md) | Accepted V0.2 | API contract with embedded OpenAPI 3.1.0 definition |
| 08 | [docs/08-Security-and-Testing-Strategy.md](docs/08-Security-and-Testing-Strategy.md) | V0.2 plan | Threats, test matrix, CI gates and decisions D1/D2 |
| 09 | [docs/09-Threat-Model.md](docs/09-Threat-Model.md) | M0 draft — owner/legal review | Threat model (TM-01–TM-28) with controls, residual risk and test references |
| 10 | [docs/10-Data-Map-and-Retention.md](docs/10-Data-Map-and-Retention.md) | M0 draft — owner/legal review | Data map, retention schedule, processors/regions and erasure protocol summary |
| 11 | [docs/11-DPMP-Records.md](docs/11-DPMP-Records.md) | M0 draft — owner/legal review | DPMP baseline: ROPA, complaints channel, breach runbook, review calendar, DPO assessment |
| 12 | [docs/12-Privacy-Notice-Draft-v0.1.md](docs/12-Privacy-Notice-Draft-v0.1.md) | M0 draft — owner/legal review | Draft v0.1 privacy notice and privacy contact channel proposal |
| 13 | [docs/13-Processor-Agreements-and-Transfer-Assessment.md](docs/13-Processor-Agreements-and-Transfer-Assessment.md) | M0 draft — owner/legal review | Processor agreement checklist, s.26 transfer instrument analysis and Gazette verification |
| 14 | [docs/14-Hosting-Decision.md](docs/14-Hosting-Decision.md) | M0 decision recorded; provisioning pending | ADR-017 hosting decision: Render Free + Render Cron + Neon Launch + AWS S3 Object Lock |

## Schema and validation

- `schema/seer-v0.2.sql` — canonical schema; 136 trigger SQLSTATEs (`SE001`–`SE136`).
- `schema/tests/run.js` — 187 schema assertions (75 accepted flows, 112 expected rejections).
- `schema/tests/concurrency.js` — 16 multi-session checks on PostgreSQL 16.
- `schema/tests/run-pg16-docker.sh` — runs both suites in fresh `postgres:16` containers.
- `schema/tests/test-output*.txt` — saved results: 187/187 on PGlite and PostgreSQL 16.16; 16/16 concurrency on PostgreSQL 16.16.

These are schema validation tests, not application tests.

```sh
# PGlite (from schema/; install dependencies first with: npm ci)
cd schema && npm test

# PostgreSQL 16 via Docker, fresh container per suite
schema/tests/run-pg16-docker.sh all
```

## Current status

- Planning set is complete. M0 scaffold exists (web, API, worker workspaces and tooling); no product features yet.
- Schema harness is green locally on PGlite and PostgreSQL 16.16.
- Planning decisions resolved 28 December 2026: **D1** revised to a limited built-in password check (reject passwords containing the username or a small built-in list of obvious common passwords; no large/downloaded blocklist); **D2** accepted — per-username recovery-code block dropped, only the per-address limit remains. See `docs/08-Security-and-Testing-Strategy.md` section 10.
- Hosting decision recorded 28 December 2026: Render Free web + Render Cron + Neon Launch (PostgreSQL 16, Singapore) + AWS S3 Object Lock 35 days (`docs/14-Hosting-Decision.md`); accounts, provisioning and the first restore drill are still pending.
- M0 privacy/security baseline drafts exist in `docs/09`–`docs/13` for owner-led legal review.
- Remaining release gates: PostgreSQL 16 CI, provider provisioning and WORM bucket, restore drill, Argon2id benchmark on chosen host, and owner-led legal/privacy review.
