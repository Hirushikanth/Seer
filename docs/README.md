# Seer Documentation

Documentation for **Seer** (planning baseline V0.2), organized by category and status. The root [README](../README.md) summarizes the project; this page is the index for `docs/`.

## Reading order

1. **Planning baseline** — start with [01 PRD](planning/01-PRD.md), then domain model and architecture ([02](planning/02-Domain-Model.md), [03](planning/03-System-Architecture.md)), database design ([04](planning/04-Database-Design.md)), decisions ([05](planning/05-ADRs.md)), implementation plan ([06](planning/06-Implementation-Plan.md)), API contract ([07](planning/07-API-Contract.md)) and security/testing strategy ([08](planning/08-Security-and-Testing-Strategy.md)).
2. **Security, privacy & compliance** — draft baseline for owner and legal review ([09](compliance/09-Threat-Model.md)–[13](compliance/13-Processor-Agreements-and-Transfer-Assessment.md)).
3. **Decisions & records** — hosting decision and current M0–M6 records ([14](records/14-Hosting-Decision.md)–[22](records/22-M6-Status-and-Evidence.md)).
4. **Operations runbooks** — first-response procedures and alert specifications ([runbooks/README.md](runbooks/README.md)).

## Planning baseline (`planning/`)

Accepted V0.2 planning set (documents 01–08).

| # | Document | Status | Purpose |
|---|---|---|---|
| 01 | [planning/01-PRD.md](planning/01-PRD.md) | Accepted V0.2 | Product requirements, rules and acceptance criteria |
| 02 | [planning/02-Domain-Model.md](planning/02-Domain-Model.md) | Accepted V0.2 | Entities, lifecycle and invariants |
| 03 | [planning/03-System-Architecture.md](planning/03-System-Architecture.md) | Accepted V0.2 | Architecture, roles, rate limits and deployment model |
| 04 | [planning/04-Database-Design.md](planning/04-Database-Design.md) | Accepted V0.2 | Database design with Appendix A equal to the canonical schema |
| 05 | [planning/05-ADRs.md](planning/05-ADRs.md) | Accepted V0.2 (plus ADR-018, M6) | Architecture decision records 001–018 |
| 06 | [planning/06-Implementation-Plan.md](planning/06-Implementation-Plan.md) | Accepted V0.2 | Milestones, estimates and open gates |
| 07 | [planning/07-API-Contract.md](planning/07-API-Contract.md) | Accepted V0.2 | API contract with embedded OpenAPI 3.1.0 definition |
| 08 | [planning/08-Security-and-Testing-Strategy.md](planning/08-Security-and-Testing-Strategy.md) | V0.2 plan | Threats, test matrix, CI gates and decisions D1/D2 |

## Security, privacy & compliance (`compliance/`)

M0 security, privacy and compliance baseline drafts — **for owner/legal review, not legal advice** (documents 09–13).

| # | Document | Status | Purpose |
|---|---|---|---|
| 09 | [compliance/09-Threat-Model.md](compliance/09-Threat-Model.md) | M0 draft — owner/legal review | Threat model (TM-01–TM-28) with controls, residual risk and test references |
| 10 | [compliance/10-Data-Map-and-Retention.md](compliance/10-Data-Map-and-Retention.md) | M0 draft — owner/legal review | Data map, retention schedule, processors/regions and erasure protocol summary |
| 11 | [compliance/11-DPMP-Records.md](compliance/11-DPMP-Records.md) | M0 draft — owner/legal review | DPMP baseline: ROPA, complaints channel, breach runbook, review calendar, DPO assessment |
| 12 | [compliance/12-Privacy-Notice-Draft-v0.1.md](compliance/12-Privacy-Notice-Draft-v0.1.md) | M0 draft — owner/legal review | Draft v0.1 privacy notice and privacy contact channel proposal |
| 13 | [compliance/13-Processor-Agreements-and-Transfer-Assessment.md](compliance/13-Processor-Agreements-and-Transfer-Assessment.md) | M0 draft — owner/legal review | Processor agreement checklist, s.26 transfer instrument analysis and Gazette verification |

## Decisions & records (`records/`)

Decisions, implementation and status records (documents 14–16).

