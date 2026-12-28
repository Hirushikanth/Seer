# Seer — M0 Status and Evidence Register

**Date:** 28 December 2026 · **Baseline:** V0.2 · **Status:** M0 engineering lanes and privacy drafts complete; **M0 not signed off** — hosting provisioning, WORM bucket and the first restore drill remain owner-gated, and the legal/privacy drafts await owner-led legal review.

This record maps each M0 item in `docs/planning/06-Implementation-Plan.md` to its current state and evidence. Evidence kinds are labelled: **local** (run on this machine), **automated** (GitHub Actions CI on `main`), **draft** (document for owner/legal review), **owner decision** (recorded, not yet provisioned).

## 1. Commits on `main`

| Commit | Purpose | Signature |
|---|---|---|
| `de509f47` | Baseline V0.2 planning docs and schema harness | SSH signed — verified by git + GitHub API |
| `780c145` | Scaffold web, API and worker workspaces + tooling | SSH signed — verified |
| `71f2acf` | M0 privacy baseline drafts (docs 09–13) and hosting decision (docs 14) + README index | SSH signed — verified |
| `427792e` | Prisma + hand-written SQL migrations, role provisioning, PostgreSQL 16 CI and scans; docs 15 | SSH signed — verified |

## 2. M0 evidence register

