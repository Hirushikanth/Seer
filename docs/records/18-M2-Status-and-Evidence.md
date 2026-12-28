# Seer — M2 Status and Evidence Register

**Date:** 29 December 2026 · **Baseline:** V0.2 · **Status:** **M2 complete and signed off** — engineering evidence is local (actual runs on this machine) and **automated**: CI run `52336047083` on `origin/main` at `2596b88` passed all six jobs, including the combined 16-suite `api-integration` run, with every fact verified from the run logs. Deferrals in §5 remain visible and do not gate sign-off.

M2 "Ledger core" was built by: a kernel lane (money/dates/JCS/idempotency/audit, serial on `main`) → three parallel build lanes in worktrees (transactions+posting engine ∥ accounts/categories/tags ∥ budgets/rates, disjoint file ownership) → a merge with the first combined run → an integration & hardening phase (wiring, drafts, history search, usage limits, cross-user RLS suite, application-level races) → independent verification (fresh skeptic, read-only). Every commit is SSH-signed, unattributed, linear on `main`.

## 1. Commits on `main` (local, ahead of `origin/main` at `5dc9fe8`)

| Commit | Purpose | Lane |
|---|---|---|
| `c1959f3` | Money, date and JCS canonicalization helpers | kernel |
| `d83c290` | Scoped idempotency protocol and ledger audit helper | kernel |
| `353977a` | Ledger and idempotency integration suites | kernel |
| `cbcede4` | Transaction validation and posting engine | transactions |
| `79215d9` | Transactions, reversal, refund and correction endpoints | transactions |
| `a8bee94` | Transaction posting, refunds, reversals, corrections tests | transactions |
| `80b03e1` | Accounts module with opening-balance posting | reference |
| `7b930b9` | Categories and tags ledger modules | reference |
| `208d282` | Accounts, categories and tags integration suites | reference |
| `483c835` | Budgets module with monthly progress | budgets/rates |
| `c92e610` | Manual exchange rates module | budgets/rates |
| `5e9a526` | Budgets and manual rates endpoint tests | budgets/rates |
| `f32e611` | Fix: reset shared exchange rates between ledger integration tests | integration |
| `f2d1f95` | Transaction drafts, history search and usage limits | integration |
| `4b144fc` | Wire ledger modules and expose supported currencies | integration |
| `9d49531` | Drafts, history search and usage limit tests | integration |
| `a9fb458` | Cross-user RLS and concurrency race suites | integration |

17 M2 commits + the unpushed M1 record commit `9f1cea1` = 18 ahead of `origin/main`. All verified `Good` ED25519 signatures; linear history, no merge commits; lane branches were rebased (linear) and deleted after merge; worktrees removed. Diff scope vs `origin/main`: `apps/api/**` + the M1 docs commit only — schema, migrations, CI workflow, web, worker untouched.

## 2. M2 evidence register (plan `docs/planning/06-Implementation-Plan.md` M2 rows)

All rows graded **DONE** by the independent verification pass (code + test bodies + fresh runs):

