# Seer — Security and Testing Strategy

Hirushikanth Vidyanandan · V0.2 plan · 27 December 2026

This is the V0.2 security and testing plan, aligned with the accepted V0.2 documents (`01`–`07`) and the schema design. It describes how the implementation will be verified. This is planning only: no application code or application-level test code is being built under this document. The schema validation harness in `../../schema/tests` exists as design evidence: `run.js` passes 187/187 assertions on PGlite 0.6.4 and PostgreSQL 16.16, and `concurrency.js` passes 16/16 on PostgreSQL 16.16. The application, API, E2E, security, load and operational tests below are planned until implementation.

## 1. Goals and principles

1. No user can read or change another user's data.
2. No sequence of requests can corrupt the ledger.
3. A failure leaks nothing and leaves no partial write.
4. Every security control has a test that tries to break it.

Target: OWASP ASVS 5.0 Level 2 as a checklist, not a certification claim.

**Priority:** P0 blocks any merge that touches the area. P1 blocks release. P2 can follow release. Planning decisions D1 and D2 were resolved on 28 December 2026 and are recorded in section 10.

## 2. Threat model

### 2.1 Assets and attackers

| Asset | Why it matters |
|---|---|
| Ledger, payees, notes | Private financial history |
| Passwords, session and device tokens, recovery codes | Account takeover |
| Server keys (recovery-code pepper, rate-limit HMAC key, CSRF derivation key), database credentials | Compromise of all users |
| Backups and erasure journal | Bulk disclosure, or erased data returning |

Attackers: an anonymous internet user, a signed-in user targeting others, someone holding a shared or stolen device, a compromised dependency, and a leaked provider or CI credential. Operator access is break-glass only, MFA-protected and logged, with no routine access to ledger data (PRD section 13).

### 2.2 Trust boundaries

```mermaid
flowchart LR
    B[Browser] -->|1: HTTPS| A[API]
    A -->|2: app_auth or app_user| D[(PostgreSQL)]
    W[Worker] -->|3: service roles| D
    W -->|4| J[(Erasure journal, Object Lock)]
    A -->|6: currency pair and date only| R[Rate provider]
    CI[CI pipeline] -->|5: deploy credential only| A
    O[Operator break-glass console] -->|7: MFA, logged, exceptional| D
```

CI has no production data access and no ledger credentials. The operator console is separate from CI and is not a routine support path.

### 2.3 Threats (STRIDE)

| ID | Threat | Type | Controls | Test |
|---|---|---|---|---|
| T01 | Password guessing from many addresses or with obvious passwords | Spoofing | Delays and rate limits; limited built-in password check rejects the username and a small list of obvious common passwords (D1) | SEC-01 |
| T02 | Stolen session cookie | Spoofing | `__Host-`, HttpOnly, expiry, revocation, token rotation | SEC-02 |
| T03 | Trusted-device takeover | Spoofing | 48-hour wait, banner, cancellation | SEC-03 |
| T04 | Stranger blocks a victim's recovery | Denial of service | No per-username block (D2); only the per-address limit applies | SEC-04 |
| T05 | Username enumeration | Disclosure | Generic responses, dummy hashing | SEC-05 |
| T06 | Cross-user access by guessed ID | Disclosure | Ownership checks, composite keys, RLS | ISO-01 |
| T07 | User context leaks across pooled connections | Disclosure | Transaction-local context | ISO-02 |
| T08 | SQL injection in raw queries | Tampering | Bound parameters only | SEC-06 |
| T09 | Stored XSS through payee, notes or tags | Elevation | React escaping, strict CSP | SEC-07 |
| T10 | CSRF | Tampering | Token, Origin, SameSite | SEC-08 |
| T11 | CSV formula injection | Tampering | Neutralise cells | SEC-09 |
| T12 | Concurrent requests break an invariant | Tampering | Row locks, unique indexes | DB-01a, DB-01b |
| T13 | Duplicate posting on retry | Tampering | Idempotency | API-03 |
| T14 | Forged client IP evades limits | Spoofing | Trust only the host's proxy header | SEC-10 |
| T15 | Argon2id memory exhaustion | Denial of service | Concurrency cap, rate limits | SEC-11 |
| T16 | Secrets or financial data in logs | Disclosure | Redaction, no body logging | SEC-12 |
| T17 | Malicious dependency or leaked secret | Elevation | Lockfile, scanning, least-privilege CI | CI gates |
| T18 | Restore brings back an erased profile | Disclosure | Journal reconciliation | OPS-01, OPS-02 |
| T19 | User denies or disputes an action | Repudiation | Append-only audit | DB-02 |