| M0 item (`docs/planning/06-Implementation-Plan.md`) | Status | Evidence kind | Evidence |
|---|---|---|---|
| Create repository, web app (React/Vite/TS/Tailwind/TanStack Query), NestJS API and worker in one codebase | **Done** | local + git | Commit `780c145`; npm workspaces `apps/web`, `apps/api`, `apps/worker`, `db`; Node 26.15.1 pinned; lint/typecheck/build green; unit tests 6 (API Jest 2/2, web Vitest 2/2, worker Vitest 2/2); API/worker/web runtime smoke checks |
| Local PostgreSQL 16, Prisma and hand-written SQL migrations for Appendix A schema (roles/triggers/RLS/composite+deferred constraints in SQL) | **Done** | local + automated | Commit `427792e`; Prisma 7.10.1; four SQL migrations under `db/prisma/migrations/`; `npm run db:check-pg16` on fresh `postgres:16` containers: migrations 4/4, schema verify OK (27 tables, 24 forced-RLS, 21 policies, 17 triggers, 20 functions, 5 roles, seeds 10 currencies / 50 audit event types / 7 metadata keys), catalog+seed parity OK vs `schema/seer-v0.2.sql`, negative migrate fails cleanly; details in `docs/records/15-Database-Migrations-and-CI.md` |
| CI with pinned `postgres:16` + Node/PostgreSQL/Prisma versions; schema load on empty DB fails on error; single-connection and concurrency suites on separate fresh clusters | **Done** | automated | `.github/workflows/ci.yml` (no `pull_request` trigger; push to `main` + `workflow_dispatch`); pinned actions by SHA, `postgres:16@sha256:8c56…` (16.16), Node from `.nvmrc` (26.15.1), Prisma 7.10.1; CI run `52305683696` (push) and `52305960174` (dispatch) on `427792e`: all 5 jobs success |
| Run the 187 assertions in `schema/tests/run.js` on PostgreSQL 16 in CI | **Done** | automated | `schema-suite` job log: `RESULT passed=187 failed=0` (75 accepted, 112 expected rejections) on fresh `postgres:16` service |
| Run the 16-check concurrency suite in CI on a fresh PostgreSQL 16 cluster; extend with application-level races as Posting Engine/worker are built | **Done for M0; extensions deferred** | automated | `concurrency-suite` job log: `RESULT passed=16 failed=0` on separate fresh `postgres:16` service. Application-level race extensions (linked refunds, reversals, device reset, erasure claim, purge vs acknowledgement) are explicitly deferred to M2/M6 when those code paths exist |
| Keep isolation tests green in CI and extend for the API (missing context, pooled connection, `app_auth` grants, `eraser` execute, role escalation) | **Done for M0; API extensions deferred** | automated | Current coverage (`run.js` role checks, `concurrency.js` checks 15–16) runs green in CI. API-level isolation tests (ISO-01..06) are deferred to M1/M2 when authenticated routes exist |
| Production login credentials: each login a member of exactly one NOLOGIN role (`app_user`, `app_auth`, `lifecycle_worker`, `eraser`, `audit_maintenance`); migrations use a separate owner credential | **Script + local verification done; production credentials not yet created** | local | `db/scripts/provision-login-roles.mjs` + `verify-login-roles.mjs`; local PG16 16.16 verify: 5 login roles (`seer_*`), each member of exactly one NOLOGIN role, no elevated attributes, `SET ROLE` only to its own role, no pre-SET privileges; CI migrations job runs the same provisioning + connection check. Creating real credentials is part of hosting provisioning |
| Configure linting, unit/integration test runners, dependency scanning and secret scanning | **Done** | local + automated | ESLint flat config; Jest (API), Vitest (web/worker), node:test (db); CI `scans` job: `npm audit --omit=dev --audit-level=high` 0 vulnerabilities (root + schema), `npm audit --audit-level=high` exit 0, OSV-Scanner 2.8.1 no issues, gitleaks 8.30.1 no leaks (history + tree), Semgrep 1.190.0 4 custom rules 0 findings on `apps db` and fixtures proving 4 rules fire. Residual: 18 moderate dev-only Jest glob/minimatch advisories; 4 dev-only medium OSV findings ignored until 2027-03-31 (`osv-scanner.toml`). Integration test runner (Testcontainers) will be wired when application services exist |
| Confirm hosting under ADR-017 (free tier where qualifies; commercial use, region, backups/PITR, Object Lock) | **Partial — decision recorded; accounts/provisioning/terms open** | owner decision | `docs/records/14-Hosting-Decision.md`: Render Free web + Render Cron ($1/mo min) + Neon Launch PG16 `aws-ap-southeast-1` (7-day history + 30-day daily snapshots) + AWS S3 Object Lock Compliance 35d `ap-southeast-1`; ≈US$17–29/mo; rejected alternatives recorded (incl. Tally's $0 Vercel Hobby + Render Free + Neon Free stack). Accounts not yet created; open pre-production items in docs/records/14-Hosting-Decision.md §2 |
| Enable encrypted daily backups (30 days) + PITR (7 days, RPO ≤ 15 min) + erasure journal bucket (35-day Object Lock); run first backup/PITR restore drill into isolated instance | **Pending — owner-gated** | — | Blocked on Render/Neon/AWS accounts and provisioning; checklist in `docs/records/14-Hosting-Decision.md` §5; no evidence yet |
| Threat model + data map and retention schedule (PRD section 13) | **Draft complete — owner/legal review pending** | draft | `docs/compliance/09-Threat-Model.md` (TM-01–TM-28), `docs/compliance/10-Data-Map-and-Retention.md`; gaps recorded (incl. 35-day journal vs 30+7-day backup window) |
| Start DPMP: records of processing, complaints channel, breach runbook, annual review calendar, section 20 DPO assessment | **Draft complete — owner/legal review pending** | draft | `docs/compliance/11-DPMP-Records.md` (ROPA PA-01–PA-11, procedures, calendar, DPO assessment) |
| Processor agreements + section 26 instrument with transfer risk assessments, draft privacy notice + contact channel, confirm Gazette Extraordinary No. 2498/16 commencement dates | **Draft complete — owner/legal review pending** | draft | `docs/compliance/12-Privacy-Notice-Draft-v0.1.md`, `docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md`; Gazette 2498/16 verified 28 Dec 2026: published 22 Jul 2026, appoints 1 Jan 2027 for ss.2–3, Part I, Part III; Directives No. 1 of 2026 (18 Dec 2026) obligations noted as not yet reflected in V0.2 docs |

## 3. CI evidence (automated)

| Run | Trigger | Commit | Conclusion | Key log evidence |
|---|---|---|---|---|
| [52305683696](https://github.com/Hirushikanth/Seer/actions/runs/52305683696) | push to `main` | `427792e` | success — all 5 jobs | static: lint/typecheck/build/unit green, Prisma Client 7.10.1 generated; schema-suite: `RESULT passed=187 failed=0`; concurrency-suite: `RESULT passed=16 failed=0`; migrations: 4 migrations applied, `SCHEMA VERIFY OK`, `SCHEMA PARITY OK`, login-role verification, negative migrate `P3005`; scans: 0 prod vulnerabilities, OSV no issues, gitleaks no leaks, Semgrep 0 findings |
| [52305960174](https://github.com/Hirushikanth/Seer/actions/runs/52305960174) | `workflow_dispatch` on `main` | `427792e` | success — all 5 jobs | Same job conclusions as above; confirms manual dispatch works |

## 4. Open items and deferrals (visible, not passes)

**Owner-gated before M0 can be signed off (deliverable gate: CI green + first restore drill recorded):**
1. Create accounts: Render (account + payment method), Neon (Launch plan; PG16 project in `aws-ap-southeast-1`), AWS (MFA + budget alarm).
2. Provision Render web + cron, Neon Launch backups/PITR settings, S3 Object Lock bucket + scoped writer role per `docs/records/14-Hosting-Decision.md` §5.
3. Run and record the first backup/PITR + WORM restore drill (journal re-application, zero residual, RTO/RPO, counts, operator, date).

**Owner / legal review:**
4. Review `docs/compliance/09-Threat-Model.md`–`docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md` drafts; answer the open questions (controller identity, privacy contact, DPO decision, complaint handling path, retention arithmetic, lawful bases, translations, notice versioning).
5. Close `docs/records/14-Hosting-Decision.md` §2 open items before production data: Neon backup/snapshot residency and DPA/subprocessors; Render Free commercial-use permission and log region (or move to Starter $7); AWS S3 Singapore pricing confirmation; 35-day WORM journal vs 30+7-day backup window (37 days) resolution; Directives No. 1 of 2026 obligations.

**Deferred to later milestones (explicitly not M0 passes):**
6. Application-level concurrency races and API isolation tests — added with the API/Posting Engine/worker in M1, M2, M6.
7. Argon2id benchmark on Render Free 0.1 CPU (M1 gate; move to Starter if it fails).
8. Integration test runner (Testcontainers) wired when services exist.
9. Dev-only moderate npm advisories (Jest glob/minimatch chain) and four OSV medium ignores expiring 2027-03-31.

## 5. Anomalies / deviations to remember

- Prisma pinned to **7.10.1** (matched client pair; `prisma@8.0.1` had no published `@prisma/client@8.0.1` at the time). Root `overrides` pin `effect@3.22.1` and `mysql2@3.25.0` to clear high transitive advisories.
- `prisma migrate dev` is unsupported: its shadow DB shares the cluster and migration 4 runs cluster-wide `CREATE ROLE`. Supported path is `prisma migrate deploy` (`npm run db:migrate`) + `db/scripts/run-pg16-db-checks.sh`.
- The schema suites load `schema/seer-v0.2.sql` themselves into an empty DB and cannot run against an already-migrated DB; parity of the migrated schema/seeds with the canonical schema is verified by `db/scripts/compare-schema.mjs` (15 categories) and both suites run on separate fresh `postgres:16` services in CI.
- Local dev Docker container `seer-postgres` (compose, port 5432) was left running with migrations applied and runtime login roles provisioned; local `.env` exists (gitignored).
- Docker Desktop was restarted during the worker session after the Semgrep container attempt wedged the 4 GB VM; CI runs Semgrep from PyPI in a Python 3.12 venv instead.