| M2 item | Status | Evidence highlights |
|---|---|---|
| Schema and migrations review | **Done** (frozen, no changes) | All M2 tables/triggers/constraints present in `schema/seer-v0.2.sql`; schema suite re-run **187/187**, concurrency **16/16** on fresh PG16 |
| Money type (decimal strings, never JS numbers; scale/bounds/zero/dates) | **Done** | `common/money.ts` (BigInt/string only), `common/dates.ts`, `decimal.ts`, `account.money.ts`; verifier grep: no `parseFloat`/`Number()` on money anywhere; integration tests for excess decimals (LKR/JPY), zero, bounds, user-TZ date edges |
| Posting Engine: opening balance, income, expense splits, both transfer templates | **Done** | `posting-engine.ts` + `entry-validation.ts` + `account.posting.ts`; opening balance: zero→nothing, card negative debt, negative others + warnings, one unreversed per account (`OPENING_BALANCE_EXISTS`); transfers: fee default/`"0"` waiver, cross-currency FX |
| Reversal (exact mirror, same date, copied FX, one per original, no reversal-of-reversal, blocked by unreversed linked refunds) | **Done** | `transactions.service.ts` reverse path; tests assert negated postings, FX copy, 409 `ALREADY_REVERSED`, 422 reversal-of-reversal, 409 `LINKED_REFUNDS_EXIST` |
| Refunds (linked/unlinked, per-category unreversed cap, original-category rule, reversal block) | **Done** | `validateLinkedRefund` (locks original `FOR UPDATE`); cap over unreversed refunds only; tests: 0.01-over cap, wrong category/date/currency, archived-category rules, `PURCHASE_REVERSED` |
| Corrections (one tx: `corrections` + reversal + same-type replacement, deferred constraints, rollback on mismatch) | **Done** | `correct` follows architecture §6.2 order; tests prove full rollback on type mismatch and on replacement validation failure; opening-balance replacement uses the same flow |
| Scoped idempotency — the 28 starred operations | **Done** | **Exactly 28 `@Idempotent` routes, scopes exact** (verifier enumerated at runtime from Nest metadata); full §5 protocol: check-first, replay byte-identical + `Idempotency-Replayed`, 409 different hash, expired delete-then-reuse, insert-last (all 24 call sites verified), post-failure re-check, 7-day expiry, cross-scope allowed, no key on non-starred |
| Audit for every ledger mutation, in-transaction | **Done** | `writeLedgerAudit` on the tx client in all 7 services; four rollback proofs (audit failure rolls the change back) across kernel/accounts/categories/transactions suites |
| Currencies + category/tag endpoints (immutability rules) | **Done** | 10 currencies seeded (schema); 15 built-ins per user (M1 signup); built-in refusal (rename/reparent/kind/archive/unarchive/delete), `system_key` immutable, kind/delete locked once used, cycle prevention, children-first archive, NFC tags, used-tag rename/delete blocked |
| API conventions (§4/§7, SE001–SE136, headers, pagination) | **Done** | Complete SQLSTATE map + named constraints; error envelope/request ID; cursor pagination for transactions `(effective_date, posted_at, id)` and drafts `(updated_at, id)` with 400 `INVALID_CURSOR`; history search per contract §8 (filters, escaping, subtree, absolute-amount matching) |
| PG16 suite rerun + cross-user API tests | **Done** | `cross-user-rls.integration.spec.ts`: all 8 resource types (account, transaction, category, tag, budget, manual rate, draft, correction) — foreign → 404, no state change, no leakage |
| Concurrency suite green against final engine | **Done** | `concurrency-races.integration.spec.ts`: 6 races over real HTTP/PG16 (linked refunds, reversals, post↔archive both orders, correction↔reversal, draft post, same-key concurrent) — one winner, clean loser errors, no partial state, no 500s |

