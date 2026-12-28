# Backup and Restore Runbook

**Scope:** Backup/PITR expectations, backup failure response, the M6 local logical-restore drill, the M7 full-PITR drill gate, and restore promotion rules.

**Normative sources:** `docs/planning/03-System-Architecture.md` §8.3, §9.3, §9.5; `docs/planning/01-PRD.md` §13–§14 (backup and recovery: RPO ≤ 15 min, 7-day PITR, 30-day daily copies, RTO ≤ 4 h including reconciliation); ADR-011, ADR-015, ADR-017, ADR-018; `docs/records/14-Hosting-Decision.md` (provider selections and open items); `docs/planning/06-Implementation-Plan.md` M6/M7.

**Current state (M6):** no hosting is provisioned and no production personal data exists. Backups, PITR and the WORM bucket are hosting-time controls. What M6 proves is a **local logical-restore drill** with synthetic data and the filesystem `JournalStore`; the full PITR drill is gated on hosting (M7).

## 1. Hosted expectations (target design)

| Control | Requirement | Planned provider (record 14) |
|---|---|---|
| Daily copies | Encrypted, kept **30 days**, same region | Neon Launch scheduled snapshots (setting 30 days; residency to confirm) |
| Point-in-time recovery | **7-day** window, continuous WAL, **RPO ≤ 15 min** | Neon Launch history window 7 days, restore to branch/isolated instance |
| RTO | **≤ 4 hours** including erasure reconciliation | restore-to-branch plus reconciliation runbook |
| Erasure journal | Object storage **outside** the database backup boundary, **Singapore**, Object Lock **Compliance, 35-day retention**, versioning, lifecycle; journal-writer role `s3:PutObject` on `erasure/*` only, no delete/retention bypass | AWS S3 `ap-southeast-1` (unprovisioned) |
| Backup credential | Separate credential from the app; the backup account cannot delete WORM objects | Neon/AWS IAM separation at provisioning |
| Restore drill | Drilled at M0 and before release (OPS-01/OPS-02), records journal count, re-erased count, zero-residual result, elapsed time | M0/M6 local; hosted at M7 |

Open pre-provisioning items (see record 14 §2/§4): Neon backup/snapshot residency confirmation, processor agreements and s.26 transfer instrument, and the **35-day journal retention vs 30-day daily backups + 7-day PITR (37 days)** arithmetic gap — resolve before loading production data.

## 2. Alert: backup or PITR failure, missed daily copy

**Trigger (arch §9.4/§9.3):** the daily backup-verification job fails or is missing beyond the provider's expected cadence; the provider reports a backup/snapshot or PITR failure; the observed RPO exceeds 15 minutes; or a daily copy older than 30 days/missing breaks the retention chain. Under ADR-017 a sleeping host can delay schedules — compare against the provider's cadence before declaring a miss.

**Detection today:** pre-hosting, not applicable (no production data; no provider). Once hosted: `job_runs` rows for the backup-verification job and `ops.job.failure` audits (break-glass read-only query in [worker-jobs.md](worker-jobs.md) §3), provider dashboards (Neon snapshots/history, Render cron runs) and provider failure notices.

**First response:**
1. Do not serve or promote any restored instance. Leave production on the last known-good primary.
2. Identify the **last verified** PITR timestamp and daily copy; record the gap and whether RPO ≤ 15 min can still be met.
3. If the primary is healthy, the response is to restore the backup chain to green (re-run verification, confirm retention settings unchanged, confirm region unchanged). If the primary is lost or corrupted, follow §4 using the last verified PITR and the journal store, and remember that the restored instance must reconcile the journal before traffic.
4. If the failure is provider-side, open a provider support case and preserve evidence; if backup data may have been exposed, open [breach-notification.md](breach-notification.md).

**Escalation:** controller (SEV1 when production data is at risk or a restore is required; SEV2 for a single missed/failed verification with a healthy backup chain); provider support; legal reviewer if a breach is possible.

**Resolution/verification:** backup and PITR verification run `SUCCEEDED`; retention windows confirmed (30-day copies, 7-day PITR); a restore rehearsal (or actual restore) passes reconciliation and zero-residual; incident recorded.

