# Worker and Jobs Runbook

**Scope:** Scheduled worker operation — advisory locks, `run_key` semantics, heartbeat and `FAILED` marking, job-failure response, rate-fetch triage, slow-provider fetch behaviour, and lost worker/role credential recovery.

**Normative sources:** `docs/planning/03-System-Architecture.md` §9.1, §9.2, §9.6; ADR-014 and ADR-017 (`docs/planning/05-ADRs.md`); `docs/records/20-M4-Status-and-Evidence.md` (rate-fetch and the M4-carried timeout note); `apps/worker/**` for the implemented rate-fetch job.

## 1. Job inventory

Schedules are targets, not correctness guarantees (ADR-017 sleeping free tier). Every job writes a deterministic `job_name` + `run_key` row in `job_runs`.

| Job | Schedule | Concurrency / lock | Purpose |
|---|---|---|---|
| Rate fetch and backfill (`job_name = 'rate-fetch'`, `run_key = rate-fetch:<UTC date>`) | Daily plus startup gap fill (30-day horizon; `RATE_FETCH_INTERVAL_MS`) | Transaction advisory lock `seer:job:rate-fetch`, plus per-pair `seer:job:rate-fetch:<provider>:<BASE>:<QUOTE>`; no overlapping run | Fetch and insert missing global rates (`user_id IS NULL`); insert-only, never updates posted transactions or manual rates |
| Session/device/reset expiry | Hourly | Row claims; unique pending-reset index | Revoke/expire idle sessions and trusted devices; move expired pending device resets to `EXPIRED` |
| Retention purges | Daily | Advisory lock per table batch; bounded batches | Attempts, buckets, rate limits, idempotency (7 d), drafts idle (90 d), expired sessions/devices, expired privacy requests (12 months), completed erasure jobs (35 d after acknowledgement) |
| Audit retention | Daily | `audit_maintenance` role with advisory lock | Delete audit rows older than 12 months only |
| Deletion scan | Hourly | `FOR UPDATE SKIP LOCKED` on due users; one `erasure_jobs` row per user | Insert `JOURNAL_PENDING` erasure jobs after the grace period |
| Erasure journal | Every 5 minutes (or in the single daily run under ADR-017) | `FOR UPDATE SKIP LOCKED`; idempotent conditional create in the journal store | Advance `JOURNAL_PENDING` → `JOURNALED` |
| Database erase | Every 5 minutes (or same single run) | Separate `eraser` connection, one transaction per job | Erase a `JOURNALED` job and mark `DB_ERASED` |
| Journal acknowledgement | Every 15 minutes (or same single run) | Read-back reconciler, `FOR UPDATE SKIP LOCKED` | Verify the journal object and mark `COMPLETE` |
| Backup verification | Daily | Provider + restore job | Verify PITR and daily copy; log restore drill outcomes (hosting only) |

Under ADR-017 a daily-cadence worker may perform journal write, database erase and acknowledgement in **one run in that order**, idempotently. No public endpoint triggers a worker job. Worker configuration (`apps/worker/src/worker-config.ts`): the worker requires three role-specific credentials — `LIFECYCLE_WORKER_DATABASE_URL` (scheduled lifecycle jobs), `ERASER_DATABASE_URL` (database eraser) and `AUDIT_MAINTENANCE_DATABASE_URL` (audit retention) — and never reads `DATABASE_URL`; it refuses to start if any of them equals the owner `DATABASE_URL` or another role's URL. Each job assumes its single role with `SET LOCAL ROLE` inside each transaction (each login role is `NOBYPASSRLS` and a member of exactly one NOLOGIN role).

## 2. Locking, `run_key` and heartbeat semantics