**Defect found and fixed during the build (recorded for honesty):** the first combined integration run (merge phase) failed 2 tests — jest suites run sequentially against one shared disposable DB, and global `exchange_rates` rows (`user_id IS NULL`) seeded by one suite survived the test-state reset and contaminated later suites (invisible in each lane's isolated worktree). Fixed in `f32e611`: `resetLedgerTestState` now purges `exchange_rates`, and rate-absence assertions were made order-independent; the whole class was audited across all new suites.

## 3. Local verification runs (29 December 2026, independent verifier's own runs)

- `npm run lint`, `npm run typecheck`, `npm run build`: green (root + api/web/worker/db).
- `npm test`: API 36 suites / **300** tests; web 2; worker 2; db 2 — all green.
- `npm run test:integration --workspace @seer/api`: **16 suites / 146 tests** green on a fresh disposable `postgres:16` (migrations + roles provisioned per run).
- `bash schema/tests/run-pg16-docker.sh all`: schema **187/187**, concurrency **16/16**.
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities.
- M2 gate check ("all posting templates, corrections, refunds, reversals, idempotency and RLS pass on PostgreSQL 16 including multi-session races"): **TRUE on the verifier's own runs.**

**CI has not run on these commits** — the push gate is pending. The `api-integration` CI job already exists from M1 and will run the combined 16-suite suite.

## CI evidence (automated, `origin/main`)

Push `5dc9fe8..2596b88` (19 commits, one push event) triggered exactly **one** CI run — `52336047083` (<https://github.com/Hirushikanth/Seer/actions/runs/52336047083>, push, `main`, headSha `2596b88…`, 1m 18s, conclusion `success`). Per-job conclusions verified from the run logs:

| Job | Conclusion | Key log evidence |
|---|---|---|
| `static` (40s) | success | lint/typecheck/build green; API Jest `36 passed, 36 total` / `300 passed, 300 total`; web 2; worker 2; db node:test 2 pass / 0 fail |
| `schema-suite` (34s) | success | `RESULT passed=187 failed=0` |
| `concurrency-suite` (30s) | success | `RESULT passed=16 failed=0` |
| `migrations` (48s) | success | 4 migrations applied; `SCHEMA VERIFY OK` (27 tables, 24 forced RLS, 21 policies, 17 triggers, 20 functions, 5 roles, 50 audit event types); `SCHEMA PARITY OK`; 5 login roles provisioned, own-`SET ROLE` only; negative migrate `P3005` |
| `scans` (45s) | success | `found 0 vulnerabilities` (production, root + schema); full audit gate exit 0 (18 moderate dev-only, known); OSV-Scanner `No issues found`; gitleaks `no leaks found`; Semgrep `0 findings` on 205 files |
| `api-integration` (69s) | success | fresh pinned `postgres:16` service; 4 migrations applied; 5 roles provisioned; **`Test Suites: 16 passed, 16 total` / `Tests: 146 passed, 146 total`** |

CI conservation: one run per push event (not per commit); no `workflow_dispatch`, re-runs or job reruns. Non-blocking log observations: the known dev-only `glob`/`minimatch` moderates, `osv-scanner.toml` `ignoreUntil` deprecation warning, Prisma 8.0.1 availability notice, 4 npm install-script warnings (`@parcel/watcher`, `@prisma/engines`, `esbuild`, `prisma`) — all unchanged from M1; all jobs hit the primary setup-node cache key (no cache-save races this run).

## 4. Recorded decisions (37 rulings from independent verification; all CONSISTENT unless noted)

Kernel: (1) 2xx idempotency rows insert in-tx as the last statement; 4xx business failures record the canonical error body in a small post-rollback transaction — the only reading satisfying both "error bodies are stored" and "rolled-back transactions leave no row". (2) Replayed errors replay the stored `requestId` and `X-Request-Id` follows, preserving byte-identity. (3) Responses serialize via RFC 8785 canonical JSON so replays are byte-identical (jsonb key reordering defeated). (4) Non-integer JSON numbers in starred bodies → 422 (DTOs carry money as strings; only integers allowed). (5) A key on a non-starred endpoint is ignored (no catalogue code exists to reject it). (6) Request-hash preimage = `METHOD\npath\ncanonicalBody`, query stripped (starred endpoints take none). (7) **QUESTIONABLE, accepted**: an oversize stored response (>16 KB) rolls back and 500s; reachable by a valid transaction with very many tags — cap or 422 later. (8) Unarchive audited as `*.update` + `result_code: 'UNARCHIVED'` (catalogue has no unarchive actions; composite FK forbids inventing).

Reference: (9) No-op transitions (repeat archive, remove-absent opening balance) return 200, write no audit row, still record idempotency. (10) Opening-balance replace routes through the schema's correction flow; `OPENING_EQUITY` ledger rows created lazily per (user, currency). (11) Type/currency immutability enforced as unknown-field 422 (SE011 backs it). (12) `reportingValue`/`nextDueDate`/warning computations per contract DTOs. (13) Category kind/delete locked once used; rename/reparent still allowed (contract-literal). (14) Tag names NFC+trimmed; archived-unused tags renamable.

Transactions: (15) Reversal audited as `ledger.transaction.post` + `reason_code: 'REVERSAL'`. (16) **QUESTIONABLE, accepted**: correction audit targets the replacement only — architecture §6.2 wanted correction + both txn IDs in the audit event, but `audit_events` has one UUID `target_id` and the metadata allow-list has no ID keys; the response carries all three IDs. (17) Transfer semantics per contract (withdrawal-fee default, explicit `"0"` waiver, rate = received/(sent−fee) half-up ≤10 dp, source MANUAL). (18) Refund cap over unreversed refunds only; absent category maps to `REFUND_EXCEEDS_REMAINING`. (19) Reversals copy date/FX/postings, clear payee/notes/tags. (20) Corrections order: corrections row → reversal → replacement, one transaction.

Budgets/rates: (21) Progress = posted expense postings in the category subtree per month (fees count), recursive CTE, single half-up rounding in SQL, `uncovered` for missing-rate days, no inverse-pair fallback. (22) Budget PATCH `{}` = state-only no-op 200 (still audits `budget.update`). (23) Manual-rate POST+DELETE share one 60/h bucket, consumed before validation (fail-closed; invalid attempts consume quota — mirrors M1 auth). (24) Rate lookup: exact pair, latest `rate_date ≤ date`, manual wins ties, no inverse, 404 `RATE_NOT_FOUND`. (25) `exchange_rates.id` is bigint vs uuid audit/idempotency columns → rate audit rows carry `target_id = NULL`, idempotency rows `resource_id = NULL` (schema-consistent).

Integration: (26) Usage limits: all authenticated GETs count as reads (incl. M1); only ledger-surface non-GETs count as financial writes; guard order Session → Idempotency → Usage so replays/malformed keys never consume. (27) **QUESTIONABLE, accepted**: burst folded into the fixed minute window (sustained ceiling 310 reads / 70 writes per minute); env-configurable, tests use burst 0. (28) Failed draft post leaves the draft intact (4xx replayable). (29) Draft save validation is structural; domain validation at post time (contract-literal). (30) Draft post writes only `ledger.draft.post` audit (architecture says "the audit event", singular). (31) 90-day expiry: expired = 404/list-excluded; purge is M6. (32) Keyset cursors not user-bound; queries user-scoped under RLS. (33) History search: currency alone allowed, future `to` → 422, ILIKE literal escaping. (34) `GET /meta/currencies` = `{ items: [{ code, decimalPlaces }] }` in seed order, public under `app_auth`. (35) **QUESTIONABLE, accepted (deferred)**: per-module `DatabasePools` left unconsolidated — up to ~60 possible connections vs ~10 consolidated, and §9.2 statement/lock/idle-in-transaction timeouts are not set in `DatabasePools` (pre-existing M1 pattern); consolidate before M3/load testing. (36) Application-level races live in the API integration suite, not `schema/tests/concurrency.js` (literal extension would violate the frozen-schema scope; the 16-check schema suite remains green) — intent met. (37) The M1 sign-in minute-rollover flake carried (did not occur in the verification run).

## 5. Deferrals (visible, with owner and target)

| Deferral | Owner | Target |
|---|---|---|
| Database pool consolidation + `statement_timeout`/`lock_timeout`/`idle_in_transaction_session_timeout` in `DatabasePools` (~60 vs ~10 connections; §9.2 sizing) | Engineering backlog | Before M3 load testing / hosting |
| Oversize-response path: cap tag count or return 4xx instead of 500 for >16 KB stored responses | Engineering backlog | M3 (with UI entry constraints) |
| Lifecycle purges for 7-day idempotency keys and 90-day drafts (currently lazy: expired keys deleted on reuse, expired drafts read as 404) | Plan (lifecycle worker) | M6 |
| Test hardenings: explicit replay-does-not-consume-usage test, burst>0 integration test, ledger-route CSRF-invalid test, replace the two non-existent `GET /categories/{id}`/`GET /tags/{id}` cross-user assertions with real route checks, and the M1 sign-in minute-rollover timeout fix | Engineering backlog | M3+ test passes |
| Argon2id host benchmark, trusted-proxy IP normalization, published legal versions, browser E2E | Carried from M1 record (§5 there) | Hosting / M7 |
| Effort re-estimation (plan says re-estimate after M2) | Orchestrator/owner | Before M3 planning |

## 6. Anomalies / deviations to remember

- Lane merge used in-worktree rebases onto `main` (linear; no merge commits); lane branches deleted after merge; worktrees removed after the integration phase's fully green run.
- The verification pass found **no blocking defect** — the only mid-build defect (cross-suite rate contamination) was found by the merge phase's first combined run and fixed before integration work.
- Jest integration suites run `--runInBand` (sequential) against one shared disposable DB — the contamination class this milestone hit; resets must purge every shared/global table a suite touches.
- `AuthModule` does not export its session wiring; `IdempotencyModule` re-provides and exports `SessionGuard`/`SessionService` (M1 structural gap, worked around without touching `src/auth/**`).
- Architecture §6.2 vs audit schema: correction events cannot carry all three IDs (single `target_id`, no ID metadata keys) — decision 16.
- Effort note for re-estimation: M2 was estimated 10–13 focused dev-days; it was executed across 28–29 December 2026 in one orchestration (kernel → 3 parallel lanes → integration → verification), including one merge-phase defect and no verification-phase blockers.

## 7. Sign-off

1. ~~Push `main` to `origin` and verify CI green~~ — **done**: push `5dc9fe8..2596b88` on 28 December 2026 (owner-approved gate); CI run `52336047083` green on all six jobs, verified from logs (§ CI evidence).
2. No other blockers; §5 deferrals do not gate M2. **M2 is complete; M3 (Daily use) may begin.**
3. This register's CI-evidence update is committed locally and intentionally left unpushed so it rides with the first M3 push (a docs-only push would trigger a full CI run — conserved per the owner's CI rule).
