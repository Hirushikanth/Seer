# Seer — Operations Runbooks

**Status:** M6 (29 December 2026) · **Baseline:** V0.2 · **Applies to:** local/pre-production M6 systems and the planned Singapore hosting (ADR-015 as amended by ADR-017)

These runbooks are the first-response procedures for the alerts in `docs/planning/03-System-Architecture.md` §9.4 and the operational items in `docs/planning/06-Implementation-Plan.md` M6. They are written to be usable **today**, before any alerting sink exists, and remain the authoritative procedures after hosting.

## 1. Runbook index

| Runbook | Covers | Alerts specified |
|---|---|---|
| [erasure.md](erasure.md) | Erasure state machine, stuck/retrying jobs, journal read-back, restore reconciliation | Stuck erasure jobs (`JOURNAL_PENDING`/`JOURNALED` > 1 h, `DB_ERASED` > 6 h), erasure retry spike |
| [worker-jobs.md](worker-jobs.md) | Worker jobs, advisory locks, `run_key`, heartbeat `FAILED` marking, rate-fetch triage, lost worker/role credential, slow-provider idle-in-transaction note | Two consecutive job failures |
| [backup-restore.md](backup-restore.md) | Hosted backup/PITR expectations, local logical-restore drill (M6), full PITR drill gate (M7), restore promotion rules | Backup or PITR failure, missed daily copy |
| [auth-security.md](auth-security.md) | Auth 429/failure spikes, token/session incident, break-glass access | Auth failures / 429 spikes, token/session incident, break-glass access |
| [availability.md](availability.md) | 5xx/latency and database connection saturation | 5xx > 1% for 5 minutes or p95 > 2 s, database saturation |
| [breach-notification.md](breach-notification.md) | PDPA section 23 breach triage, Authority notification, in-app/public notice | Breach notification |

Normative sources: architecture §8 (erasure protocol and restore reconciliation) and §9 (operations); PRD §13 (privacy duties, closing a profile) and §14 (non-functional requirements); ADR-011, ADR-014, ADR-015, ADR-017 and ADR-018 (`docs/planning/05-ADRs.md`); DPMP breach runbook §6 (`docs/compliance/11-DPMP-Records.md`); threat model (`docs/compliance/09-Threat-Model.md`).

## 2. Monitoring and alert delivery deferral (recorded M6 decision)

**Alert delivery wiring (PagerDuty, email, webhook or any other sink) is deferred to hosting** — an owner-approved M6 gate decision recorded in ADR-018 and the M6 record. No production personal data exists before hosting, and no alerting provider is provisioned at M6.

Until a sink exists:

- The **alert specifications in these runbooks are the contract**: each alert has a trigger/threshold, a detection query or provider signal, a first response, an escalation path and a resolution/verification check. Wiring a sink later only automates the detection column; it does not change the procedures.
- **Detection today is manual**, from the database service tables and provider dashboards:
  - `job_runs` (`status`, `attempts`, `heartbeat_at`, `last_error`) for job health, stuck runs and failures;
  - `erasure_jobs` (`state`, state-entry timestamps, `attempts`, `last_error`) for stuck/retrying erasure;
  - `audit_events` for `ops.job.failure`, `ops.break_glass.access`, `privacy.erasure.complete` and auth failure/rate-limit signals (readable only through the break-glass procedure);
  - `auth_rate_limits`, `sign_in_attempt_buckets`, `recovery_code_attempts` for auth abuse signals (hashed keys only);
  - provider dashboards (HTTP status/latency, database connections/CPU, backup/PITR status, bucket status) once hosted.
- A runbook step that reads "alert fires" means "a scheduled check (or the operator at the next review) finds the condition". At hosting, each alert specification maps one-to-one onto a configured alert; an owner-approved change to a threshold belongs here and in the M6+ record, not ad hoc in the sink.

## 3. Alert coverage matrix

