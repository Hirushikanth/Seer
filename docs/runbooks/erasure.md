# Erasure Runbook

**Scope:** The durable erasure pipeline for a closed profile — deletion scan → journal write → database erase → read-back acknowledgement — plus stuck/retrying jobs and post-restore reconciliation.

**Normative sources:** `docs/planning/03-System-Architecture.md` §8.1–§8.3 and §9.1/§9.4; `docs/planning/01-PRD.md` §13 ("Closing a profile"); ADR-011, ADR-015, ADR-017, ADR-018 (`docs/planning/05-ADRs.md`); `schema/seer-v0.2.sql` (`erasure_jobs`, `guard_erasure_job`, `guard_erasure_job_delete`, `erase_user_data`); threat model TM-15/TM-16/TM-17.

## 1. The state machine

A profile only becomes erasable after the 30-day deletion grace period ends (arch §8.1). The hourly deletion scan claims due users with `FOR UPDATE SKIP LOCKED` and inserts one `erasure_jobs` row per user (`user_id` is the primary key, so retries are idempotent). During the grace period there is **no** job row: cancellation only clears `users.deletion_*`, so there is no stale job to race.

| State | Entered when | State-entry timestamp | Owning step | Stuck threshold (arch §8.2/§9.4) |
|---|---|---|---|---|
| `JOURNAL_PENDING` | Deletion scan inserts the row after grace expiry | `requested_at` | Journal writer: conditional-create the journal object, record receipt/version | **> 1 hour** |
| `JOURNALED` | Journal object written and receipt/version recorded | `journal_written_at` | Database eraser: separate `eraser` connection calls `erase_user_data(user_id)` in one transaction | **> 1 hour** |
| `DB_ERASED` | `erase_user_data` committed (data deleted, audit identity scrubbed, `erased_at` set) | `erased_at` | Read-back reconciler: reads the journal object back, verifies key/version/payload against the job, then acknowledges | **> 6 hours** |
| `COMPLETE` | Read-back verification passed and `journal_acked_at` recorded | `journal_acked_at` | Retention: purge completed `erasure_jobs` DB row 35 days after acknowledgement (journal-object deletion is a hosting-time Object Lock bucket lifecycle/retention concern; the local filesystem store has no delete) | — (purge is retention, not erasure) |

Only the forward transitions are legal; `guard_erasure_job` rejects any other transition (`SE130`), refuses a non-pending insert (`SE129`), and the table CHECKs refuse `JOURNALED` without `journal_written_at`/`journal_version`, `DB_ERASED` without `erased_at`, and `COMPLETE` without `journal_acked_at`. A failed journal write leaves the job `JOURNAL_PENDING` with `last_error` and incremented `attempts`; a failed or partial erase rolls back both the data deletion and the state change, leaving the job `JOURNALED` for retry; a failed read-back leaves the job `DB_ERASED`, retries and alerts. Retries use capped exponential backoff; `attempts` and `last_error` are the monitoring surface.

## 2. The journal object and the `JournalStore` (M6)

- **Key:** deterministic `erasure/<userId>.json`.
- **Payload:** `{userId, erasedAt, version}` **only** — no username, ledger content or other personal data.
- **Write:** conditional create (idempotent). If the object already exists with the same version, the write is accepted as a retry and returns the existing receipt; a conflicting existing object is an error, never an overwrite.
- **Receipt/version:** the job becomes `JOURNALED` only after the store returns a durable receipt/version; `journal_version` stores it.
- **Read-back:** an independent reconciler reads the object back and verifies the key, version and payload against the job before moving `DB_ERASED` → `COMPLETE`.