## 3. What a backup contains and what it does not

- The database backup/PITR contains all rows as of its point in time — including any profile that was alive at that time, even if it was legitimately erased afterwards. That is why the journal exists.
- The journal store is **outside** the backup and survives a restore. With the M6 filesystem implementation it is a directory on the worker host/filesystem (copied separately during the drill); at hosting it is the Singapore Object Lock bucket.
- A restore is not complete when the database starts. It is complete only after reconciliation ([erasure.md](erasure.md) §7) and the zero-residual check pass.

## 4. M6 local logical-restore drill (owner-approved for M6)

**Purpose:** prove end to end that a profile erased before the restore (or whose erase is recorded in the journal) does not return from a database restored from a dump — using the filesystem `JournalStore` because the WORM bucket is unavailable pre-hosting.

**Prerequisites:** Docker with the `postgres:16` image (or a local PostgreSQL 16 instance); the repository schema/migrations; a writable journal directory on a path **outside** the dump; synthetic data only. **Never** use real personal data in local drills.

**Procedure:**

1. **Set up the source.** Start an isolated `postgres:16` container; load the schema/migrations; create synthetic users (at least: one profile to erase, one control profile that must survive, and optionally one in the deletion grace period that must not be erased). Enable the filesystem `JournalStore` pointing at a fresh directory outside the data directory.
2. **Capture a pre-erasure dump.** Use `pg_dump` to dump the source database **before** the synthetic profile's erasure runs (e.g. while its deletion job is still `JOURNAL_PENDING` or before its grace period ends), so the dump definitely contains the profile that will later be journaled. Store it outside the container.
3. **Let the erasure complete on the source.** Run the worker erasure path to `COMPLETE` for the target profile so `erasure/<userId>.json` exists in the journal directory and the source no longer has the profile. Copy the journal directory to a location associated with the drill and keep it unchanged.
4. **Restore into an isolated container.** Start a **fresh** `postgres:16` container with no application traffic or published route; create the database and restore the pre-erasure dump (`pg_restore` or `psql` for plain SQL). Confirm the restored dump again contains the target profile (this is the resurrection scenario).
5. **Re-apply the journal.** Follow [erasure.md](erasure.md) §7 steps 1–5 against the restored database and the copied journal directory: enumerate all `erasure/*.json` objects; for every journaled user verify restored state; where the user or job is not already absent-and-`COMPLETE`, recreate/advance the `erasure_jobs` row through `JOURNAL_PENDING` → `JOURNALED` using the **existing journal version**, call `erase_user_data(userId)` under the `eraser` role, and complete read-back acknowledgement to `COMPLETE`. Record the journal count and the re-erased count.
6. **Zero-residual check.** Run the per-user query in [erasure.md](erasure.md) §7 step 4 for every journaled user: `users`, all ledger/draft/session/device/recovery/audit-identity counts must be **0**, and the job must be `COMPLETE`. Also confirm the control profile still exists with its data intact (the restore and reconciliation did not over-erase), and that the journaled user cannot sign in (no user row, no session).
7. **Record evidence.** In the restored drill database write `ops.backup.restore` (`target_type = 'erasure_job'`, metadata `reason_code`/`scope`/`count` only; the operator break-glass event is separate); in the drill log record: journal count, re-erased count, `zero_residual: true`, elapsed time, operator, date, and the image tag (`postgres:16`). `ops.backup.restore` is an audit event, not a substitute for the drill record.
8. **Clean up.** Destroy the isolated containers and the pre-erasure dump; synthetic data only. Retain the drill record and, for the repository evidence, the test output.

**Automated form:** the M6 implementation carries the drill as an isolated database/dump test in the worker integration suite (synthetic data, disposable PostgreSQL 16 container); consult the M6 record for the exact workspace command and result. The manual procedure above is the authoritative replay if the automated form fails or must be repeated by hand.

**Failure criteria:** any journaled user still present in any checked table; a journal object that cannot be parsed or verified; a control profile missing or altered; a job not reaching `COMPLETE`; or `ops.backup.restore` missing. Any of these means the drill failed — do not promote a restore, fix the cause, and re-run.

## 5. Hosting-time switch checklist (journal and backups)

