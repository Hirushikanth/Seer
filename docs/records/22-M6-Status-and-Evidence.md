# Seer — M6 Status and Evidence Register

**Date:** 30 December 2026 · **Baseline:** V0.2 · **Status:** M6 engineering complete and independently verified **READY WITH RECORDINGS** (local evidence: actual runs on this machine). The CI run on `origin/main` is pending the push gate — as with M1–M5, sign-off requires that run green on PostgreSQL 16, verified from the run logs.

M6 "Trusted-device recovery, deletion and lifecycle" — the milestone where `lifecycle_worker`, `eraser` and `audit_maintenance` finally go to work — was executed as four parallel lanes over disjoint trees (A: auth lifecycle API ∥ B: erasure worker pipeline + drill ∥ C: lifecycle web ∥ D: runbooks + ADR-018), following a recon that surfaced **three owner gates, all decided before dispatch**: (1) the WORM journal is implemented behind a `JournalStore` interface with a filesystem implementation now, real Object Lock bucket at hosting (ADR-018); (2) runbooks and alert specifications written now, alert-delivery wiring deferred to hosting; (3) a local logical-restore drill in M6, full PITR drill at hosting/M7. Verification returned **BLOCKED** with one behavioral defect (D1: trusted-device expiry was a fixed 90 days from creation, not the PRD's "90 days unused") and one docs/implementation mismatch (D2: journal-object purge wording); a fix lane closed both with tests. **Zero schema changes** — the schema, migrations, verify/parity expectations and CI workflow are untouched; every M6 audit action already existed in the seeded 50-type catalog.

## 1. Commits on `main` (local, ahead of `origin/main` at `9e4f84c`)

10 commits = the unpushed M5 CI-evidence docs commit (`36a9124`) + 9 M6 commits. All `Good` ED25519; linear (lane branches rebased then deleted; worktrees removed).

| Commit | Purpose | Lane |
|---|---|---|
| `36a9124` | M5 CI evidence + sign-off close (held from M5, rides with this push) | M5 |
| `37f6c05` | Auth lifecycle API: trusted-device create (reauth-gated, hashed token), device-reset state machine (request/status/complete/cancel, gate ordering, SQLSTATE backstops), cancellation hooks, real `pendingDeviceReset` in SessionView, `POST /profile/deletion` | A |
| `1c5077b` | Worker: erasure pipeline (scan → journal → erase → ack with `FOR UPDATE SKIP LOCKED` + advisory singleton locks + `job_runs` heartbeats + backoff), retention purges, audit retention (`audit_maintenance`), expiry sweep, filesystem `JournalStore`, restore drill, M4-carried fixes (range-mode per-pair error, zero-audit success assertion) | B |
| `0d23af6` | Web: real trusted-devices management, in-every-session reset banner, reset request/status/cancel/complete, real close-profile flow (warning + confirm string + grace/suspension/`deletionCancelled` states), shared `ConfirmDialog` promotion (M4-carried), shared `ReauthDialog` | C |
| `ef039e8`,`2634b09`,`7953983` | ADR-018 (JournalStore abstraction, honest non-WORM limits, drill + alert gates); nine-alert runbook set with detection-today/first-response/escalation; docs index | D |
| `44cc36e` | **D1 fix**: slide `expires_at` on device use (PRD AUTH-6 "90 days unused") + reissue the device cookie; sliding/expiry tests | fix |
| `16ac4b1` | **D2 fix**: journal purge wording corrected in ADR-018 + erasure runbook (worker purges DB rows; object deletion is hosting-time bucket lifecycle); stale worker env sentence fixed | fix |
| `3dd2f4f` | `.env.example`: the three M6 auth-limit overrides with contract defaults | fix |

Diff scope vs `origin/main`: `apps/api/**`, `apps/worker/**`, `apps/web/**`, `docs/runbooks/**`, `docs/planning/05-ADRs.md`, `docs/README.md`, `.env.example`, `apps/worker/package.json` (drill script entry only; no dependency added, lockfile unchanged). **No schema/, db/, .github/ changes.**

## 2. M6 evidence register (plan rows; graded by independent verification)

| M6 item | Status | Evidence highlights |
|---|---|---|
| Remember-this-device (32-byte hashed token, 90 days **unused**, never a session, name/platform, list/revoke) | **Done after D1 fix** | Token SHA-256-hashed only; `SessionGuard` reads only the session cookie, `DeviceAuthGuard` only the device cookie — separate tables and guards, proven by integration; expiry now slides on actual device-cookie use (`resolveDevice` updates `expires_at = now + 90d` in the resolution transaction) and the cookie is reissued on non-revoking device-authenticated responses; unused devices still expire 90 days after creation (lazy rejection, tested); `current` marking by constant-time hash comparison |
| Device reset request (one PENDING/user, 48h, 7d, 5/device + 20/address/hour with 1-hour block, banner) | **Done** | Partial unique index + user row lock; contract-exact gate ordering; 429 + `Retry-After` + blocked-never-increment integration-proven; persistent non-dismissible banner in the AppShell whenever `pendingDeviceReset` is PENDING (contract offers no dismissal state) |
| Cancellation (PASSWORD_SIGNIN / RECOVERY_CODE / REAUTH_SESSION, reason + audit) | **Done** | All three paths in the same transaction as their flows, `cancel_reason` + `cancelled_by_session_id` enforced by schema constraints; `RESET_CANCEL_DENIED` for too-new sessions integration-proven |
| Atomic completion (password, COMPLETED, revoke sessions+devices, reissue codes, audit — one transaction) | **Done** | All writes inside one `withAuthTx` with `FOR UPDATE` on the user; Argon2 runs before the transaction (a hash failure holds no lock, writes nothing); fault-injection unit test asserts full rollback via an in-test transactional fake (rollback simulation noted honestly — actual rollback relies on PostgreSQL's guarantee); untouched-state snapshots proven on gate failures |
| Expiry job (PENDING → EXPIRED, trigger-enforced) | **Done** | `expiry-sweep` bounded `FOR UPDATE SKIP LOCKED`; SE117 timing proven both ways in integration |
| Profile deletion (password, warning, reauth, no idempotency, app_auth, 30-day grace, revocations, grace sign-in cancels + fresh codes + session, 423 suspended) | **Done** | Full matrix integration-proven incl. grace sign-in cancelling BOTH deletion and a pending device reset with fresh codes + session + both audits; supplied `Idempotency-Key` ignored with zero rows; 3/user/hour; M1's existing suspension machinery regression-checked |
| Worker + heartbeats + locks + SKIP LOCKED: scan (race-safe) → journal (idempotent, receipt) → eraser (one tx, `eraser` role) → reconciler (read-back before COMPLETE) | **Done (WORM backend deferred to hosting — ADR-018)** | All four stages with `job_runs` heartbeats, stale-RUNNING FAILED marking, `ops.job.failure`; scan-vs-cancel race proven (locked row → scan skips; due profile cannot be cancelled — SE004); journal determinism: version derived from `(userId, requestedAt)`, lost-ack retry accepted by conditional create (integration simulates it); eraser only via its dedicated pool (lifecycle pool provably cannot call `erase_user_data` — 42501); reconciler verifies key/version/payload before COMPLETE |
| Retries/backoff, attempts + last_error, stuck states | **Done** | 60s·2^(n−1) capped 6h, mirrored in SQL; stuck states surface via `erasure_jobs.attempts/last_error` + `job_runs` + failure audits, consumable by the runbook |
| Retention purges (30d/30m/7d/90d/12mo/35d, bounded batches, lazy expiry) | **Done** | All rules + guard triggers SE131/SE133 integration-proven; lazy expiry verified at five read/write points (sessions, devices, resets, idempotency, drafts) — a missed run never serves stale rows |
| Audit retention (audit_maintenance, >12 months only) | **Done** | Dedicated pool + `SET LOCAL ROLE audit_maintenance`; SE122 guard proven; `job_runs` written via the lifecycle pool (correct grant split) |
| Monitoring, alerts, runbooks (nine alerts) | **Done (alert delivery deferred to hosting)** | Each alert: trigger/threshold, detection today (real SQL), first response, escalation, resolution; derived thresholds explicitly marked for owner confirmation |
| Restore drill | **Done (logical-only; PITR at hosting/M7)** | **Independently re-run by verification**: 3 journal entries, 1 absent+COMPLETE recorded, 2 resurrected users re-erased + acknowledged, zero-residual PASS (real SQL over 16 user tables + users + audit identity), control user present, `ops.backup.restore` written, containers cleaned in `finally` |

**M6 gate** ("trusted-device recovery, deletion and lifecycle work end to end with safety checks"): **TRUE** on the fresh runs, after the D1/D2 fixes.

## 3. The three owner gates (recorded)

1. **JournalStore + filesystem now, Object Lock at hosting** (ADR-018): interface semantics (deterministic key `erasure/<userId>.json`, payload exactly `{userId, erasedAt, version}`, conditional create, same-version retry accepted, receipt before JOURNALED, read-back before COMPLETE) verified by independent code reading; the filesystem store is honestly non-WORM (no delete — deliberate), must never hold production data, and the ADR carries the hosting-time switch checklist. **Erasure guarantee until hosting rests on protocol, not storage immutability.**
2. **Runbooks now, alert wiring at hosting**: nine alerts covered; deferral recorded in ADR-018 §4 and the runbook index.
3. **Local logical drill now, full PITR at M7/hosting**: drill evidence above; ADR-018 §5 + `backup-restore.md` §6.

## 4. Local verification runs (30 December 2026 — independent verifier's own runs, then fix-lane re-runs)

- lint / typecheck (root, all workspaces) / builds: green.
- `npm test`: API **52 suites / 432**; web **36 files / 453**; worker **6 files / 46**; db 2.
- `npm run test:integration --workspace @seer/api`: **24 suites / 209** on disposable PG16.
- `npm run test:integration --workspace @seer/worker`: **2 files / 21**.
- `bash schema/tests/run-pg16-docker.sh all`: schema **190/190**, concurrency **16/16** — proof M6 changed nothing at the schema level.
- `npm run db:check-pg16`: 5 migrations, 22 policies, `SCHEMA VERIFY OK`, `SCHEMA PARITY OK`.
- `npm audit --omit=dev --audit-level=high`: 0.
- `npm run drill:restore --workspace apps/worker`: green (captured output in §2 row 12).

**CI has not run on these commits** (10 ahead of `origin/main`). No CI wiring change is needed: all M6 suites run inside the existing 7 jobs.

## 5. Recorded decisions (verification rulings + lane rulings)

1. **D1 ruled a defect, not a design choice**: "90 days unused" (PRD AUTH-6, contract, UI copy, code comment) was implemented as fixed 90 days from creation — fixed per the PRD (slide on use + cookie reissue) rather than amending the requirement. Caught by independent verification's row-1 probe.
2. **D2 fixed as docs**: the worker purges completed `erasure_jobs` DB rows 35 days after acknowledgement; journal-object deletion is a hosting-time Object Lock bucket lifecycle concern; the filesystem store deliberately has no delete. ADR-018 and the erasure runbook now say exactly this.
3. **35 vs 37 days — owner ruling required before production load (not an M6 blocker)**: plan/architecture say 35 days after acknowledgement while backups are 30d daily + 7d PITR (= 37d worst case). Code implements 35 (with the schema trigger); the gap is honestly documented in the runbook, backup-restore.md and ADR-018. Extending would need a schema/ADR change.
4. **Object Lock clock vs acknowledgement-based retention — owner ruling at hosting**: hosted Object Lock retention runs from object write; DB purge runs from ack. Since ack ≥ write, the job row outlives the object. To be dispositioned on the hosting checklist.
5. **Defensive-only web error copies**: `RESET_ALREADY_PENDING` (the user-row lock returns the existing PENDING with 202, so the partial index cannot fire) and `DELETION_GRACE_ENDED` on `POST /profile/deletion` (SE004 cannot fire on that path) are unreachable through the API today; kept as defensive copy per the contract catalogue. `DELETION_STATE_CONFLICT` is reachable only under a true concurrent double-deletion race.
6. **Deletion validation order**: reauth (403) → rate limit (429) → body/confirm (422) → password (401) — a malformed body never triggers password hashing. Documented in tests.
7. **Device-reset serialization**: user-row lock + residual `one_open_device_reset` 23505 race mapped to 409 as a contract-sanctioned backstop.
8. **Atomicity test honesty**: the fault-injection test simulates rollback with an in-test transactional fake; actual rollback relies on PostgreSQL's transaction guarantee (no production hooks added).
9. **Worker rulings** (lane B): backoff 60s·2^(n−1) cap 6h (attempts cumulative, last_error cleared on success); batch bounds (scan 100, journal/eraser/ack 50, sweep 500, purge 500×20); run keys = UTC hour (sub-daily) / UTC date (daily); `guard_device_reset` has no role restriction on EXPIRED (only SE117 timing) so the sweep may expire resets; `privacy.erasure.complete` written with NULL target so no audit row references an erased user; audit-retention job_runs written via the lifecycle pool because `audit_maintenance` lacks those grants.
10. **Web rulings** (lane C): banner persistent by contract (no dismissal state); reauth handled by a shared `ReauthDialog` (rotate CSRF → refresh session → retry); device-auth calls isolate session events so a missing device cookie doesn't sign the user out; deletion success and reset completion require explicit "Continue to sign in" acknowledgement.
11. **M4-carried worker fixes legitimately in lane B** (not scope creep — record 21 line 84): range-mode per-pair `PINNED_SOURCE_UNAVAILABLE` error; success-path zero-`ops.job.failure` assertion.
12. **Design observation (not a defect)**: re-clicking "remember this device" in the same browser creates a second device row (neither marked current via the old cookie); multiple devices per browser are permitted by design.

## 6. Deferrals and follow-ups

| Item | Owner | Target |
|---|---|---|
| Real WORM Object Lock `JournalStore` backend (S3 ap-southeast-1, compliance mode 35d, IAM, lifecycle); filesystem store must never hold production data | Owner / hosting provisioning | Hosting (M7 gate) |
| Alert-delivery sink wiring; manual-detection runbooks operational now | Owner / hosting | Hosting |
| Full PITR + hosted Object Lock restore drill (RTO ≤4h, RPO ≤15min) | Owner / hosting | M7 release gate |
| 35 vs 37-day retention arithmetic; Object Lock clock vs ack | Owner/legal + hosting | Before production load (hosting checklist) |
| Derived alert thresholds confirmation (retry spike, auth 429, token incident, DB saturation) | Owner | Hosting |
| HTTP-level integration tests for the race-only codes (`DELETION_STATE_CONFLICT`) — noted as test gaps, defensive codes recorded | Test backlog | Next test pass |
| Pool factories return plain `pg.Pool` (no role-typed wrapper; URL equality checks only) — misuse prevented by wiring discipline, not the type system | Engineering backlog | Hardening pass (optional) |
| M1–M5 carried deferrals (Argon2 benchmark, trusted proxy, legal versions publication, browser E2E incl. contrast/focus-move/download, MoneyInput 4dp cap) | Prior records | Hosting / M7 |
| ADR-018's 35-vs-37-day pre-provisioning open item | Owner | Hosting |

## 7. Open items before M6 can be signed off

1. Push `main` to `origin` (owner gate; carries the M5 record commit + 9 M6 commits + this record) and verify CI green on all seven jobs from the run logs. Expected: static (API 52/432, web 36/453, worker 6/46, db 2), schema-suite 190/190, concurrency 16/16, migrations (5 migrations, 22 policies, P3005), scans clean, api-integration 24 suites/209, worker-integration 2 files/21. **No CI workflow change is required.**
2. The D1/D2 incident is the fourth instance of the "verification catches what green suites hide" class — this time a behavioral probe (row 1 read against the PRD, not just the code) rather than a cross-layer shape audit. Both were caught before the push; both fixed with regression tests. The verification lane's row-by-row PRD cross-reading stays mandatory.
3. No other blockers; §6 deferrals do not gate M6 sign-off.