**M6 storage backend (ADR-018):** a **filesystem** implementation behind the `JournalStore` interface (a local directory outside the database dump being restored). It is **not WORM**: it has no Object Lock, no immutable retention and can be tampered with or deleted by anyone with filesystem access. This is acceptable only because M6 runs with synthetic/pre-production data and no production personal data exists before hosting; until the Singapore Object Lock bucket exists, the erasure guarantee rests on the **protocol** (deterministic keys, conditional create, receipt/version, read-back and restore reconciliation), not on storage immutability. The hosting-time switch to the S3 Object Lock bucket (Singapore, Compliance mode, 35-day retention) and its verification checklist are in ADR-018 and [backup-restore.md](backup-restore.md) §5. Do not describe the filesystem store as WORM in any incident note or evidence record.

## 3. Why manual fixes are forbidden

**Never manually delete, insert or hand-edit an `erasure_jobs` row; never call `erase_user_data` by hand outside the documented restore reconciliation; never rewrite a journal object.** Reasons:

1. **No erase without a journal.** `erase_user_data` refuses unless the job is `JOURNALED` (`SE135`). Marking a job `JOURNALED` by hand without a real, readable journal object would delete a profile that no restore could stop from returning from backups.
2. **No journal without an erase is still unsafe if faked.** `guard_erasure_job` only permits the three forward transitions. Jumping states or setting timestamps by hand produces a job whose evidence contradicts the data.
3. **Delete is restricted by design.** `guard_erasure_job_delete` allows DELETE only for `lifecycle_worker` on a `COMPLETE` job whose `journal_acked_at` is older than 35 days (`SE131`). Deleting a stuck job removes the durable resume record that proves the profile must not return after a restore.
4. **The pipeline is safe to retry.** Every step is idempotent (deterministic key, conditional create, `FOR UPDATE SKIP LOCKED`, one transaction for erase). The correct recovery for any stuck or failing job is to **restore the broken dependency** (worker connectivity, role credential, journal directory/bucket, disk space, configuration) and let the worker retry. If the worker code itself is wrong, fix and deploy the code; do not mutate rows to work around it.
5. **All operator access is break-glass.** Even investigation is logged (`ops.break_glass.access`) and excludes editing financial rows (arch §7.5).

If a state must be changed because of a previously unrecognised failure mode, stop: this is an ADR-level design change, record it with the controller, and if personal data may have been exposed, open the breach runbook.

## 4. Alert specifications and detection today

Monitoring delivery is deferred to hosting ([README.md](README.md) §2). Run these checks on the review cadence until a sink is wired; at hosting they become alert rules.

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';

-- 1. Stuck states by state-entry timestamp (no user identifiers)
SELECT count(*) FILTER (WHERE state = 'JOURNAL_PENDING' AND requested_at    < now() - interval '1 hour')  AS pending_over_1h,
       count(*) FILTER (WHERE state = 'JOURNALED'      AND journal_written_at < now() - interval '1 hour')  AS journaled_over_1h,
       count(*) FILTER (WHERE state = 'DB_ERASED'      AND erased_at          < now() - interval '6 hours') AS db_erased_over_6h
FROM erasure_jobs;

-- 2. Retry spike (derived threshold: >= 5 open jobs at attempts >= 3, or any open job attempts >= 5)
SELECT count(*) FILTER (WHERE attempts >= 3) AS open_jobs_attempts_ge_3,
       max(attempts) AS max_attempts
FROM erasure_jobs
WHERE state <> 'COMPLETE';

-- 3. Detail for triage (ids/times are opaque; keep out of tickets)
SELECT user_id, state, attempts, left(last_error, 200) AS last_error, updated_at,
       now() - CASE state
                 WHEN 'JOURNAL_PENDING' THEN requested_at
                 WHEN 'JOURNALED'       THEN journal_written_at
                 WHEN 'DB_ERASED'       THEN erased_at
               END AS dwell
FROM erasure_jobs
WHERE state <> 'COMPLETE'
ORDER BY dwell DESC NULLS LAST
LIMIT 50;

-- 4. Recent erasure audits (job_run targets; metadata is allow-listed)
SELECT occurred_at, action, outcome, metadata
FROM audit_events
WHERE action IN ('ops.job.failure', 'privacy.erasure.complete')
ORDER BY occurred_at DESC
LIMIT 50;