- **Singleton jobs** first take `pg_try_advisory_xact_lock(hashtext('seer:job:' || job_name))`. If it cannot be acquired, the worker exits **without writing a `job_runs` row** — a missing run is not a failure when another worker holds the lock.
- **Durable work** uses `FOR UPDATE SKIP LOCKED` on the rows themselves (`erasure_jobs`, due users), so two workers never process the same row even if the singleton lock is bypassed. Correctness comes from row locks and idempotent external keys, not from the audit row.
- **`run_key`** is deterministic: UTC date for daily jobs (e.g. `rate-fetch:2026-12-29`), UTC hour for hourly jobs, UTC date/hour as the worker records it. A retry of the same period reuses the same `(job_name, run_key)` row and increments `attempts`; a new period gets a new row. Rows are never duplicated for one key.
- **Run rows:** `job_runs` has primary key `(job_name, run_key)`, `status ∈ {RUNNING, SUCCEEDED, FAILED}`, `attempts ≥ 1`, `started_at`, `heartbeat_at`, `finished_at`, `last_error`, and the CHECK `(status = 'RUNNING') = (finished_at IS NULL)`. The implemented rate-fetch job commits its row with the final status in the same transaction that holds its singleton lock, so a crashed run leaves no visible `RUNNING` row; long-running or scheduled workers update `heartbeat_at` while working.
- **Stale heartbeat → `FAILED`:** a run whose `heartbeat_at` is older than 15 minutes may be marked `FAILED` by the next worker (setting `finished_at` and `last_error`). The next worker then claims the same `run_key` and increments `attempts`. A `RUNNING` row with an old heartbeat means the worker died or was parted from the database mid-run.
- **Failure audit:** on a failed run, the worker writes `ops.job.failure` with `target_type = 'job_run'`, outcome `FAILURE`, and metadata `scope` (job name) and `result_code` only — never personal data or free text.

## 3. Detection today

Monitoring delivery is deferred to hosting ([README.md](README.md) §2). Inspect `job_runs` through a break-glass read-only session:

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';

-- Stale, failed or adjacent failures, newest first
SELECT job_name, run_key, status, attempts, started_at, heartbeat_at, finished_at,
       left(last_error, 200) AS last_error
FROM job_runs
WHERE status <> 'SUCCEEDED'
   OR (status = 'RUNNING' AND heartbeat_at < now() - interval '15 minutes')
ORDER BY started_at DESC
LIMIT 50;

-- Two-consecutive-failures check per job
SELECT job_name,
       (array_agg(status ORDER BY finished_at DESC))[1:2] AS last_two_statuses,
       (array_agg(run_key ORDER BY finished_at DESC))[1:2] AS last_two_keys
FROM job_runs
WHERE status IN ('SUCCEEDED', 'FAILED')
GROUP BY job_name;

-- Recent failure audits (job name + result code only)
SELECT occurred_at, action, outcome, metadata
FROM audit_events
WHERE action = 'ops.job.failure'
ORDER BY occurred_at DESC
LIMIT 50;
COMMIT;
```

At hosting, the same rules read provider dashboard/log data (Render cron logs, status metrics) for alerts. Under a sleeping host, compare against the provider's expected cadence before calling a missing run a failure; a daily job with no run today is late, not necessarily failed, until the provider's firing window passes.

## 4. Alert: two consecutive job failures

**Trigger:** for any `job_name`, the last two finished `job_runs` rows are `FAILED`, or two `ops.job.failure` audits occur for the same job with no intervening `SUCCEEDED` run.

**First response (in order):**

1. **Advisory-lock holder:** check whether a session is holding `seer:job:*` or the job is skipping with `SKIPPED_LOCK`. Query the lock view (no data content) and check for a wedged `idle in transaction` session:

```sql
BEGIN READ ONLY;
SELECT l.pid, a.application_name, a.state, a.state_change, a.xact_start,
       pg_blocking_pids(l.pid) AS blocked_by
