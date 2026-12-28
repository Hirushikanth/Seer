# Seer Documentation

Documentation for **Seer** (planning baseline V0.2), organized by category and status. The root [README](../README.md) summarizes the project; this page is the index for `docs/`.

## Reading order

1. **Planning baseline** — start with [01 PRD](planning/01-PRD.md), then domain model and architecture ([02](planning/02-Domain-Model.md), [03](planning/03-System-Architecture.md)), database design ([04](planning/04-Database-Design.md)), decisions ([05](planning/05-ADRs.md)), implementation plan ([06](planning/06-Implementation-Plan.md)), API contract ([07](planning/07-API-Contract.md)) and security/testing strategy ([08](planning/08-Security-and-Testing-Strategy.md)).
2. **Security, privacy & compliance** — draft baseline for owner and legal review ([09](compliance/09-Threat-Model.md)–[13](compliance/13-Processor-Agreements-and-Transfer-Assessment.md)).
3. **Decisions & records** — hosting decision and current M0–M5 records ([14](records/14-Hosting-Decision.md)–[21](records/21-M5-Status-and-Evidence.md)).

## Planning baseline (`planning/`)

Accepted V0.2 planning set (documents 01–08).

| # | Document | Status | Purpose |
|---|---|---|---|
| 01 | [planning/01-PRD.md](planning/01-PRD.md) | Accepted V0.2 | Product requirements, rules and acceptance criteria |
| 02 | [planning/02-Domain-Model.md](planning/02-Domain-Model.md) | Accepted V0.2 | Entities, lifecycle and invariants |
| 03 | [planning/03-System-Architecture.md](planning/03-System-Architecture.md) | Accepted V0.2 | Architecture, roles, rate limits and deployment model |
| 04 | [planning/04-Database-Design.md](planning/04-Database-Design.md) | Accepted V0.2 | Database design with Appendix A equal to the canonical schema |
| 05 | [planning/05-ADRs.md](planning/05-ADRs.md) | Accepted V0.2 | Architecture decision records 001–017 |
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

## Conventions

- **Stable numbering.** Numbered documents keep their two-digit numbers and filenames in every folder and are never renumbered; a move changes only the folder.
- **References.** Prose and code-comment references use repository-root-relative paths (for example `docs/planning/06-Implementation-Plan.md`); links in Markdown are relative to the file that contains them.
- **Status labels.** Planning documents are accepted; compliance documents are drafts labelled for owner/legal review until the owner signs off; records capture decisions, implementation details and status and do not by themselves change the V0.2 planning baseline.
- **Archive.** Superseded V0.1 planning documents live outside `docs/` in [`../archive/v0.1/`](../archive/v0.1/) and are kept for history only.