**Accepted risks:** username disclosure at sign-up, permanent lockout if all credentials are lost, device takeover when the owner is away, a malicious browser extension, and free-tier backup/PITR restore-window limits under ADR-017 (not account-recovery limits).

**Threat-model follow-ups:** add explicit cases for operator/break-glass access and rate-provider response handling when those implementation areas are designed. The rate provider receives only currency pair and date, never user identifiers; fetched rates must be validated and can never edit posted amounts.

## 3. Authentication security

- **Passwords:** Argon2id, 15–64 Unicode code points after NFC, benchmarked on the hosting, never trimmed or silently truncated. Whenever a password is set (sign-up, recovery reset, device-reset completion, password change), a limited built-in check rejects it with 422 `VALIDATION_FAILED` on the password field if it case-insensitively contains the username or equals an entry in a small built-in list of obvious common passwords (for example `passwordpassword`, `123456789012345`, `qwertyuiopasdfg`, `iloveyouiloveyou`) maintained in the API code. This is not a downloaded or large blocklist; failures are generic and passwords are never logged or echoed.
- **Tokens:** from a cryptographic random generator, stored hashed or as a peppered HMAC. Secret comparisons in application code use constant time; database lookup is by SHA-256 hash. Session and device tokens are 32 random bytes; recovery codes follow PRD AUTH-3.
- **Keys:** use separate key material for recovery-code HMAC, rate-limit HMAC and CSRF derivation (`HMAC-SHA-256(serverKey, sessionToken)`). Keep keys outside the database and repository. Record a key-version and rotation procedure in Architecture and ADR-006 before implementation, including what rotation does to existing recovery codes and CSRF tokens. No schema column change is assumed by this plan.
- **Sessions:** sign-in and sign-up create a new session. Reauthentication and password change rotate the token and CSRF hashes in place on the same row, preserving `created_at`. Password change revokes all other sessions and every trusted device. Recovery-code use, device-reset completion and deletion request revoke all sessions and trusted devices; device-reset completion also revokes the requesting device. Deletion cancellation issues a fresh session.
- **Serverless hosting:** the 2-hash limit applies per instance only (ADR-017). Rate-limit counters stay in PostgreSQL, never in instance memory. Expiry is checked lazily on read and write.

## 4. Authorization and data isolation

Three independent layers: the API takes the user ID only from the session; every repository query filters by it; RLS and composite foreign keys enforce it again. `app_auth` is the deliberate `BYPASSRLS` exception for identity and security operations, has no financial-table grants, and must never be assumable by the financial request role.

`SET LOCAL` and `SET LOCAL ROLE` cannot take a bound parameter. Do not build either by string concatenation. Use a fixed role whitelist and a bound parameter for the user ID:

```sql
SELECT set_config('app.user_id', $1, true);
```

Run it in the same interactive Prisma transaction as the queries it protects, after setting the fixed request role. A pooled connection never retains a previous tenant's context.