At provisioning (M7 and before production data), do not lift the journal off the filesystem implementation and load production data until:

- [ ] S3 bucket created in `ap-southeast-1` with **Versioning + Object Lock enabled at creation**; default retention **Compliance, 35 days**; Block Public Access; encryption (SSE-S3 or SSE-KMS chosen and recorded); lifecycle for noncurrent versions after 35 days.
- [ ] Journal-writer IAM role limited to `s3:PutObject` on `erasure/*`; no delete permission, no `BypassGovernanceRetention`; separate credential from backup/app credentials.
- [ ] The worker's `JournalStore` implementation is switched to the S3 Object Lock implementation and deployed: deterministic key `erasure/<userId>.json`, payload `{userId, erasedAt, version}` only, conditional create/version receipt recorded as `journal_version`, read-back verification.
- [ ] WORM verification: `GetObjectRetention` shows `COMPLIANCE` and `RetainUntilDate ≈ write time + 35 days`; `DeleteObject` (including with version id, and with admin/root) is denied; shortening retention/mode is denied; overwrite keeps the locked version; lifecycle does not delete before 35 days.
- [ ] Backups/PITR: Neon Launch with region `aws-ap-southeast-1`, 7-day history window, 30-day daily snapshot retention, residency confirmed; backup credential separate and unable to delete WORM objects.
- [ ] Resolve the 35-day journal retention vs 37-day (30 + 7) backup window gap and record the owner/legal decision (retention stays 35 days with an accepted residual window, or the journal retention is extended — a schema/ADR change if so).
- [ ] Run the hosted drill (next section) with a real journal object and record it.

## 6. M7 full PITR and hosted restore drill (gated on hosting)

**Gate:** this drill cannot run in M6 because there is no hosting provider, no PITR, and no Object Lock bucket. It is an M7 release gate (and repeats the M0 hosting gate) — do not mark it done until performed against the real providers.

**Procedure:**
1. Seed a staging environment (same providers/region as production, synthetic data only) and complete at least one real erasure so the Object Lock bucket holds a genuine journal object for an erased synthetic profile; record its retention metadata.
2. Point-in-time restore: restore a branch to a timestamp **before** the erasure (within the 7-day window) into an isolated instance that cannot serve traffic; confirm the pre-loss state contains the profile and recent data.
3. Negative time check: request a restore timestamp older than the 7-day window and confirm it is refused.
4. Snapshot restore: restore a scheduled snapshot older than 7 days and confirm integrity; verify 30-day retention.
5. Reconciliation: point the worker/reconciler at the restored isolated instance and the same Object Lock bucket; run [erasure.md](erasure.md) §7; record journal count, re-erased count and `zero_residual`.
6. Measure and record: elapsed restore time (RTO ≤ 4 h including reconciliation), observed RPO (≤ 15 min), backup region confirmation, WORM retention evidence, operator, date.
7. Write `ops.backup.restore` and attach the record to the release evidence. Test opening traffic only after zero-residual.

## 7. Restore promotion rules

1. **Isolation first.** Every restore starts in an isolated environment blocked from user traffic and from worker schedules other than the reconciliation runner.
2. **Never promote before reconciliation and zero-residual.** Reconciliation (all journal entries applied, acknowledged) and the zero-residual check must pass for every journaled user. No exceptions, including during an outage; an outage is preferable to resurrecting an erased profile.
3. **Journal survives with the restore.** Use the same journal store (bucket/directory) that holds the entries written before the backup/PITR point; do not restore the journal from a database backup.
4. **Record before promoting.** `ops.backup.restore` audit and a drill/incident record (journal count, re-erased count, zero-residual, elapsed RTO, observed RPO, operator, date) exist before traffic resumes.
5. **Respect the recovery window.** On hosting, restores are possible only within the 7-day PITR window and 30-day daily-copy retention; keep the 35/37-day gap decision in mind for restores near the window edge.
6. **Credentials stay separate.** Restore operations use the backup/owner path, never the running app's credential; the backup account cannot delete WORM journal objects.
7. **Report breach potential.** Any restore that exposed personal data or resurrected an erased profile before containment opens [breach-notification.md](breach-notification.md).