Every alert from architecture §9.4 and the M6 plan item is listed with its trigger, today's detection, first response, escalation and resolution/verification. Detail lives in the linked runbook. Thresholds quoted from architecture §9.1/§9.4 are normative; thresholds marked **(derived)** are M6 interpretations where the planning docs give no number and must be confirmed by the owner.

| # | Alert | Trigger and threshold | Detection today (no sink) | First response | Escalation | Resolution / verification | Runbook |
|---|---|---|---|---|---|---|---|
| 1 | Backup or PITR failure, missed daily copy | Any backup/PITR verification run FAILED; daily copy missing past provider cadence; PITR gap / restore failure reported by provider; RPO > 15 min (arch §9.3–9.4) | `job_runs` backup-verification rows; `ops.job.failure` audits; provider dashboard (Neon snapshots/history, Render cron logs) once hosted. Pre-hosting: not applicable (no production data) | Stop; follow backup runbook; identify last verified PITR/daily copy; do not serve restored traffic | Controller (SEV1 if production data affected); provider support | Restore verified and reconciled (erasure runbook §7); zero-residual check passed; next backup + verification run SUCCEEDED | [backup-restore.md](backup-restore.md) §3 |
| 2 | Stuck erasure jobs | `JOURNAL_PENDING` > 1 h since `requested_at`; `JOURNALED` > 1 h since `journal_written_at`; `DB_ERASED` > 6 h since `erased_at`; retry spike: ≥ 5 open jobs at `attempts` ≥ 3, or any open job `attempts` ≥ 5, or attempts increasing between two checks 10 min apart **(derived)** (arch §8.2, §9.4) | SQL on `erasure_jobs` (erasure runbook §4); `job_runs` for erasure jobs; `ops.job.failure` audits | Inspect `last_error`, journal store/bucket status and worker role/credentials; fix cause; let the worker retry. **Never manually delete or hand-edit an erasure job row** | Controller (SEV2; SEV1 if a profile is partially erased or a journal object is missing/overwritten) | Job reaches `COMPLETE` with read-back acknowledgement; stuck query returns zero; `last_error` cleared or explained; `privacy.erasure.complete` audit present | [erasure.md](erasure.md) §5 |
| 3 | Two consecutive job failures | For any `job_name`, the last two finished `job_runs` rows are `FAILED` (consecutive `run_key`s), or two `ops.job.failure` audits for the same job with no intervening `SUCCEEDED` (arch §9.4) | `job_runs` per-job last-two-status query; `ops.job.failure` audits; worker cron logs | Check advisory-lock holder, database connection limits and provider status; fix cause; rerun after cause is clear | Controller (SEV2; SEV1 if the job is an erasure/backup job) | Next run SUCCEEDED and the failure cause is recorded; backlog (e.g. missing rates, purges) drained | [worker-jobs.md](worker-jobs.md) §4 |
| 4 | 5xx or latency | 5xx > 1 % of requests for 5 minutes, or p95 > 2 s after warm-up (arch §6/§9.4; cold-start window excluded under ADR-017) | Provider HTTP/log dashboards and API logs once hosted; local: API log/status counts. No sink today | Page controller; inspect last deploy and database saturation; roll back last app deploy if correlated | Controller (SEV1 if sustained > 15 min or data-affecting, else SEV2) | 5xx < 1 % and p95 within target for 15 minutes; incident note | [availability.md](availability.md) §2 |
| 5 | Auth failures or 429 spikes | Sustained auth 429s or failures: > 50 auth 429s in 5 minutes, or one scope/address hash blocked repeatedly, or > 100 failed auth events in 10 minutes, or a concentrated pattern on one address hash **(derived)** (arch §9.4) | `auth_rate_limits` blocked/count inspection, `sign_in_attempt_buckets`, `recovery_code_attempts` (hashed keys only); `audit_events` `auth.*` failure counts; provider traffic dashboards | Check rate-limit scope and provider traffic; confirm no enumeration path in responses (only signup is an accepted enumeration point); do not disable limits | Controller (SEV2; SEV1 if credential stuffing or key compromise suspected → token/session runbook) | Rates return to baseline; scope/address hashes explain the spike; no enumeration regression; incident note | [auth-security.md](auth-security.md) §2 |
| 6 | Break-glass access | Any `ops.break_glass.access` audit event (arch §7.5, §9.4) | `audit_events` query under break-glass; operator access log | Notify controller; review action, target and duration; confirm the audit event exists and matches an approved request | Controller (SEV2 if unexplained, SEV1 if financial-row edit or data exfiltration is suspected → breach runbook) | Access reviewed and closed; audit event confirmed; access window expired | [auth-security.md](auth-security.md) §4 |
| 7 | Token/session incident | Suspected stolen session/device token, leaked server secret, or anomalous revocation/auth pattern (no numeric threshold; triggered by report, audit anomaly or alert 5 escalation) **(derived)** | Audit anomalies (`auth.*` failures, session revocations), user report via privacy contact, secret scan alert, provider notice | Contain: revoke affected sessions/devices/recovery codes (user endpoints or break-glass `app_auth` SQL); rotate affected secrets if compromised; notify users in-app if broad | Controller + legal reviewer if personal data exposed (→ breach runbook) | All affected sessions return 401; secrets rotated and redeployed; audit events present; post-incident note | [auth-security.md](auth-security.md) §3 |
| 8 | Database saturation | Connection usage ≥ 80 % of provider limit or pool exhaustion (`app_user` 10, `app_auth` 4, worker 2), sustained lock waits, or query backlog/CPU at plan limits **(derived)** (arch §9.2) | `pg_stat_activity`/`pg_locks` sample, provider DB dashboard, logs (`too many connections`, pool timeouts) | Identify pool/role and whether a long transaction or stuck worker holds resources; roll back deploy if correlated; do not kill arbitrary backends or the owner connection | Controller (SEV2; SEV1 if serving errors) | Connections < 80 %, no lock waits > 1 s, 5xx back to baseline | [availability.md](availability.md) §3 |
| 9 | Breach notification | Confirmed or reasonably suspected personal-data breach (unauthorised access/disclosure/loss/alteration/destruction), any severity (PRD §13; DPMP §6; arch §9.4) | Any alert escalating to data exposure/loss, provider breach notice, user/privacy-contact report, security review finding | Start DPMP §6 runbook: triage within hours (< 24 h aim), contain, preserve evidence, assess reportability | Incident lead = controller; legal reviewer; Authority notification under PDPA s.23 (draft rules propose 72 h — **not final law**) | Authority notified (if reportable), in-app/public notice published where high risk, breach register complete, post-incident review within 30 days | [breach-notification.md](breach-notification.md) |

