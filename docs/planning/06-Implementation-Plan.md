# Seer — Implementation Plan

Hirushikanth Vidyanandan · V0.2 · 27 December 2026

V0.2 replaces the V0.1 plan. All seventeen ADRs (001–017) are accepted, and `docs/planning/07-API-Contract.md` is the accepted interface contract. Security and testing planning is in `docs/planning/08-Security-and-Testing-Strategy.md`. Both behaviour decisions were resolved on 28 December 2026: D1 was revised to a limited built-in password check (reject a password containing the username or matching a small built-in list of obvious common passwords), and D2 (per-username recovery-code block) was dropped. The scope now includes database roles and row-level security, the durable erasure protocol, background jobs with locking, browser security controls, the full audit catalogue and rate-limit matrix, PostgreSQL 16 verification, privacy work and the accepted sleeping free-tier behaviour under ADR-017. Effort below reflects that scope.

**How to read the numbers.** Effort is focused developer-days (8-hour days including tests, test porting, review and document updates, excluding learning time and scope changes). Ranges are estimates, not commitments. The milestone totals are **69–91 days**, plus a **20% contingency of 14–18 days**, giving **83–109 focused developer-days**. At 20 hours a week (about 2.5 focused days) that is roughly **33–44 calendar weeks**; at 10 hours a week (about 1.25 focused days) it is roughly **66–87 weeks**. Calendar dates depend on weekly available time, which is not fixed yet. Re-estimate after M0 and again after M2, when the database and posting work are actually measured.

All milestones are cumulative. Do not begin M3 screens until M2 database gates pass on PostgreSQL 16.

## Milestones

| Milestone | Modules | Effort (dev-days) | Done when |
|---|---|---|---|
| M0 Foundation, database gates and privacy baseline | Setup, Operations, Database | 5–7 | PostgreSQL 16 CI runs the schema suite and concurrency tests green; hosting, backups, WORM bucket and terms confirmed; first restore drill and baseline privacy records exist |
| M1 Identity and sessions | Identity, Audit | 9–12 | Sign-up, sign-in, sessions, CSRF, recovery codes and password change pass security, rate-limit and enumeration tests |
| M2 Ledger core | Ledger, Audit | 10–13 | All posting templates, corrections, refunds, reversals, idempotency and RLS pass on PostgreSQL 16 including multi-session races |
| M3 Daily use | Ledger, web | 10–13 | Accounts, categories, tags, drafts, entries, corrections and history search work end to end from the UI |
| M4 Money features | Currency, Budgeting | 9–12 | Multi-currency transfers, manual rates, budgets, warning states and historical FX examples match the policy |
| M5 Insight and rights | Reporting, web | 8–11 | Dashboard, reports, exports, privacy pages and self-service data rights work with safety checks |
| M6 Trusted-device recovery, deletion and lifecycle | Identity, Lifecycle, worker | 10–13 | Device recovery, deletion/erasure protocol, WORM journal, worker jobs, retention purges and restore reconciliation pass drills |
| M7 Release and assurance | All | 8–10 | Security, load, accessibility, restore and legal/privacy reviews pass; every PRD acceptance criterion passes on PostgreSQL 16 |
| **Base total** | | **69–91** | |
| **Contingency (20%)** | | **14–18** | |
| **Total including contingency** | | **83–109** | |

Outstanding gates that must close before or during M0 are listed at the end of this document.

**Pre-implementation verification (27 December 2026).** The schema harness was run on Docker Desktop's `postgres:16` (PostgreSQL 16.16, official image, Linux aarch64) before M0 begins. `../../schema/tests/run.js` with `DATABASE_URL` set passed **187/187** assertions, and the multi-session `../../schema/tests/concurrency.js` passed **16/16** checks (the races and isolation checks listed in M0 below). PGlite also passes 187/187. Saved outputs: `../../schema/tests/test-output.txt`, `../../schema/tests/test-output-pg16.txt`, `../../schema/tests/test-output-pg16-concurrency.txt`. This closes the local PostgreSQL 16 evidence gap only, not M0: CI, application code, hosting, WORM, restore drills and the owner-led legal review remain.

## M0: Foundation, database gates and privacy baseline