COMMIT;
```

Also inspect `job_runs` for the worker's erasure jobs (deletion scan, journal writer, database eraser, journal acknowledgement — exact `job_name` strings in `job_runs`; see `docs/records/` M6 record) using [worker-jobs.md](worker-jobs.md) §2.

| Alert | Trigger / threshold | First response | Escalation | Resolution / verification |
|---|---|---|---|---|
| **Erasure pending** | Any job `JOURNAL_PENDING` with `requested_at` older than 1 hour | Inspect `last_error` and `attempts`; confirm the journal writer job is running and its `job_runs` rows are not FAILED; verify worker role/credential and the journal store is reachable and writable (directory permissions/disk space locally; bucket/IAM at hosting). **Do not delete the job.** | Controller (SEV2; SEV1 if the journal store is unavailable or data may be at risk) | Job transitions to `JOURNALED` (or beyond); stuck query returns 0; cause recorded |
| **Erasure journaled but not erased** | Any job `JOURNALED` with `journal_written_at` older than 1 hour | Inspect `last_error`; confirm the database eraser job runs on a separate `eraser` connection and can `SET ROLE eraser`; check `job_runs` failures and DB errors (lock timeout, connection limit). Verify the journal object exists by read-back. Do not update the job or call the function manually (outside restore reconciliation). | Controller (SEV2; SEV1 if multiple profiles remain live beyond grace or role grants are broken) | Job reaches `DB_ERASED` then `COMPLETE`; zero stuck rows |
| **Erasure erased but not acknowledged** | Any job `DB_ERASED` with `erased_at` older than 6 hours | Inspect `last_error`; run the reconciler check: read `erasure/<userId>.json` from the store and compare key/version/payload with the job. If missing or mismatched, treat as SEV1 (journal integrity incident) and stop before deleting anything. Restore the store/worker dependency and retry read-back. | Controller (SEV1 — a `DB_ERASED` job without an acknowledged journal object is an integrity/compliance incident) | Job `COMPLETE` with `journal_acked_at`; `privacy.erasure.complete` audit present; read-back verified |
| **Erasure retry spike** | Open jobs at `attempts ≥ 3` reaching 5, or any open job `attempts ≥ 5`, or attempts increasing between two checks 10 minutes apart **(derived — confirm threshold)** | Group open jobs by `last_error`/state; identify the shared cause (store unavailable, credential expired, provider outage, poison payload). Do not reset `attempts` or edit rows; the backoff is capped. | Controller (SEV2; SEV1 if the same cause blocks all erasures) | Attempts stop increasing; all open jobs complete; root cause recorded |

## 5. Triage by stuck state

### 5.1 `JOURNAL_PENDING` > 1 hour
The profile is suspended and past grace, but the journal write has not completed, so **no data has been erased yet** — this is the least harmful stuck state. Check, in order:
1. Is the journal writer job running at all? Inspect `job_runs` for the erasure job names; a sleeping free tier may delay runs (ADR-017) — check provider cadence before treating late runs as failures.
2. What does `last_error` say? Typical classes: store unreachable/permission denied; conditional-create conflict with a mismatched version (SEV1 — stop and inspect the existing object); receipt not returned; worker credential/role.
3. Do **not** create or overwrite the journal object manually, and do not mark the job `JOURNALED`. Fix the dependency and wait for retry.

### 5.2 `JOURNALED` > 1 hour
The journal object is durable, but the database erase has not committed. Because `erase_user_data` runs in one transaction, a failure leaves **no partial erase**: the profile rows remain and the job stays `JOURNALED`. Check:
1. `last_error` and `attempts`; connection errors (pool limit, `idle_in_transaction_session_timeout`, lock timeout) versus a PostgreSQL exception from the erasure function.
2. That the worker's `eraser` connection assumes the `eraser` role and has `EXECUTE` on `erase_user_data`; a lost/rotated credential shows as authentication failure in worker logs.
3. The data itself is still present and the user stays suspended (423 after grace), which is safe; the fix is restoring the worker dependency and letting it retry.

### 5.3 `DB_ERASED` > 6 hours
Data is erased, but acknowledgement has not been recorded. The read-back protects against acknowledging an object that does not match:
1. Read the journal object back for that user and compare key, version and payload with the job row (`journal_version`, `journal_written_at`, `erased_at`). Do **not** edit `journal_version` to make it match.
2. If the object is missing, unreadable or mismatched: SEV1 — stop the reconciler from acknowledging anything for that user, preserve evidence, investigate store tampering/loss (the filesystem store is not WORM; see ADR-018), and follow the breach runbook if personal data is implicated. A profile whose job is `DB_ERASED` but whose journal entry is lost can still be erased correctly from the database, but a future restore could resurrect it — reconciliation and retention decisions belong to the controller.
3. If the object verifies, the fault is in the reconciler worker (credential, code, schedule). Fix and let it acknowledge.

### 5.4 `COMPLETE` jobs and purge
`COMPLETE` is terminal. `lifecycle_worker` may delete the completed `erasure_jobs` DB row 35 days after `journal_acked_at` (longest backup lifetime 30 days + PITR window 7 days). The worker does **not** delete the journal object: journal-object deletion is a hosting-time concern (Object Lock bucket lifecycle/retention on the hosted store). The local filesystem `JournalStore` deliberately has no delete (WORM-like; synthetic data only; manual cleanup of the directory is an out-of-band operator action, not a worker job). **Open architecture/legal item:** the 35-day row purge is shorter than the 37-day (30 + 7) maximum backup window; this arithmetic gap is flagged pre-provisioning in `docs/records/14-Hosting-Decision.md` §2 and must be resolved before production data is loaded. Do not "fix" it by manually retaining or deleting rows.

## 6. Why read-back protects against partial erasure

- **Journal first, erase second.** `erase_user_data` refuses any job not `JOURNALED` (`SE135`), so a profile is never deleted without a durable external record that a restore can re-apply.
- **Erase is atomic.** `erase_user_data` scrubs audit identity, deletes every guarded child in foreign-key order, deletes the user and marks the job `DB_ERASED` in one transaction. Any failure rolls back both data and state; there is no half-erased profile.
- **Acknowledgement is independent.** The reconciler is separate from the eraser and reads the object back before `COMPLETE`; a store outage or a mismatched object leaves the job `DB_ERASED` (visible, alerting, retrying) rather than silently complete.
- **Idempotent retries.** Deterministic key + conditional create + row locks mean a retried write or erased call cannot corrupt the journal or double-erase.
- **Restore re-applies the journal.** A restored database is isolated and blocked from traffic until every journal entry has been reconciled (next section), so an erase that was lost in a backup cannot serve the profile again.
- **What this does not protect against until hosting:** tampering, deletion or loss of the filesystem journal directory (no immutability/Object Lock). That risk is accepted for M6 pre-production data only (ADR-018).

## 7. Restore reconciliation (architecture §8.3)

Every restore — the M6 local logical drill, the hosted M7 PITR drill, or a real incident restore — runs in an **isolated environment that cannot serve traffic** until reconciliation finishes and `ops.backup.restore` is recorded. The journal store is outside the database backup boundary and must survive the restore.

1. **Restore the database in isolation and open the journal store.** Do not point any public route, worker schedule or user traffic at the restored instance.
2. **Enumerate the journal.** Read every object in the store (`erasure/*.json`), verifying each parses to `{userId, erasedAt, version}` with matching key `erasure/<userId>.json`. Record the journal count. Any unreadable or mismatched object stops the reconciliation (SEV1).
3. **For each journaled user, inspect the restored state:**
   - **User absent and job `COMPLETE`:** record it; nothing to do.
   - **Otherwise** (user present; or user absent but job missing/incomplete): recreate a missing `erasure_jobs` row through the normal states — insert `JOURNAL_PENDING`, then advance to `JOURNALED` using the **existing journal version** (and the journal object's `erasedAt` as `journal_written_at`) without writing a new journal object — then run `erase_user_data(userId)` under the `eraser` role and finish read-back acknowledgement to `COMPLETE`. If a job row already exists in `JOURNAL_PENDING` or `JOURNALED` with the same version, advance it instead of recreating. Running the function again also re-scrubs audit identity that the earlier backup may still contain.
4. **Zero-residual check** for every journaled user before promotion. For each `userId` in the journal expect:
   - zero rows in `users` (and therefore no session or credential can resolve — the user cannot sign in);
   - zero rows in `postings`, `transactions`, `transaction_drafts`, `budgets`, `exchange_rates` (user-owned), `idempotency_keys`, `recovery_codes`, `device_reset_requests`, `sessions`, `trusted_devices`, `corrections`, `ledger_accounts`, `accounts`, `tags`, `categories` for that user;
   - zero `audit_events` rows with `actor_id = userId` or `target_id = userId` (identity scrubbed; the audit row itself survives with null identity until its 12-month retention);
   - the job state is `COMPLETE` (or was already `COMPLETE` on arrival).

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';
-- $1 = a journaled user id from step 2 (keep it out of tickets)
SELECT (SELECT count(*) FROM users WHERE id = $1)                                    AS users,
       (SELECT count(*) FROM postings WHERE user_id = $1)                            AS postings,
       (SELECT count(*) FROM transactions WHERE user_id = $1)                        AS transactions,
       (SELECT count(*) FROM transaction_drafts WHERE user_id = $1)                  AS drafts,
       (SELECT count(*) FROM budgets WHERE user_id = $1)                             AS budgets,
       (SELECT count(*) FROM exchange_rates WHERE user_id = $1)                      AS manual_rates,
       (SELECT count(*) FROM idempotency_keys WHERE user_id = $1)                    AS idempotency_keys,
       (SELECT count(*) FROM recovery_codes WHERE user_id = $1)                      AS recovery_codes,
       (SELECT count(*) FROM device_reset_requests WHERE user_id = $1)               AS device_resets,
       (SELECT count(*) FROM sessions WHERE user_id = $1)                            AS sessions,
       (SELECT count(*) FROM trusted_devices WHERE user_id = $1)                     AS trusted_devices,
       (SELECT count(*) FROM corrections WHERE user_id = $1)                         AS corrections,
       (SELECT count(*) FROM ledger_accounts WHERE user_id = $1)                     AS ledger_accounts,
       (SELECT count(*) FROM accounts WHERE user_id = $1)                            AS accounts,
       (SELECT count(*) FROM tags WHERE user_id = $1)                                AS tags,
       (SELECT count(*) FROM categories WHERE user_id = $1)                          AS categories,
       (SELECT count(*) FROM audit_events WHERE actor_id = $1 OR target_id = $1)     AS audit_identity_rows;
COMMIT;
```

5. **Record the restore.** Write an `ops.break_glass.access`-style operator audit (the break-glass event) and the `ops.backup.restore` audit event (`target_type = 'erasure_job'`, metadata `reason_code`/`scope`/`count` only), and in the drill/incident record: journal count, re-erased count, `zero_residual` true/false, elapsed time (RTO), observed RPO, operator and date. Run the record through the controller.
6. **Promote traffic only after step 4 passes for every journaled user.** Never promote before reconciliation and zero-residual. Then resume workers, verify one normal erasure-cycle smoke check (if synthetic/drill) and only then serve traffic.

The M6 **local logical drill** (`pg_dump` → isolated container → journal re-application → zero-residual check) is the rehearsed form of steps 1–5 and is documented in [backup-restore.md](backup-restore.md) §4. The full hosted **PITR** drill is gated on hosting at M7 ([backup-restore.md](backup-restore.md) §6).