FROM pg_locks l
JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.locktype = 'advisory' AND l.granted
ORDER BY a.xact_start NULLS LAST
LIMIT 20;
COMMIT;
```

A lock held by an idle-in-transaction session disappears when that session times out (`idle_in_transaction_session_timeout`) or is terminated; the transaction rolls back, which is safe because jobs are idempotent. Do **not** terminate the owner/migration connection or an unconfirmed backend; terminating a confirmed wedged worker session via break-glass is the last resort after the lock has outlived its job timeout.

2. **Database connection limits and saturation:** check `pg_stat_activity` counts, pool limits (`app_user` 10, `app_auth` 4, worker 2) and provider connection limits; see [availability.md](availability.md) §3. Authentication failures in worker logs usually mean a rotated/expired credential — see §7.
3. **Provider status:** for rate-fetch or any external call, check Frankfurter/CBSL availability and provider status pages. A pinned CBSL failure (`PINNED_SOURCE_UNAVAILABLE`) must not be worked around by forcing a fallback — the job fails and retries as designed.
4. **Fix the cause, then rerun.** For rate-fetch, the next scheduled run or an operator-triggered cron run (hosting console) reuses the same `run_key` and is insert-missing-only, so a rerun is safe after the cause is clear. There is no public trigger endpoint. For erasure jobs, see [erasure.md](erasure.md) §5.

**Escalation:** controller (SEV2 if non-erasure/backup; SEV1 if an erasure or backup job is failing repeatedly). **Resolution/verification:** the next run for that job is `SUCCEEDED`, backlog is drained (rates filled, stale rows purged, erasure jobs advanced), and the cause is noted in the incident record.

## 5. Rate-fetch failure triage

The implemented job (`apps/worker/src/rates/rate-fetch.job.ts`) runs once per UTC day (`run_key = rate-fetch:<date>`) with the singleton lock and one transaction advisory xact lock per active pair. It fetches daily rates and, on startup/backfill, a bounded 30-day gap window; it inserts global rows with `ON CONFLICT DO NOTHING` and never UPDATEs or DELETEs `exchange_rates`, never touches manual rates and never edits posted transactions.

**Triage:**

1. Read the latest `rate-fetch` row in `job_runs`: `status`, `attempts`, `last_error`, `started_at`, `finished_at`. Partial provider failures still commit valid rows and mark the run `FAILED` with a summary error, plus an `ops.job.failure` audit whose `result_code` lists error codes.
2. Match the result codes: `PINNED_SOURCE_UNAVAILABLE` (CBSL pinned source failed — no fallback allowed; wait for provider recovery), `PROVIDER_FAILURE` (network/HTTP/shape failure), `INVALID_RATE` (provider returned an invalid rate; rejected, never stored). Check the provider status page and the outbound network configuration.
3. Check `skipped_pairs`/lock contention: per-pair locks are skipped when another worker is processing that pair; skips are not failures. If the singleton lock was held, the run exits without a `job_runs` row.
4. Safe remediation: none of the stored rates or posted transactions need repair; the job is insert-only. After the provider is healthy, let the next scheduled run (or an operator-triggered worker run at hosting) retry; gap-fill resumes from `max(rate_date)::text` + 1 for up to 30 days.
5. Verify: a new/latest run is `SUCCEEDED`; for the failed date and affected pairs, rows exist in `exchange_rates` with `user_id IS NULL` and the expected source (`CBSL` for pinned LKR pairs, `FRANKFURTER` otherwise); no manual rows changed (compare counts before/after if needed).

**Known M4-carried engineering follow-up:** range mode emits one provider error when a pinned CBSL range response omits a requested pair, which fails the whole run even if other pairs succeeded. Treat as a provider/coverage defect, not a data-loss event; record it and let the next run retry.

## 6. Slow provider fetch and the 120 s idle-in-transaction timeout (M4-carried note)

**Symptom:** the worker run fails with a PostgreSQL connection termination — SQLSTATE `25P03` (`terminating connection due to idle-in-transaction timeout`), logged as a lost connection / `last_error`, with **no** partial writes from that run (the transaction rolled back). The `job_runs` row for a transaction-wrapped job disappears if it was inserted inside the rolled-back transaction (as in rate-fetch); a long-running worker's heartbeat row stops updating and is later marked `FAILED`.

**Cause:** the worker pool sets `statement_timeout = 30 s`, `lock_timeout = 5 s`, `idle_in_transaction_session_timeout = 120 s` (`apps/worker/src/db/worker-pool.ts`; architecture §9.2 sets `idle_in_transaction_session_timeout = 10 s` for web requests and allows 30 s for maintenance statements). The rate-fetch worker holds its run transaction (and its transaction-scoped advisory locks) open while awaiting the provider HTTP response. A provider call that stalls beyond 120 s causes PostgreSQL to terminate the idle-in-transaction session; the fetch result never commits and all locks release on rollback. The provider client default timeout is 10 s (`DEFAULT_RATE_PROVIDER_TIMEOUT_MS`), so normal slow responses abort inside the provider client, not via PostgreSQL; the 120 s limit is the safety net for a wedged socket/DNS stall or a future provider without its own timeout.

**Design rule:**
- Network/provider calls must carry their own timeout that is comfortably **below** the worker's idle-in-transaction timeout (currently 10 s vs 120 s), so a slow provider produces a provider error, not a server-side termination. Do not raise the worker idle timeout to hide a provider call without a timeout.
- Where code is written or refactored, prefer doing the fetch **outside** the transaction that holds advisory locks/writes: acquire locks and do database work in a short transaction, fetch outside it, then open a short transaction to insert. The current rate-fetch single-run transaction intentionally trades a held transaction for simplicity, which is safe only because the provider call is bounded at 10 s and all work is idempotent and insert-only.
- Any new job that must hold a transaction across external I/O must either bound the I/O well below 120 s or not hold the transaction; if it needs a longer bound, document it here and revisit the worker pool setting as a design change.
- The 120 s timeout's intent is a crash barrier for abandoned transactions, not the job's execution budget; individual statements still time out at 30 s.

**Verification after a 25P03 event:** confirm the run transaction rolled back (no partial inserts; rerun produces the expected rows), wait for the next scheduled run or retry the same `run_key`, confirm `SUCCEEDED`, and check no advisory lock remains held.

## 7. Lost worker/role credential and incident response

Applies to the worker's `LIFECYCLE_WORKER_DATABASE_URL` login (member of `lifecycle_worker`), the separate `eraser` connection credential, the API's runtime logins (`app_user`, `app_auth`) and the owner/migration credential.

**Detection today:** worker logs showing authentication failures; consecutive job failures; missing scheduled runs in `job_runs`; provider alerts; a secret-scanning finding; an unexplained `ops.break_glass.access` or role change.

**Procedure:**

1. **Contain (break-glass, controller approval, logged as `ops.break_glass.access`):**
   - Rotate the password for the affected login role: `ALTER ROLE <login_role> PASSWORD '<new secret>'` as the owner under break-glass. PostgreSQL does not drop existing sessions on password change — if compromise is possible, terminate the role's existing sessions (`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '<login_role>' AND pid <> pg_backend_pid()`).
   - Update the secret in the hosting/worker environment (never commit it). Keep `LIFECYCLE_WORKER_DATABASE_URL` distinct from the owner `DATABASE_URL` — the worker refuses to start if they match.
   - If the owner/migration credential is affected, rotate it **and** all role passwords it manages; the running app must never use the migration/owner connection (arch §7.5).
2. **Assess:** check `audit_events`, `job_runs`, `erasure_jobs` and role grants for unauthorised changes since exposure. A stolen worker credential can read/write service tables (and `lifecycle_worker` has BYPASSRLS), so treat any unexplained erasure/audit changes as SEV1 and open [breach-notification.md](breach-notification.md) for a reportability assessment. A stolen `app_user`/`app_auth` credential is handled with the token/session incident procedure ([auth-security.md](auth-security.md) §3).
3. **Recover:** redeploy the worker/API with the new secret; confirm worker startup and that the next run per `job_name` is `SUCCEEDED`; confirm the login role can still assume only its own NOLOGIN role (NOINHERIT membership; `SET LOCAL ROLE` in transaction — the M4 ruling).
4. **Verify and close:** no sessions remain for the old credential; the worker's erasure pipeline drains any jobs it missed (idempotent, bounded retries); record the incident, rotation time, scope and audit event in the incident register.

**Escalation:** controller immediately; legal reviewer whenever personal data or secret exposure is possible. **Resolution/verification:** new credential in place, old sessions gone, jobs green, no unexplained erasure/audit state, audit event present.