- [ ] Create the repository, web app (React/Vite/TypeScript/Tailwind/TanStack Query), NestJS API and small worker process in one codebase
- [ ] Set up local PostgreSQL 16, Prisma and hand-written SQL migrations for the Appendix A schema; keep roles, triggers, RLS policies and composite/deferred constraints in SQL migrations
- [ ] Add CI with a pinned `postgres:16` service and Node/PostgreSQL/Prisma versions; CI loads the schema on an empty database and fails on error. Run the single-connection suite and the concurrency suite on separate fresh `postgres:16` containers/clusters because the five role names are cluster-wide.
- [ ] Run the 187 database assertions in `../../schema/tests/run.js` on PostgreSQL 16 in CI (`DATABASE_URL=... npm run test:pg`; the harness uses `pg` when `DATABASE_URL` is set and PGlite otherwise)
- [ ] Run the multi-session suite `../../schema/tests/concurrency.js` (`npm run test:concurrency`) in CI on a fresh PostgreSQL 16 cluster and extend it with the application-level races as the Posting Engine and worker are built: two simultaneous linked refunds against one purchase; two simultaneous reversals; posting versus account archive in both orders; correction racing a reversal; same idempotency key posted twice; simultaneous device-reset completion; erasure job claim racing with deletion cancellation; lifecycle_worker purge racing with acknowledgement
- [ ] Keep the isolation tests green in CI and extend them for the API: missing or blank `app.user_id` returns no tenant rows; a pooled connection cannot retain a previous user's context; `app_auth` has no financial-table grant; `eraser` function cannot be executed by `app_user`; no role can escalate to `eraser` or `lifecycle_worker` (current coverage: `../../schema/tests/run.js` role checks and `../../schema/tests/concurrency.js` checks 15–16)
- [ ] Create production login credentials that are members of exactly one NOLOGIN role each (`app_user`, `app_auth`, `lifecycle_worker`, `eraser`, `audit_maintenance`); migrations use a separate owner credential
- [ ] Configure linting, unit/integration test runners, dependency scanning and secret scanning
- [ ] Confirm hosting under ADR-017: the owner intends to use free-tier hosting where it qualifies; sleeping and cold starts are accepted, but commercial use must be permitted and the required region, backup/PITR and Object Lock retention must be present. If no free tier qualifies, record the compliant paid fallback. Target web/API region `sin1` or equivalent, PostgreSQL 16 `ap-southeast-1`, backup/PITR in the same region, Object Lock/WORM bucket in the same region; record plans, prices, retention, accepted sleep/job limits and processors
- [ ] Enable encrypted daily backups (30 days) and point-in-time recovery (7 days, RPO ≤ 15 minutes), plus the erasure journal bucket with 35-day Object Lock retention; run a first backup/PITR restore drill into an isolated instance and record results
- [ ] Write the threat model (trusted-device takeover, lost credentials, RLS/role escape, CSRF/XSS/session theft, Argon2id exhaustion, provider or backup compromise, restore resurrection) and the data map and retention schedule (PRD section 13)
- [ ] Start the Data Protection Management Programme: records of processing, complaints channel, breach identification/notification runbook to the Authority, annual review calendar, section 20 DPO assessment
- [ ] Prepare processor agreements and the selected section 26 cross-border instrument with transfer risk assessments for the owner's legal review; draft the versioned privacy notice and privacy contact channel; confirm current Gazette Extraordinary No. 2498/16 commencement dates

Deliverable gate: CI is green on PostgreSQL 16 with the full schema suite, concurrency tests and a first restore drill recorded.

## M1: Identity and sessions