## 4. Operator access, data minimisation and SQL safety

- **Access only through break-glass.** There is no routine operator access to production data (arch §7.5, §9.5). Every database inspection or incident action uses the break-glass procedure in [auth-security.md](auth-security.md) §4: controller approval, MFA, time-limited session, separate credential (never the running app's credential), and an `ops.break_glass.access` audit event. Break-glass access **excludes editing financial rows**.
- **Read-only by default.** Wrap inspection SQL in `BEGIN READ ONLY; ... COMMIT;` (or `ROLLBACK;`) so an accidental write fails. Use `SET LOCAL statement_timeout = '5s';` for interactive queries against production-sized tables.
- **No personal data in outputs.** Queries in these runbooks return counts, state names, timestamps, opaque UUIDs and truncated error text only. Never select `username`, `password_hash`, payees, notes, amounts, free-text metadata, `contact`/`message` or raw tokens. Use `bytea` hash keys only as hex prefixes. Do not paste user identifiers, `last_error` text or query results containing them into tickets, chat or commit messages; where an opaque `user_id` is unavoidable, keep it in the incident record only.
- **Never hand-fix state.** Erasure job rows, audit events and privacy requests are append-only/state-machine protected by triggers (SQLSTATE `SE129`–`SE133`). Their transitions belong to the worker and the `eraser` role. Manual SQL that edits or deletes them is forbidden even when a trigger would allow it (see [erasure.md](erasure.md) §3).
- **Logs and tickets** follow arch §9.4: never include ledger amounts, payees, notes, usernames, raw IPs, tokens, cookies or request bodies. The metadata allow-list (`reason_code`, `scope`, `result_code`, `rate_limit_scope`, `privacy_notice_version`, `method`, `count`) is the only metadata that may be attached to audit events.

## 5. Severity and escalation

Seer is a single-operator product. The **controller (product owner)** is the incident lead (DPMP §6.1); the legal reviewer and provider support are engaged as noted. There is no on-call rotation or deputy yet (DPMP open item).

| Severity | Examples | Response |
|---|---|---|
| **SEV1** | Personal-data breach or suspected breach; erasure protocol violation (journal missing, partial erase, profile resurrected after restore); backup/PITR loss with production data; sustained outage | Immediate action, controller + legal reviewer, breach runbook if applicable; preserve evidence; record all actions |
| **SEV2** | Stuck erasure job; two consecutive job failures (non-erasure/backup); backup verification failure; auth 429 spike with suspicion; unexplained break-glass; database saturation; 5xx/latency sustained | Act within the same working session; record incident note; escalate to SEV1 on new facts |
| **SEV3** | Single job failure; isolated auth failure; expected cold-start latency; cosmetic runbook gap | Next scheduled review; batch fix |

Escalation is by evidence, not time: any method that could have exposed, altered, lost or resurrected personal data is at least SEV1 and opens the breach runbook for a reportability assessment even if the outcome turns out benign.

## 6. Common SQL patterns

All snippets assume the break-glass session described above and `SET LOCAL statement_timeout = '5s';` inside a read-only transaction. `job_runs`, `erasure_jobs` and `audit_events` are service-only tables (forced RLS, no policies); they are readable only through a BYPASSRLS role (the break-glass connection or `SET LOCAL ROLE lifecycle_worker` inside the read-only transaction).

```sql
-- Job health: everything not in a clean terminal state, newest first
SELECT job_name, run_key, status, attempts, started_at, heartbeat_at, finished_at,
       left(last_error, 200) AS last_error
FROM job_runs
WHERE status <> 'SUCCEEDED'
   OR (status = 'RUNNING' AND heartbeat_at < now() - interval '15 minutes')
ORDER BY started_at DESC
LIMIT 50;

-- Last two finished runs per job (for the two-consecutive-failures alert)
SELECT job_name,
       (array_agg(status ORDER BY finished_at DESC))[1:2] AS last_two,
       (array_agg(run_key ORDER BY finished_at DESC))[1:2] AS last_two_keys
FROM job_runs
WHERE status IN ('SUCCEEDED', 'FAILED')
GROUP BY job_name;

-- Operational audit trail (allow-listed metadata only; no personal data selected)
SELECT occurred_at, action, target_type, outcome, request_id, metadata
FROM audit_events
WHERE action LIKE 'ops.%'
   OR action = 'privacy.erasure.complete'
ORDER BY occurred_at DESC
LIMIT 50;

-- Erasure health summary (no user identifiers)
SELECT state,
       count(*) AS jobs,
       count(*) FILTER (WHERE attempts >= 3) AS attempts_ge_3,
       min(updated_at) AS oldest_update
FROM erasure_jobs
GROUP BY state
ORDER BY state;
```

## 7. Runbook maintenance

- Update these runbooks whenever a job name, schedule, threshold or provider changes; a decision that changes a requirement adds an ADR first (e.g. ADR-018 for the journal store and drill gates).
- Hosting-time work tracked for M7: wire alert delivery, replace "detection today" queries with the sink where appropriate, complete the full PITR drill, and verify provider retention/Object Lock against [backup-restore.md](backup-restore.md) and [erasure.md](erasure.md).