| # | Document | Status | Purpose |
|---|---|---|---|
| 14 | [records/14-Hosting-Decision.md](records/14-Hosting-Decision.md) | M0 decision recorded; provisioning pending | ADR-017 hosting decision: Render Free + Render Cron + Neon Launch + AWS S3 Object Lock |
| 15 | [records/15-Database-Migrations-and-CI.md](records/15-Database-Migrations-and-CI.md) | M0 implementation record | Prisma + SQL migrations, role provisioning, local PostgreSQL 16 checks and CI jobs/scanners |
| 16 | [records/16-M0-Status-and-Evidence.md](records/16-M0-Status-and-Evidence.md) | M0 status board | Per-item M0 status, CI run evidence, open items and deferrals |
| 17 | [records/17-M1-Status-and-Evidence.md](records/17-M1-Status-and-Evidence.md) | M1 status board | Per-item M1 status, local test evidence, recorded decisions, deferrals and the verification-found sign-in defect fix |
| 18 | [records/18-M2-Status-and-Evidence.md](records/18-M2-Status-and-Evidence.md) | M2 status board | Per-item M2 status, 37 verification rulings, recorded decisions, deferrals and the merge-phase cross-suite contamination fix |
| 19 | [records/19-M3-Status-and-Evidence.md](records/19-M3-Status-and-Evidence.md) | M3 status board | Per-item M3 status incl. owner-scoped auth screens, 30 verification rulings, the CSP report-uri amendment, restart reconciliation and the post-M2 re-estimation ruling |
| 20 | [records/20-M4-Status-and-Evidence.md](records/20-M4-Status-and-Evidence.md) | M4 status board (local evidence; CI run pending push gate) | Per-item M4 status, the owner-approved schema amendment + BYPASSRLS ruling, provider/fetch-job design, 15 verification rulings and the M5 deferral split |
| 21 | [records/21-M5-Status-and-Evidence.md](records/21-M5-Status-and-Evidence.md) | M5 status board (local evidence; CI run pending push gate) | Per-item M5 status incl. the owner-approved contract amendment, the D1/D2 defects caught by independent verification and fixed with regression guards, 12 rulings and the M7 deferral split |
| 22 | [records/22-M6-Status-and-Evidence.md](records/22-M6-Status-and-Evidence.md) | M6 status board (local evidence; CI run pending push gate) | Per-item M6 status incl. the three owner gates (JournalStore, runbooks, logical drill), the erasure pipeline evidence + restore-drill output, the D1/D2 defects fixed with regression tests, 12 rulings and the hosting-time deferral split |

## Operations runbooks (`runbooks/`)

M6 operational procedures and alert specifications (architecture §9.4; ADR-018). Alert-delivery wiring is deferred to hosting — until a sink exists, the detection column is run manually from `job_runs`, `erasure_jobs`, `audit_events`, the rate-limit tables and provider dashboards. See [runbooks/README.md](runbooks/README.md) for the index, deferral note, alert coverage matrix and operator-access rules.

| Document | Purpose |
|---|---|
| [runbooks/README.md](runbooks/README.md) | Index, monitoring deferral note, alert coverage matrix, severity/escalation and shared SQL patterns |
| [runbooks/erasure.md](runbooks/erasure.md) | Erasure state machine, stuck/retrying job triage, journal read-back and restore reconciliation |
| [runbooks/worker-jobs.md](runbooks/worker-jobs.md) | Advisory locks, `run_key`, heartbeat/`FAILED` marking, rate-fetch triage, lost worker/role credential and slow-provider timeout note |
| [runbooks/backup-restore.md](runbooks/backup-restore.md) | Backup/PITR expectations, M6 local logical-restore drill, M7 full PITR gate and restore promotion rules |
| [runbooks/auth-security.md](runbooks/auth-security.md) | Auth 429/failure spikes, token/session incident procedure and break-glass access |
| [runbooks/availability.md](runbooks/availability.md) | 5xx/latency and database saturation |
| [runbooks/breach-notification.md](runbooks/breach-notification.md) | PDPA section 23 breach triage, Authority notification and in-app/public notice |

## Conventions

- **Stable numbering.** Numbered documents keep their two-digit numbers and filenames in every folder and are never renumbered; a move changes only the folder.
- **References.** Prose and code-comment references use repository-root-relative paths (for example `docs/planning/06-Implementation-Plan.md`); links in Markdown are relative to the file that contains them.
- **Status labels.** Planning documents are accepted; compliance documents are drafts labelled for owner/legal review until the owner signs off; records capture decisions, implementation details and status and do not by themselves change the V0.2 planning baseline.
- **Archive.** Superseded V0.1 planning documents live outside `docs/` in [`../archive/v0.1/`](../archive/v0.1/) and are kept for history only.