| ID | Priority | Test | Pass |
|---|---|---|---|
| ISO-01 | P0 | User B calls every `{id}` route with user A's IDs, and puts A's IDs in request bodies and query filters | Exact contract status: normally 404 for a valid foreign ID; 422 only for malformed input; A's data unchanged |
| ISO-02 | P0 | Alternate two users on a pool of one connection, including after a rollback | No cross-user rows |
| ISO-03 | P0 | Query tenant tables as `app_user` without context | Zero rows |
| ISO-04 | P0 | Each role attempts forbidden tables and `SET ROLE` escalation, including `app_auth` against financial tables | Permission denied |
| ISO-05 | P0 | CI finds a tenant or user-data table without forced RLS, or a request role with a new forbidden table grant | Build fails |
| ISO-06 | P0 | Application-role access to recovery-code attempts, sign-in buckets and auth-rate tables (DB-06) | Denied to `app_user`; available only through `app_auth` (and the worker where granted) |

Generate ISO-01 from an ownership manifest derived from the OpenAPI operations, so a new `{id}` route without an isolation case fails CI. Routes without an owned ID (health, meta, auth, public privacy) are marked explicitly in the manifest. ISO-01 must not accept 422 as a substitute for a missing ownership check on a valid foreign ID.

## 5. Test strategy

| Level | Tools | Planned run | Focus |
|---|---|---|---|
| Static | TypeScript strict, ESLint, Semgrep | Every push | Forbid `$queryRawUnsafe`, `$executeRawUnsafe`, `Prisma.raw` with untrusted input and unsafe role concatenation |
| Unit | Jest (API), Vitest (web), fast-check | Every push | Pure rules |
| Database | `../../schema/tests/run.js` and `concurrency.js` | Every push | Triggers, roles, RLS, races |
| Integration | Jest, Testcontainers with PostgreSQL 16 | Every push | Services with a real database |
| API | Supertest (every pull request); Schemathesis nightly on a disposable environment | Pull request / nightly | Contract, auth, errors |
| E2E | Playwright, axe-core | Pull request (smoke), nightly (all) | User journeys |
| Security and load | Semgrep, gitleaks, OSV-Scanner, OWASP ZAP, k6 | Scheduled and before release | Weaknesses and limits |

Never mock the database for ledger or isolation tests. Do not use SQLite or PGlite as release evidence. The schema and concurrency suites need separate fresh PostgreSQL 16 containers or clusters because the five role names are cluster-wide. CI does not exist yet; setting it up is an M0 task under `docs/planning/06-Implementation-Plan.md`.

### 5.1 Unit tests

Cover money parsing and rounding, posting construction, rate lookup, budget thresholds, refund remaining amounts, date limits by time zone, username and password rules, delay calculation, idempotency canonical hashing and CSV escaping. Inject the clock and random source.

Property-based checks with fast-check:

- Every built transaction balances per currency.
- A transaction plus its reversal nets to zero on every ledger account.
- Refunds never exceed any category's amount.
- Parsing then formatting money never changes a valid value; out-of-scale or out-of-bound values are rejected, not rounded.
- Exchange-rate rounding is half-up to at most 10 decimal places; budget percentage and state boundaries match PRD section 10.

Coverage target once application code exists: 90% branch coverage for money, posting, budgeting and identity modules; 70% elsewhere. A high number does not replace the cases in section 6. Enforce the thresholds in CI if they remain commitments.

### 5.2 Database and integration tests

The schema validation harness already covers the V0.2 design (187 assertions; 16 concurrency checks; saved outputs). Keep it green on PostgreSQL 16. The rows below are planned additions or explicit regression cases; the earlier findings that prompted several of them are already fixed in the V0.2 schema.

