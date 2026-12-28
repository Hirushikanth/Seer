# Seer

Personal finance and double-entry bookkeeping application. Planning baseline: **V0.2**, 27 December 2026.

The project folder keeps its original working name (`IRONVEIL`); the product is called **Seer** in all current documents. V0.1 documents are retained only as an archive.

## Layout

```
.
├── README.md               This index
├── docs/                   Accepted V0.2 planning set and security/testing plan
├── schema/                 Canonical PostgreSQL 16 schema and validation harness
└── archive/v0.1/           Superseded V0.1 planning documents
```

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

- Planning set is complete. No application or application-test code exists yet.
- Schema harness is green locally on PGlite and PostgreSQL 16.16.
- Planning decisions resolved 28 December 2026: **D1** revised to a limited built-in password check (reject passwords containing the username or a small built-in list of obvious common passwords; no large/downloaded blocklist); **D2** accepted — per-username recovery-code block dropped, only the per-address limit remains. See `docs/08-Security-and-Testing-Strategy.md` section 10.
- Remaining release gates: git repository and PostgreSQL 16 CI, hosting/provider selection, WORM journal and restore drills, Argon2id benchmark on chosen host, and owner-led legal/privacy review.
