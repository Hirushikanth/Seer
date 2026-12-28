# Seer — M4 Status and Evidence Register

**Date:** 29 December 2026 · **Baseline:** V0.2 · **Status:** **M4 complete and signed off** — engineering evidence is local and **automated**: CI run `52356696867` on `origin/main` at `9db9686` passed all **seven** jobs (including the first `worker-integration` run and the amended schema's first external proof: 5 migrations, 22 policies, parity OK), verified from the run logs. Deferrals in §6 remain visible and do not gate sign-off.

M4 "Money features" was executed as three parallel lanes over disjoint trees, following a recon that surfaced two owner gates, both decided this session: (1) the **budgets management screen** was scoped into M4's UI lane (it had no earlier home — the API has existed since M2); (2) the **frozen-schema amendment** was approved — the M0-frozen schema had NO policy allowing any application role to insert global fetched rate rows (`user_id IS NULL`), making the plan's "daily fetch and gap-fill job stores fetched rates" item unimplementable without an amendment. Lane structure: P (schema amendment + Frankfurter v2 provider + fetch job + worker integration harness) ∥ T (PRD §10 FX-policy integration spec) ∥ U (budgets + manual-rates screens) → merge → independent verification.

## 1. Commits on `main` (local, ahead of `origin/main` at `975ca2d`)

8 commits = the unpushed M3 CI-evidence docs commit (`4156d32`) + 7 M4 commits. All verified `Good` ED25519; linear; lane branches rebased then deleted; worktrees removed.

| Commit | Purpose | Lane |
|---|---|---|
| `4156d32` | M3 CI evidence + sign-off close (M3 record; held for this push) | M3 |
| `7dd5a86` | **Schema amendment**: `rate_insert_fetched` policy on `exchange_rates` (TO lifecycle_worker, INSERT-only, `user_id IS NULL AND source <> 'MANUAL'`) — the ONLY frozen-schema change since M0; schema suite 187→190; verify/parity 22 policies / 5 migrations | P |
| `49d5de9` | Frankfurter v2 rate provider behind a replaceable `RateProvider` interface, CBSL pinning for LKR pairs, typed errors, no-fallback-on-pinned-failure | P |
| `b511352` | Rate fetch job (daily + 30-day bounded gap-fill, singleton + per-pair advisory xact locks, `job_runs` lifecycle, `ops.job.failure` audit, insert-missing-only), worker entrypoint + config, worker integration harness (disposable PG16) | P |
| `1fe4756` | PRD §10 FX-policy integration spec: three worked examples + warning-state boundary matrix + FX-8 + lookup rules (7 tests) | T |
| `b3ede3a`,`52ae9c4`,`a5c4510` | Budgets screen (month selector, progress badges + accessible progressbar, uncovered warnings, create/edit/delete, archived read-only) + manual-rates screen (grouped list, add/delete, validation, shared-limit copy) + route smokes | U |

Diff scope vs `origin/main`: `apps/worker/**`, one API integration spec, `apps/web/**`, `schema/seer-v0.2.sql` (+2 lines — the policy), migration 5 (policy-only), `db/scripts/verify-schema.mjs`, `db/test/migrations.test.mjs`, `schema/tests/run.js`, `.env.example`, lockfile (workspace `pg` entry), the M3 docs commit. Nothing else.

## 2. M4 evidence register (plan rows; all graded by independent verification)

| M4 item | Status | Evidence highlights |
|---|---|---|
| Rate provider behind a replaceable interface; Frankfurter v2; CBSL for LKR; source on every rate; never silently substitute | **Done** | `RateProvider` interface + `FrankfurterRateProvider` (`providers=CBSL` — the real v2 parameter; the plan docs' "source parameter" wording returns 422 on v2); labels exactly `CBSL`/`FRANKFURTER`; pinned failure → typed `PINNED_SOURCE_UNAVAILABLE`, never a fallback request; unit contract-tests assert pinning per-pair for all 90 pairs and would fail on regression |
| Daily fetch + startup gap-fill using the recorded advisory lock; `user_id IS NULL` rows; never modify posted transactions or manual rates | **Done** | Singleton `seer:job:rate-fetch` + per-pair xact locks in one run transaction; `ON CONFLICT DO NOTHING` insert-only (no UPDATE/DELETE on `exchange_rates` anywhere in the worker); manual rows proven untouched (integration snapshot equality); gap-fill 30-day horizon, latest+1 resume, manual rows excluded from latest |
| Rate lookup rules (most recent ≤ date, manual wins, never later, stale-with-label, no invented conversion) | **Done (built M2, proven M4)** | `ledger-fx-policy` spec: fetched-most-recent, before-first 404, no inverse, manual same-date tie, later rate not applied retroactively |
| Manual rates API | **Done (M2)** | Re-proven green in the fresh 19/168 run |
| Supported currencies exactly the 10 seeded | **Done** | verify-schema asserts the exact set; `/meta/currencies` + both screens consume it |
| Manual-rate limits, BUD-4, warning states, one-per-month/category, archived rules, overall budgets | **Done** | 60/h shared bucket (429 + HMAC'd counters); FX-8 test (budgets keep LKR after reporting-currency change, new defaults USD); boundary matrix 79.99/80/99.99/100/100.01/86.12/83.325/negative→0% |
| Budget conversion at effective-date rate, FX-7 rounding, subtree, uncovered | **Done** | Worked example 3: `83.36` (unrounded-once; per-item rounding would give 83.37), `percentUsed "0.17"`; uncovered listed separately, no invented total |
| Three worked examples + warning boundaries on PG16 | **Done (report-level display deferred to M5)** | Example 1: exact 5 postings, stored rate `0.0033333333`, clearing balances +30000 LKR/−100 USD, later valuation 31000, FX-9 immutability. Example 2: 8-Jan lookup, manual 9-Jan recalculation, ledger unchanged. Example 3: full + partial. Deferred: net-worth/exchange-difference line, report surfaces, budget rate labels |
| Manual rates UI + budgets management UI (owner-scoped) | **Done** | 20 web tests; progress states with `aria-valuetext`; uncovered warning; payload exactness (strings only); edit sends only changed fields; delete 204 replay-as-success; axe + focus discipline |

**M4 gate** ("Multi-currency transfers, manual rates, budgets, warning states and historical FX examples match the policy"): **TRUE** on the fresh runs.

## 3. The schema amendment (owner-approved — recorded in full)

**The blocker:** `exchange_rates` has FORCED RLS with only manual-row policies; no application role could insert global fetched rows; `lifecycle_worker` needed the policy for the plan's fetch-job item. The owner approved exactly one policy. **Applied:** canonical schema +2 lines; migration `20261228000005_rate_fetch_policy` (policy-only); verify-schema 21→22 policies / 4→5 migrations + shape assertions; schema suite +3 assertions (187→190); `db/test/migrations.test.mjs` expectation +1. Lane P proved all four local suites green **before** writing any worker code.

**The BYPASSRLS ruling (verification §3, correcting my own dispatch premise):** the NOLOGIN role `lifecycle_worker` carries `BYPASSRLS` (required for M6 erasure), and the job's `SET LOCAL ROLE lifecycle_worker` lands on that bypass-capable role — so the new policy is **not the runtime gate** today (RLS is bypassed); it is executable documentation of intent, schema-parity-asserted, and real defense-in-depth if the role ever loses BYPASSRLS. Manual-row safety is currently enforced by job SQL discipline (insert-only, `user_id IS NULL`, `ON CONFLICT DO NOTHING`) plus integration assertions. Connecting as the login role without `SET ROLE` is not viable (NOINHERIT membership; `job_runs`/`audit_events` have forced RLS with no policies for non-bypass roles — the service-only-table design structurally requires assuming `lifecycle_worker`). **Ruling: keep `SET ROLE`; the login role's NOBYPASSRLS + no direct grants is the boundary.** Recorded caveat: two test names say "through the amended policy" where the runtime path actually succeeds via BYPASSRLS (policy shape asserted separately) — naming note, not a defect.

## 4. Local verification runs (29 December 2026, independent verifier's own runs)

- lint / typecheck / build: green (all workspaces).
- `npm test`: API 39 suites / **311**; web 26 files / **348**; worker 4 files / **24**; db 2.
- `npm run test:integration --workspace @seer/api`: **19 suites / 168 tests** (incl. the FX-policy spec) on disposable PG16.
- `npm run test:integration --workspace @seer/worker`: **1 file / 11 tests** (the new harness; disposable PG16) — first worker integration coverage.
- `bash schema/tests/run-pg16-docker.sh all`: schema **190/190**, concurrency **16/16**.
- `npm run db:check-pg16`: 5 migrations, `SCHEMA VERIFY OK` (22 policies), `SCHEMA PARITY OK`, roles, negative migrate P3018/42P07 (see §6 note 3).
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities.

**CI has not run on these commits.** Worker-integration CI wiring is NOT done at verification time (workspace script exists; `.github/workflows/ci.yml` was outside lane scope and unchanged) — a follow-up decision at the push gate. At the push gate the maintainer approved wiring it: an additive `worker-integration` job was added. The same gate corrected a leftover from the schema-amendment lane: its scope excluded `ci.yml`, so the existing `schema-suite` job's grep gate still said `187` while the suite now reports `190` — caught before any red run, and the maintainer authorized the `187`→`190` correction together with the wiring. The first CI run on the pushed commits executes the corrected gate and the new job.

## 5. Recorded decisions (rulings 1–15 from verification)

1. Owner gates: budgets UI in M4; one-policy amendment approved. 2. 90 ordered pairs (no inverse fallback) in 19 grouped requests. 3. Source labels `CBSL`/`FRANKFURTER`; `providers=CBSL`; no fallback on pinned failure. 4. 30-day inclusive gap-fill horizon; latest+1 resume; manual rows excluded. 5. Singleton + per-pair xact locks in the run transaction (crash rolls back the run row). 6. `job_runs` RUNNING row never externally visible (committed only with final status); same-key rerun attempts+1. 7. Partial failure commits valid rows, run FAILED, `ops.job.failure` with allowed metadata only. 8. Pair-lock skips are not failures. 9. Exponent-expanded rates; >10dp rejected, never rounded. 10. Worker pool max 2 / statement 30s / lock 5s / idle-in-tx 120s; owner-URL equality guard. 11. **QUESTIONABLE, corrected**: worker harness is workspace-script-only; root scripts and CI were NOT changed — CI wiring is an outstanding follow-up. 12. `db/test/migrations.test.mjs` expectation update necessary and report-approved. 13. **Clarified**: local `db:check-pg16` negative check = P3018/42P07; the CI `migrations` job's non-empty-DB check = P3005 — both accurate in their contexts; earlier records' P3005 references describe CI. 14. UI decisions: text `YYYY-MM` month input; local `validateRateString` (MoneyInput 4dp cap — foundation gap); local dialog/error copies (third duplication — promotion candidate); 10-segment progressbar with exact `aria-valuetext`; `Limit reached` vs `Over limit`. 15. Budget DTO rate-labeling gap pinned by exact key-set test (FX-7/FX-8 display wording unmet at DTO level — M5).

## 6. Deferrals and follow-ups

| Item | Owner | Target |
|---|---|---|
| ~~Worker integration suite not wired into CI~~ — **closed at the push gate**: maintainer approved the additive `worker-integration` job in `.github/workflows/ci.yml`; the same gate authorized the `schema-suite` `187`→`190` grep correction (left by the schema-amendment lane, caught before any red run); first CI run executes both | Orchestrator + owner | Done at M4 push gate |
| M5 report surfaces: net-worth + exchange-difference line (−LKR 1,000), January-report rate display, February-recalculation MANUAL label, Budget DTO rate/date/source fields | Plan (M5 is Reporting) | M5 |
| No API surface for FX clearing balances / exchange difference | Plan | M5 dashboard/reports |
| `MoneyInput` 4-decimal cap (rates can't use it); promote shared `ConfirmDialog`/`MutationErrorAlert`; "Over limit" copy test | Engineering backlog | Next foundation/polish pass |
| Worker range-mode: emit per-pair error when a pinned CBSL range response omits a requested pair; runbook note on transaction-held-during-fetch vs 120s idle-in-tx timeout | Engineering backlog | M6 worker hardening |
| Success-path zero-`ops.job.failure` audit assertion (code-proven only) | Test backlog | Next test pass |
| M1–M3 carried deferrals (Argon2 benchmark, trusted proxy, legal versions, browser E2E, lifecycle purges) | Prior records | Hosting / M6 / M7 |

## 7. Sign-off

1. ~~Push and verify CI green~~ — **done**: push `975ca2d..9db9686` (11 commits) on 28 December 2026; CI run `52356696867` green on **all seven jobs**, verified from logs: static (API 39/311, web 26/348, worker 4/24, db 2), schema-suite `RESULT passed=190 failed=0` (corrected gate), concurrency 16/16, migrations (5 migrations, 22 policies, `SCHEMA VERIFY OK`, `SCHEMA PARITY OK`, roles, P3005 negative), scans clean (gitleaks 77 commits no leaks, Semgrep 0 findings), api-integration 19 suites/168, and the **first-ever `worker-integration` run: 11/11** on the pinned postgres:16. One run per push event; conservation held.
2. **Decided at the push gate (recorded):** owner approved wiring the worker integration suite into CI now (additive `worker-integration` job) and authorized the `schema-suite` gate correction `187`→`190` — the amendment lane had left the grep at 187 because `ci.yml` was outside its allowed scope; the push-gate worker caught it BEFORE any red run (read-before-write). Second instance of the "lane scope boundary leaves a cross-cutting artifact stale" class (M3: gitleaks fixture); backlog note: derive the gate count rather than hardcoding it in `ci.yml`.
3. No other blockers; §6 deferrals do not gate M4. **M4 is complete; M5 (Insight and rights) may begin.**
4. This register's CI-evidence update is committed locally and intentionally left unpushed so it rides with the first M5 push (a docs-only push would trigger a full CI run — conserved per the owner's CI rule).