| ID | Priority | Case | Expected | Current V0.2 planning status |
|---|---|---|---|---|
| DB-01a | P0 | Archive an account while posting to it, in both orders | Posting first: archive is rejected with a non-zero balance; archive first: the posting is rejected as archived. No lost update | Locking and both races are already covered by `concurrency.js`; keep as regression and add the API-level race |
| DB-01b | P0 | Archive a category while posting to it, in both orders | Posting first: the posting commits, then archive succeeds unless active children block it; archive first: the posting is rejected as archived. There is no requirement that exactly one fails | Schema locks categories `FOR SHARE` during posting; add an explicit concurrency check for both orders |
| DB-02 | P0 | Update or delete posted transaction, posting, posted-tag or audit rows through normal roles | Rejected | Audit immutability is covered in `run.js`; add explicit direct-SQL regression for posted rows and API-level attempts |
| DB-03 | P0 | Sign-up seeds categories atomically and idempotently | Succeeds as `app_auth`; only 15 built-ins exist after a retry | `seed_builtin_categories(uuid)` and its tests are already fixed and passing; add application-level transaction/failure tests |
| DB-04 | P0 | Card without credit limit or due day | Accepted; both fields are optional for CARD | Fixed in the V0.2 schema and covered by `run.js`; add API/DTO tests |
| DB-05 | P1 | Refund dated before its purchase | Rejected with `SE077` / `REFUND_BEFORE_PURCHASE` | Fixed in the V0.2 schema and covered by `run.js`; add API test |
| DB-06 | P0 | Application role reaches rate-limit counters | `app_user` is denied; request-path access is through `app_auth` only; `lifecycle_worker` has its configured retention access | Design is defined in `docs/planning/04-Database-Design.md` section 4; add an explicit grant/RLS assertion if not already isolated in the suite |

Integration tests also force a failure at each step of a correction, sign-up and password change, and assert that nothing was saved. Add controlled-clock tests for lazy expiry (sessions, devices, reset requests, drafts, idempotency keys), the 90-day draft TTL, privacy-request retention, retention purges and deletion/erasure handoff. Pair application-level race tests with the existing schema races: two linked refunds, two reversals, correction versus reversal, posting versus archive, duplicate idempotency key, simultaneous device-reset completion, erasure claim versus cancellation and journal acknowledgement versus purge.

### 5.3 API tests

| ID | Priority | Case | Pass |
|---|---|---|---|
| API-01 | P0 | Every OpenAPI operation is called at its declared security level: public or device or session or session + reauth; test missing, expired, revoked, wrong-CSRF and foreign-Origin cases where they apply | Exact declared status and code; public routes that need no session still succeed; no change on failure |
| API-02 | P0 | Unknown fields, numeric money, exponents, excess decimals, malformed dates, oversized body/draft, non-JSON content type and missing or malformed idempotency keys | Exact status: 400 malformed JSON/cursor/header or idempotency key, 413 over 32 KB (16 KB draft), 415 wrong content type, 422 validation or business rule |
| API-03 | P0 | Retry every one of the 28 starred writes sequentially and concurrently; replay a 204; reuse an expired key; reuse a key with a new body; use the same key in another scope; profile deletion and security-credential routes without a key | One effect; replayed status/body with `Idempotency-Replayed: true`; 409 `IDEMPOTENCY_KEY_REUSED`; expired key deleted before reuse; no key required on unstarred routes |
| API-04 | P0 | Every error response | Matches the Error schema; `requestId` equals `X-Request-Id`; stable status/code mapping; no SQL or stack trace |
| API-05 | P1 | Page through history while adding rows with equal dates | No duplicates or gaps among rows that existed when paging began; deterministic cursor ordering |
| API-06 | P1 | Compare running API with the OpenAPI file and validate responses against it | No drift; schemas, required fields, security and documented statuses match |
| API-07 | P0 | Privacy contact form | 202 `PrivacyRequestAccepted`; same-origin Origin required; 5 per address per hour; no account creation or lookup; no read/edit/delete endpoint |
| API-08 | P1 | Header and export contract | `Cache-Control: no-store`, `Set-Cookie` attributes/clearing, `Retry-After`, `Content-Disposition`, `Idempotency-Replayed` and `X-Request-Id` match the contract on the relevant responses |

Run Schemathesis only against a disposable environment. Generate the API-01 matrix from OpenAPI security requirements rather than testing every route as if it required a session.