- [ ] Implement `users` and settings tables' behaviour: signup with unique lowercase username, 18-or-over affirmation timestamp, current terms and privacy notice versions (stored), no email/phone
- [ ] Normalize usernames/passwords with NFC; enforce username pattern and password length 15–64 Unicode code points with spaces allowed, no composition rules, no trimming or silent truncation; whenever a password is set (sign-up, recovery reset, device-reset completion, password change), reject with 422 `VALIDATION_FAILED` if it contains the username case-insensitively or equals an entry in a small built-in list of obvious common passwords; never log or echo the password
- [ ] Argon2id (v1.3) with benchmarked parameters starting at 64 MiB, 3 iterations, parallelism 1; record the benchmark on the target host; cap concurrent hash computations (initially 2) and return 429 with `Retry-After` when the permit wait exceeds 100 ms
- [ ] Shared `sign_in_attempt_buckets` for known and unknown usernames keyed by HMAC of username and network address; after 5 consecutive failures delay progressively `min(2^(n-4), 900)` seconds with ±20% jitter; reset on success or 30 minutes without failure; attempts during a delay do not increment; return 429 with `Retry-After`
- [ ] Address-level limits: sign-up 5/hour and 20/day; sign-in 30/minute and 300/hour; blocked requests do not increment counters; document sign-up username enumeration as the accepted exception
- [ ] Server-side sessions: 32-byte random token, SHA-256 hash only, 7-day idle and 30-day absolute expiry, new session on sign-in, **in-place** token and CSRF rotation on reauthentication/password change preserving `created_at`, `__Host-` Secure HttpOnly SameSite=Lax cookie, `sessions.csrf_token_hash` and per-session reauthentication timestamp
- [ ] CSRF: derive the CSRF token as `HMAC-SHA-256(serverKey, sessionToken)` and store its SHA-256 hash; `GET /api/v1/session` re-derives and returns it to the same-origin app; unsafe authenticated requests require matching `X-CSRF-Token`; all unsafe requests require same-origin `Origin`; pre-auth credential endpoints require `Origin` because they have no session token
- [ ] Role boundaries: identity/security routes and credential writes use `app_auth` (including session resolution, rate limits, privacy-request insert and category seeding); financial/reporting/settings/export routes use `app_auth` to resolve the session then `app_user` with `app.user_id` and column-limited `users` access for the work
- [ ] Browser headers and policy on HTML and API responses: HSTS, self-only CSP (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self'; manifest-src 'self'`), nosniff, no-referrer, Permissions-Policy, COOP/CORP; no inline scripts/styles or third-party scripts; run CSP report-only first then enforce
- [ ] Recovery codes at signup: about 10 codes, 16 random bytes each shown once as 26 case-insensitive Base32 characters, peppered HMAC-SHA-256 stored; immediate password reset on use; rotate and reissue the full set after use, password change, device-recovery completion or deletion cancellation; limit to 30 failed entries per address in rolling 24 hours with a 1-hour block (no per-username block); record failures with keyed username and address hashes for detection, dummy verification, generic responses
- [ ] Reauthentication, password change and recovery-code regeneration: limits 5 per session per 15 minutes and 20 per address per hour; on success rotate the session, revoke other sessions and all trusted devices, revoke and reissue recovery codes, audit
- [ ] List and revoke sessions and trusted devices (trusted device creation comes in M6)
- [ ] Audit events for all Identity actions in the architecture coverage matrix, with outcome, request ID, keyed address hash and allow-listed metadata; success events commit with the change; failed auth events are best-effort with unchanged responses
- [ ] Tests: timing/response equivalence for known vs unknown usernames on sign-in and recovery; 429 and `Retry-After`; header, cookie and CSRF browser tests; cross-user session tests; no secret in logs

## M2: Ledger core

- [ ] Create and review the Appendix A schema and migrations: accounts, categories, tags, ledger_accounts, transactions, transaction_drafts, postings, transaction_tags, budgets, exchange_rates, idempotency_keys, corrections, audit and identity tables, all triggers and constraints
- [ ] Money type: decimal strings in JSON, decimal library parsing, unconstrained `numeric` in PostgreSQL, never JavaScript numbers; reject excess decimal places, zero postings, out-of-bound amounts and dates outside 1 January 2000 to today in the user's time zone
- [ ] Posting Engine for opening balance (zero creates nothing; card must be negative debt; negative cash/bank/e-wallet allowed with warning; one unreversed opening balance per account), income, expense (split categories allowed) and both transfer templates
- [ ] Implement reversal: exact mirror, same effective date, copied FX fields, one posted reversal per original, no reversal of a reversal, blocked while linked refunds are unreversed
- [ ] Implement refunds: linked refund in same currency dated on or after the purchase, with per-category unreversed cap and original-category requirement; unlinked refund for cross-currency or other categories; purchase with unreversed linked refunds cannot be reversed
- [ ] Implement corrections endpoint: one transaction creates `corrections`, reversal and same-type replacement; deferred constraints prove the pair; reversal and replacement carry the correction ID; rollback on any mismatch
- [ ] Implement scoped idempotency for the **28 starred operations** in `docs/planning/07-API-Contract.md` (transactions including refunds, drafts, corrections, reversals, accounts, categories, tags, budgets, manual rates and their deletes and action routes): required key 16–128 URL-safe characters, scope is the server-owned operation name, check the key **first**, replay same-hash status/body (empty body for 204, `Idempotency-Replayed: true`) or 409 on a different hash, ignore and delete an expired row before reuse, insert last in the business transaction, re-check the key once after a failed transaction, 7-day expiry; same key in another scope allowed. Profile deletion and public/auth/security-credential endpoints take no key
- [ ] Audit events for every ledger mutation in the same transaction as the change; failed audit insert rolls the change back
- [ ] Seed the 10 supported currencies once in the reference table (schema seed/migration) and the 15 built-in categories per user at signup via `seed_builtin_categories`; category and tag endpoints including archive rules, delete rules, immutable `system_key` and immutable built-ins (no rename/archive/reparent/kind change/delete), and immutability after posting
- [ ] API conventions: `/api/v1` base path, strict unknown-field rejection, stable error body with request ID, stable SQLSTATE mapping `SE001`–`SE136` and named constraints, decimal/date string rules, 400/401/403/404/409/413/415/422/423/429/500/503 semantics, `X-Request-Id`, `Cache-Control: no-store`, `Retry-After`, `Idempotency-Replayed`, `Set-Cookie` and `Content-Disposition` headers, `Origin` on all unsafe requests, explicit per-endpoint successes, pagination contract
- [ ] Rerun and extend the PostgreSQL 16 database suite for every trigger, constraint, grant and RLS policy; add cross-user API tests trying to read or reference another user's account, transaction, category, tag, budget, manual rate, draft and correction
- [ ] Concurrency suite green on PostgreSQL 16 (from M0) against the final Posting Engine

## M3: Daily use

- [ ] Accounts UI/API: create, edit, list, archive at zero balance, unarchive, delete only if never posted; show negative cash/bank/e-wallet warning; card shows amount owed, optional credit limit and due day, available credit only when a limit is set, over-limit warning and clamped due-day reminder only when a due day is set; positive card balance warning
- [ ] Categories UI/API: 15 seeded built-ins marked read-only with stable `systemKey`, custom categories and subcategories with same-kind parent, cycle prevention, archive children first, archived categories read-only for budgets and new entries but still usable for linked refunds and reversals
- [ ] Tags UI/API: create, rename while unused, archive, delete unused; archived tags cannot be attached
- [ ] Entry screens for income, expense, transfer (bank withdrawal fee auto-filled and editable, affects new transactions only), refund (linked and unlinked), correction (change date, account, category, amount, payee, notes, tags)
- [ ] Drafts: save/restore every entered field in `transaction_drafts`, edit/discard, post atomically (create posted transaction and postings, remove draft, audit), quick post in one request, show 90-day idle expiry computed from `updatedAt` and treat an expired draft as gone even if the purge has not run
- [ ] History screen/API: filters (date range, type, account, category subtree, tag, currency, amount range, literal search over payee/notes/category/tag), cursor pagination newest effective date first, show both effective and posting dates for reversals
- [ ] Settings: reporting currency, time zone, date and number formats, theme, default account; suspended profile returns 423
- [ ] Free-text safety cues for payee/notes/tags; UI docs that the service is not a password manager or document store
- [ ] Integration/E2E tests: draft creates no postings until posted; archived account/category/tag blocks; correction and refund UI paths; reversal posting date visible; keyboard and screen-reader baseline for entry and correction flows

## M4: Money features

- [ ] Rate provider behind a replaceable interface using Frankfurter v2 and, for LKR pairs, the Central Bank of Sri Lanka source where Frankfurter publishes it; record source on every fetched rate; contract test asserts LKR source; never silently substitute a source
- [ ] Daily fetch and startup gap-fill job using the recorded advisory lock; store fetched rates with `user_id IS NULL`; never modify posted transactions or manual rates
- [ ] Rate lookup: most recent `rate_date <= needed date`, manual rate wins on same date, never a later date; stale saved rate allowed with date/source shown; no rate ever means currencies shown separately with a missing-rate warning, never an invented conversion
- [ ] Manual rates API/UI: private to user (RLS tested), positive, base ≠ quote, at most 10 fractional digits, 60 writes per user per hour, delete own; indirect ownership only via RLS policies; `GET /rates` returns 404 `RATE_NOT_FOUND` when no rate exists on or before the date
- [ ] Supported currencies: exactly the 10 seeded ISO 4217 codes (LKR, USD, EUR, GBP, INR, AUD, JPY, SGD, AED, CAD) with LKR default and decimal places from `currencies`; adding a currency requires a migration and metadata update
- [ ] Cross-currency transfer: source amount + source-currency fee + amount received; exactly one source and one destination account; hidden FX clearing accounts in both currencies; stored effective rate `amount received / (amount sent - fee)` rounded half-up to 10 places with date and source; exchange-difference line in net worth and reports
- [ ] Same-currency transfers: exactly one source and one destination account; optional fee as separate expense posting; bank-to-cash withdrawal and cash-to-bank deposit flows
- [ ] Budgets: overall and per-category, explicit currency defaulting to reporting currency, one per month/category, expense categories only, archived categories read-only
- [ ] Budget progress: convert each transaction's expense/refund at its effective-date rate to budget currency, sum unrounded, round half-up at the end; parent category includes subcategories; warning state from unrounded ratio (OK < 80%, NEAR 80–100%, OVER ≥ 100%, label at exactly 100%, negative net spending shown as 0%); uncovered currencies flagged; reporting-currency change does not change budget limits
- [ ] Automated tests for the three worked examples in PRD section 10 and the warning-state boundaries on PostgreSQL 16

## M5: Insight and rights

- [ ] Dashboard: per-account balances in own currency with reporting valuation where rates exist, income, net expenses, net cash flow, exchange difference, spending by category, recent transactions, budget progress and warning labels
- [ ] Reports: daily, weekly, monthly, yearly and custom ranges; income vs expense; category breakdown; balance history; exchange difference; effective-date flows and period-end stocks; rate date and source labels; reversal posting dates shown
- [ ] CSV export: UTF-8, neutralise cells beginning with `=`, `+`, `-`, `@`, tab or carriage return; JSON export includes the user's data and the exchange-rate rows used so estimates are reproducible
- [ ] Self-service export endpoint and UI under rate limits (3 per user and 10 per address per hour) with `privacy.export` audit event
- [ ] Privacy pages: versioned privacy notice, retention explanation, controller contact, privacy contact web form and address (separate from user accounts), accepted notice versions. The form posts to `POST /api/v1/privacy-requests` (public, 5 per address per hour), stores `contact` and `message` in immutable `privacy_requests` for 12 months, writes `privacy.request.submit`, and never requires or reveals a user account
- [ ] Security settings: change password, regenerate recovery codes, list/revoke sessions and trusted devices, export data, close profile entry point (completed in M6)
- [ ] Accessibility pass on signup, entry, corrections, deletion and warnings against WCAG 2.2 AA aims (labels, focus order, keyboard, contrast, error identification)

## M6: Trusted-device recovery, deletion and lifecycle

- [ ] Remember-this-device after password sign-in: 32-byte token stored hashed, 90 days unused, never a session; name and platform stored; list and revoke in settings
- [ ] Device reset request: one PENDING per user, effective after 48 hours, expires 7 days later; rate limits 5 per device and 20 per address per hour; repeated completion failures block for 1 hour; in-app banner in every active session
- [ ] Cancellation: successful password sign-in, recovery-code use, or a session created before the request with reauthentication within 15 minutes; record reason and audit
- [ ] Atomic completion: new password hash, request COMPLETED, revoke every session and trusted device, revoke and reissue recovery codes, audit, all in one transaction
- [ ] Expiry job moves PENDING requests past expiry to EXPIRED (trigger enforces)
- [ ] Profile deletion request: password confirmation, explicit warning, recent reauthentication, no idempotency key, runs under `app_auth`; sets both deletion fields to 30-day grace, revokes sessions/devices/recovery codes, audits; grace-period sign-in cancels deletion, restores access, issues fresh recovery codes and a session; suspended profiles blocked with 423
- [ ] Worker process with `job_runs` heartbeat rows, advisory locks for singleton jobs and `FOR UPDATE SKIP LOCKED` for row claims:
  - hourly deletion scan creates `JOURNAL_PENDING` only for due profiles still marked for deletion, race-safe against cancellation
  - journal writer puts the WORM object idempotently with `{userId, erasedAt, version}`, records receipt/version and sets JOURNALED
  - database eraser connects as `eraser` and calls `erase_user_data(user_id)` in one transaction; job moves to DB_ERASED
  - reconciler reads the journal object back and only then sets COMPLETE with acknowledgement
  - retries with backoff, attempts and last_error recorded; stuck states alert
- [ ] Retention purges: sessions/devices/reset requests, attempts/buckets/rate limits (30 days; buckets 30 minutes idle), idempotency keys (7 days), drafts idle (90 days), privacy requests after 12 months, completed erasure jobs (35 days after acknowledgement). Expiry is also checked lazily so a missed run under a sleeping host does not serve stale rows
- [ ] Audit retention job runs as `audit_maintenance` deleting only events older than 12 months
- [ ] Monitoring, alerts and runbooks implemented for: backup/PITR failure, stuck erasure jobs, job failures, 5xx/latency, auth 429 spikes, break-glass access, token/session incident, database saturation, breach notification
- [ ] Restore drill: restore backup/PITR into an isolated instance, re-apply every journal entry, verify zero residual erased profiles, log elapsed RTO/RPO and counts; repeat before release

## M7: Release and assurance

- [ ] Security review: grants and RLS negative tests, CSRF/CSP/cookie header verification in a real browser, CSV injection tests, dependency and secret scans, Argon2 memory behaviour under the concurrency cap with 429s, rate-limit matrix verification, break-glass MFA/logged process reviewed
- [ ] Load test at 1,000 registered users and 50 concurrently active users (about 20 requests per second), p95 page load under 2 seconds after warm-up; verify cold-start retries, connection pools, timeouts and job isolation; record results
- [ ] Accessibility audit against WCAG 2.2 AA aims; fix critical findings
- [ ] Final backup and point-in-time restore drill including erasure reconciliation and zero-residual check
- [ ] Privacy compliance review: published versioned notice, signed processor agreements, selected section 26 instrument with transfer risk assessments, DPMP records, section 20 DPO assessment, complaints channel live, breach plan tested
- [ ] Recheck Gazette Extraordinary No. 2498/16 commencement dates and PDPA status before launch; update notice/records if changed
- [ ] Run every PRD section 15 acceptance criterion against the PostgreSQL 16 deployment and record evidence
- [ ] Confirm hosting terms, regions, subprocessors, alerts and runbooks are current; tag the release

## Every task is done when

- Its tests pass in CI on PostgreSQL 16 (database changes also pass the full schema suite and concurrency tests).
- It checks that the data belongs to the signed-in user in the API and, for tenant rows, under RLS as `app_user`.
- Every starred operation in `docs/planning/07-API-Contract.md` requires scoped idempotency; profile deletion and credential/security routes take none. Every mutation writes the correct audit event without secrets.
- Rate-limited paths return 429 with `Retry-After` and respect their window and block rules.
- It has a security and privacy check where relevant (data minimisation, retention, logs free of personal data).
- UI work has a keyboard/screen-reader check against the accessibility aims.
- Related documents are updated if the design changed, and any new decision has an ADR.

## Main risks

| Risk | Response |
|---|---|
| Effort is underestimated for roles/RLS, erasure, worker and browser security | 20% contingency (14–18 days); re-estimate after M0 and M2; if time slips, cut only post-MVP features, never tests, roles, audit or the erasure protocol |
| PGlite passes but PostgreSQL 16 differs | Both suites passed locally on PostgreSQL 16.16 (`postgres:16` image): 187/187 assertions and 16/16 multi-session checks. Pin `postgres:16` in CI and rerun both on every change; PGlite alone is never the gate |
| RLS context leaks through pooling or missing setting | `SET LOCAL ROLE` and `SET LOCAL app.user_id` in the same transaction, pool reset, startup/health check, dedicated pools, missing-context tests, user ID only from the verified session |
| `app_auth` exception widens over time | Its grant list has no financial tables; a test asserts denial; any new grant needs security review and ADR |
| Erasure fails partially or a restore resurrects a profile | State-machine triggers, atomic `eraser` function, external WORM journal, alerts, isolated restore with re-application and zero-residual check before traffic |
| WORM, region or hosting terms unavailable or changed | Verify Object Lock, region, PITR and commercial-use terms at M0 (owner intends to use free-tier hosting where it qualifies; sleeping is accepted under ADR-017; otherwise use a compliant paid fallback); record processors, accepted limits and cold-start/job handling; any change requires data-map/notice update and legal review before use |
| Sleeping free tier delays requests or jobs | Client timeouts and same-key retries, lazy expiry checks, idempotent single-run erasure, job alerts using provider cadence; move to always-on paid hosting if latency or late jobs breach the 99% target |
| Trusted-device takeover or lost credentials | 48-hour wait, in-app banner, cancellation rules, rate limits, hashed tokens, no administrative override; warning at signup |
| Argon2id memory exhaustion | Benchmark on chosen hosting, cap concurrent hashes at 2, permit-wait timeout with 429, load test with concurrent sign-ins |
| PDPA dates or cross-border instrument eligibility change | Owner-led legal review, Gazette recheck before launch; if a recipient cannot use the chosen instrument, use another listed instrument or do not send data |
| Rate provider lacks or changes LKR data | Contract test, pinned CBSL source, labelled stale/manual rates, missing-rate presentation, manual rates as fallback |
| Manual entry discourages regular use | Keep entry fast; validate with a few users after M3; import/offline are post-MVP candidates only with evidence |
| Scope growth | Post-MVP list in the PRD; new ideas need an ADR and plan update |

## Open gates and release prerequisites

Close these before the milestone that needs them; do not treat them as settled:

1. **PostgreSQL 16 CI gate (M0):** local runs on PostgreSQL 16.16 passed the 187 schema assertions (`../../schema/tests/run.js`) and 16 multi-session checks (`../../schema/tests/concurrency.js`), with PGlite also 187/187. CI is not set up yet (the documents are not in a git repository); pinning `postgres:16` in CI and rerunning both suites there on every change remains the M0 gate. The concurrency checks use a small set of SQL paths; extend them as the Posting Engine and worker are implemented.
2. **Hosting providers and prices (M0):** the owner intends to use hosting that is available for free. Sleeping free-tier hosting and cold starts are accepted under ADR-017. Singapore-targeted compute, PostgreSQL 16, backup/PITR and WORM Object Lock providers are not yet selected; confirm whether a free tier qualifies (commercial use, region, PITR and Object Lock retention, accepted sleep/job cadence) or record a compliant paid fallback, and confirm terms, retention and cost before loading production data. Any region/provider change requires the data-map, notice and transfer review first.
3. **WORM erasure journal (M0/M6):** the provider's Object Lock retention semantics and read-back acknowledgement need verification in the restore drill.
4. **Legal and privacy documents (M0–M7, owner-led legal review before launch):** the project owner will take care of the legal review. Privacy notice, processor agreements, the section 26 cross-border instrument and transfer risk assessment, DPMP records, complaints channel and DPO assessment are still to be completed and reviewed before launch. Gazette commencement dates for the PDPA Parts not yet commenced must be rechecked before launch.
5. **Argon2id benchmark (M1):** parameters must be benchmarked on the chosen host; 64 MiB/3 iterations/parallelism 1 is the starting point only.
6. **Calendar availability (planning):** weekly available hours are not fixed; the calendar ranges above are derived from 10 and 20 hours per week and will be re-estimated after M2.
7. **External restore drill (M0/M6/M7):** the local SQL suite does not prove backup, point-in-time recovery, WORM retention or reconciliation; those require the actual hosting provider and are release gates, not code tasks.