### 5.4 End-to-end tests

| ID | Priority | Journey |
|---|---|---|
| E2E-01 | P0 | Sign up, save codes, add account, record expense, see balance and budget |
| E2E-02 | P0 | Correct an expense; history shows original, reversal and replacement |
| E2E-03 | P0 | Recover with a code; old sessions and codes stop working |
| E2E-04 | P1 | Cross-currency transfer with fee; exchange difference appears |
| E2E-05 | P1 | Partial refunds, then an over-limit refund is refused |
| E2E-06 | P1 | Trusted-device reset with a controlled clock, banner, and cancellation; wrong-device and early/late/half-complete attempts refused |
| E2E-07 | P1 | Export, request deletion, cancel by signing in; export content excludes secrets |
| E2E-08 | P1 | Phone viewport and keyboard-only entry; no serious axe violations |
| E2E-09 | P1 | Deletion grace expiry; suspended 423 responses; worker erasure handoff and journal acknowledgement |
| E2E-10 | P1 | Privacy notice/version acceptance, settings/preferences, public privacy contact form and privacy request retention/handling |

Automated accessibility checks are partial. Also do one manual screen-reader pass for signup, entry, corrections, deletion and warnings, covering the PRD accessibility aim (WCAG 2.2 AA). Controlled-clock tests should exercise application time decisions and lazy expiry, not just browser waiting.

## 6. Security tests

| ID | Priority | Test | Pass |
|---|---|---|---|
| SEC-01 | P0 | Repeated sign-in failures from one and many addresses; password setting at sign-up, recovery reset, device-reset completion and password change with a password containing the username or a built-in obvious common password | 429 and `Retry-After` as specified by PRD AUTH-2/Architecture 7.3; limited check returns 422 `VALIDATION_FAILED` on the password field; other length-valid passwords are accepted; passwords never appear in logs |
| SEC-02 | P0 | Use cookie after logout, password change, recovery, device-reset completion, deletion request, revoke, idle expiry and absolute expiry; retry an old token after reauth/password-change rotation | 401 or generic credential failure as applicable; old CSRF token no longer accepted; no cross-user effect |
| SEC-03 | P1 | Complete reset early, late, twice, after cancellation, from the wrong device, and cancel from the wrong session age or stale password window | Exact refusal: 403 `DEVICE_MISMATCH`/`RESET_CANCEL_DENIED`/`REAUTH_REQUIRED`; 409 `RESET_NOT_READY`/`RESET_EXPIRED`/`RESET_NOT_PENDING`; no state change |
| SEC-04 | P1 | Ten bad codes from a stranger, then the owner recovers | Owner recovers successfully with a valid code; the stranger's failures count toward the address limit only and never block the username (D2) |
| SEC-05 | P0 | Compare status, body, headers, Retry-After and timing for known and unknown users across sign-in, recovery, device-reset, re-authentication and password-change paths; exclude sign-up as the accepted enumeration point | No usable difference across the agreed sample size and threshold; dummy verification used; no username existence leak |
| SEC-06 | P0 | Injection strings in every text, filter, cursor and identifier field | Treated as text or rejected as validation; no SQL errors or data changes |
| SEC-07 | P0 | Script payloads in payee, notes, tags and privacy form fields | Shown literally where rendered; CSP present and enforced; no script execution |
| SEC-08 | P0 | Cross-site form and fetch, missing Origin, foreign Origin, missing/rotated CSRF token, and public/auth/device unsafe requests without Origin | Refused with 403; no Referer fallback; no change |
| SEC-09 | P0 | Cells starting `=`, `+`, `-`, `@`, tab, CR; formula-looking text and numeric columns | Neutralised where text; numeric columns stay numeric; export remains usable |
| SEC-10 | P1 | Spoofed, duplicated, comma-separated and multi-hop `X-Forwarded-For`/`Forwarded`/`X-Real-IP` headers | Only trusted proxy hops are used; limit still applies; direct backend access cannot bypass the proxy policy |
| SEC-11 | P1 | Burst of sign-ins and concurrent auth requests beyond the configured limits | Excess requests return 429 with Retry-After; no crash; counters remain atomic in PostgreSQL |
| SEC-12 | P0 | Run all flows, then search logs, metrics and error tracking for planted canary secrets and payees | No matches; no cookies, tokens, passwords, raw IPs or ledger values in logs |
| SEC-13 | P1 | Rate-limit matrix across sign-up, sign-in, reauth/password/recovery, recovery-code entry, device reset, export, deletion, manual rates, authenticated reads/writes and privacy form | Exact limits, windows and `Retry-After`; blocked requests do not increment counters |
| SEC-14 | P1 | Response headers and cookies across public, auth, session and export routes | `Cache-Control: no-store` on private/authenticated/export responses; Secure, HttpOnly, SameSite=Lax, `__Host-` cookies; HSTS/CSP on HTML and API as applicable |
| SEC-15 | P1 | Public privacy request form and retention | 202 without account; 5 per address per hour; immutable rows; purged after 12 months by `lifecycle_worker`; no API read/update/delete |
| OPS-01 | P1 | Erase, restore an earlier backup within the provider's PITR window, re-apply the journal, reconcile | Profile stays erased; no partial erase; completed erasure cannot be undone; restore is not served before reconciliation |
| OPS-02 | P1 | Restore drill and erasure failure paths: journal write failure/retry, acknowledgement, DB_ERASED failure, WORM retention/immutability | Every path retries idempotently or stays suspended; RPO at most 15 minutes, RTO at most 4 hours including reconciliation; evidence recorded |

On the free tier, OPS-01 can only restore within the provider's window. Export a dump before erasing to rehearse an older restore, then destroy the dump. Also test key rotation according to the Architecture/ADR-006 procedure once it is recorded, and verify the no-CORS policy and TLS/HSTS deployment headers.

Run ZAP and load tests only against your own staging environment, within the host's terms. Use synthetic data everywhere outside production.

## 7. Acceptance criteria and traceability

| PRD section 15 / NFR area | Planned evidence |
|---|---|
| Supported catalogue | `run.js` for 10 currencies and 15 built-ins; API metadata checks (`GET /meta/currencies`); catalogue tests |
| Balances match; posting templates | Unit properties, `run.js` |
| Database rejections; lifecycle rules | `run.js`, DB-01a, DB-01b, DB-02 to DB-06 |
| Atomic corrections | `concurrency.js`, integration, E2E-02 |
| Isolation and role grants | ISO-01 to ISO-06 |
| Idempotency | API-03 |
| Drafts | Integration with a controlled clock and 404 lazy expiry; API tests |
| Immutable records | DB-02, API tests |
| Sign-in delays, Argon2id | SEC-01, SEC-05, SEC-11 |
| Sessions, CSRF, CSP | SEC-02, SEC-07, SEC-08, SEC-14, API-01 |
| Password change and recovery codes | E2E-03, SEC-02, SEC-04 |
| Trusted device; no admin recovery | SEC-03, E2E-06, route inventory check in API-01/API-06 against the OpenAPI operation list |
| Fees, budgets, FX, cards | Unit tables from PRD examples, E2E-04, DB-04 |
| CSV safety | SEC-09 |
| Audit coverage and allow-list | Schema allow-list/immutability tests in `run.js`; one integration/API assertion per registered action |
| Privacy, export, erasure | E2E-07, E2E-09, E2E-10, SEC-15, OPS-01, OPS-02, manual checklist |
| Privacy notice, processor agreements | E2E-10, manual release checklist |
| Cold starts and infrequent jobs | Integration with controlled clock and worker smoke: same-key timeout retry, lazy expiry, one-run journal → erase → acknowledge, no public trigger |
| Performance target | k6 at 1,000 registered users and 50 concurrently active users (about 20 requests per second), p95 page load under 2 seconds **after warm-up**; cold starts are measured separately |
| Availability | 99% monthly target monitored in production; release evidence is the restore drill and staging resilience checks, not a load-test result |
| Backup and recovery | OPS-01 and OPS-02 within the PITR window; RPO at most 15 minutes, RTO at most 4 hours |
| Accessibility | E2E-08 with axe-core plus a manual keyboard and screen-reader pass against the WCAG 2.2 AA aim |
| Legal agreements and legal review | Manual release checklist owned by the controller |

Example criteria:

- **Given** an expense of 1,000 with 600 refunded, **when** a 500 refund is posted, **then** the API returns 422 `REFUND_EXCEEDS_REMAINING` and balances do not change.
- **Given** a successful reversal whose response was lost, **when** the client retries with the same key, **then** it receives the original response and one reversal exists.
- **Given** user A's account ID, **when** user B requests it, **then** the response is the same 404 as for a random ID.

## 8. CI gates and release

1. **Push:** lint, types, unit, database (187-assertion harness), integration and secret scan.
2. **Pull request:** integration, API/Supertest, isolation, E2E smoke, dependency and static scans.
3. **Nightly:** full E2E and Schemathesis against a disposable environment.
4. **Release:** ZAP, k6 load, accessibility, OPS-01/OPS-02 restore and erasure drills, legal checklist.

Use a pinned `postgres:16` image and a fresh container/cluster for the schema suite and for the concurrency suite (the five role names are cluster-wide). PGlite is a fast local check only, never release evidence. There is no repository or CI pipeline yet; create the M0 gate with these jobs. Enforce coverage thresholds in CI once application code exists.

Release only with all P0 and P1 tests passing, the planning decisions in section 10 reflected in the PRD/API/architecture documents, and no open critical or high finding. Record any exception with a reason and an expiry date. Fix flaky security tests; do not skip them.

## 9. Order of work

1. Set up CI with PostgreSQL 16 and the existing schema harness. Add the planned missing checks: category-archive race DB-01b, explicit role/grant checks for DB-06, and application-level regression for DB-01a to DB-05 as the relevant modules are built. Do not treat already-fixed V0.2 schema findings as new failures.
2. Build isolation and authentication tests alongside M1, including SEC-04's expectation that a stranger's bad codes never block the owner's recovery.
3. Build ledger properties, idempotency and race tests alongside M2.
4. Add E2E journeys from M3; complete the remaining security and operations tests in M6 and M7.

## 10. Decided planning choices

Both choices were decided by the project owner on 28 December 2026 and applied across the planning set.

### D1 — Common-password check (limited, accepted)

Revised on 28 December 2026 from outright rejection to a limited built-in check. A large or downloaded common-password blocklist is not used. Whenever a password is set (sign-up, recovery reset, device-reset completion, password change), the NFC-normalized password is rejected with 422 `VALIDATION_FAILED` on the password field if it case-insensitively contains the username or equals an entry in a small built-in list of obvious common passwords maintained in the API code; values are never echoed or logged. Applied to PRD AUTH-1 and acceptance criteria, Domain Model, Architecture 7.1, API contract section 6/DTO/OpenAPI, the implementation plan and SEC-01. The schema is unchanged.

### D2 — Per-username recovery-code block (dropped)

The per-username recovery-code block was dropped. Recovery-code entry is blocked only after 30 failed attempts per network address in a rolling 24 hours, for one hour on that address. Failed attempts are still recorded in `recovery_code_attempts` with keyed username and address hashes for detection and the address limit, but never block a username; a successful entry does not clear network counters. Applied to PRD AUTH-6 and acceptance criteria, Domain Model, Architecture 7.3/7.4, API contract section 6, the implementation plan and SEC-04. The schema is unchanged (`recovery_code_attempts` and its indexes remain as designed).
