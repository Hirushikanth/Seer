# Seer — Architecture Decision Records

Hirushikanth Vidyanandan · V0.2 · 27 December 2026

All records below are **Accepted**; there are no proposed or pending records. V0.2 revisits 001–009 and adds 010–017 after the second design review and the accepted API contract (`docs/planning/07-API-Contract.md`). ADR-015 is amended by ADR-017, which accepts sleeping free-tier hosting and supersedes only its always-on requirement. ADR-018 (M6, 29 December 2026) extends ADR-011, ADR-015 and ADR-017 with the M6 `JournalStore` decision, the alert-delivery deferral and the drill gates. Changing a decision means adding a new ADR that supersedes the old one.

| ADR | Decision | Status |
|---|---|---|
| 001 | Modular monolith | Accepted |
| 002 | TypeScript stack with PostgreSQL 16 | Accepted |
| 003 | Immutable double-entry ledger with explicit corrections | Accepted |
| 004 | Draft, then post, with database-enforced templates | Accepted |
| 005 | Exact decimal money without database rounding | Accepted |
| 006 | Server-side sessions, CSRF and browser policy | Accepted |
| 007 | Recovery without email or an administrator | Accepted |
| 008 | Frankfurter behind an interface; explicit historical FX policy | Accepted |
| 009 | Privacy and data protection baseline (PDPA) | Accepted |
| 010 | Tenant isolation with PostgreSQL row-level security and separate service roles | Accepted |
| 011 | Durable erasure journal and worker protocol | Accepted |
| 012 | Explicit account, category and tag lifecycle | Accepted |
| 013 | Audit event catalogue and metadata allow-list | Accepted |
| 014 | Database-claimed background jobs and direct connection pools | Accepted |
| 015 | Singapore processing region, WORM journal and processor controls | Accepted (amended by 017) |
| 016 | Scoped idempotency, API contracts and abuse limits | Accepted |
| 017 | Sleeping free-tier hosting with cold starts and infrequent jobs | Accepted |
| 018 | JournalStore abstraction with filesystem implementation for M6; Object Lock bucket at hosting | Accepted (extends 011, 015, 017) |

## ADR-001: Modular monolith

**Status:** Accepted

**Context:** One developer, about 1,000 users, and transactions that must save atomically. The second review asks for RLS, least-privilege roles, an erasure protocol and jobs without turning a small product into a distributed system.

**Decision:** One API with separate modules, one web app and one primary PostgreSQL database. A small worker process shares the code but connects with separate roles. Redis, message queues and microservices are not required for the MVP.

**Alternatives:** Microservices allow independent scaling but add deployment work and distributed transactions. Serverless functions alone complicate connection limits and long-running jobs.

**Consequences:** Simple to build and test. Module boundaries need discipline; the worker needs its own connection budget and runbook. Everything deploys together except the worker schedule.

## ADR-002: TypeScript stack with PostgreSQL 16

**Status:** Accepted

**Context:** The ledger needs strong transactions, constraints and RLS, and a familiar stack saves time. PGlite reports PostgreSQL 19; production and CI target PostgreSQL 16.

**Decision:** React and Vite, NestJS, Prisma and PostgreSQL 16. Use Prisma for typed CRUD and hand-written SQL migrations for roles, RLS, triggers, composite foreign keys and partial indexes. Pin CI to the PostgreSQL 16 image and run the same bad-operation suite there.

**Alternatives:** Spring Boot or ASP.NET Core have mature decimal types but are a different stack. MongoDB does not fit the relational ownership and row-level rules well. PGlite is useful for local feedback but is not production or CI evidence.

**Consequences:** One language throughout. Trigger and policy SQL needs its own review and tests, and decimal values need care in JavaScript. A green PGlite run does not replace the PostgreSQL 16 gate; the 187-assertion suite and the 16-check multi-session suite passed locally on PostgreSQL 16.16 (27 December 2026) and must stay green in pinned CI before release.

## ADR-003: Immutable double-entry ledger with explicit corrections

**Status:** Accepted

**Context:** Financial records must be auditable and never silently changed. Inferring corrections from two transaction IDs is not enough to prove they belong together.

**Decision:** Every movement posts balanced entries. Balances are calculated, and mistakes are corrected by one aggregate: a `corrections` row plus a reversal of the original and a same-type replacement, all posted in one database transaction. The reversal mirrors every original ledger posting, keeps the original effective date and copies FX fields. A partial unique index permits at most one posted reversal per original. A deferred constraint trigger approves the correction only when all three rows agree. Ordinary reversals also use the same one-reversal rule.

**Alternatives:** An editable transaction list with stored balances is easier but loses history and drifts. Storing only a `correction_id` on two transactions cannot prove the pair or enforce the aggregate.

**Consequences:** Strong history and accurate balances. The model is harder to learn. Corrections and refunds lock the original `FOR UPDATE`; reports show both the effective date and posting date. The single-connection suite cannot prove concurrency; `../../schema/tests/concurrency.js` exercises the simultaneous refund, reversal and correction races with two PostgreSQL 16 sessions and must stay green in CI.

## ADR-004: Draft, then post, with database-enforced templates

**Status:** Accepted

**Context:** An application bug must not save unbalanced, wrong-signed, double-reversed or edited records. The first review's SQL missed second reversals, multi-currency reversals, opening-balance uniqueness and several sign templates.

**Decision:** A draft is a row in `transaction_drafts` holding the typed payload, with no postings. Only the Posting Engine writes posted records: insert a transaction as DRAFT, add postings and tags, then mark POSTED inside one database transaction. Triggers enforce per-currency balance and full templates for OPENING_BALANCE, INCOME, EXPENSE, TRANSFER (same and cross-currency), REFUND (linked and unlinked), REVERSAL and correction roles. Composite ownership FKs tie every row to one user. Corrections post the reversal and replacement together. Every covered endpoint uses scoped idempotency.

**Alternatives:** Application checks alone are simpler but can be bypassed. Storing drafts on the transaction row does not fit unposted fields on an immutable row. Deferred constraint triggers for every posting rule are harder to follow and are used only for the correction aggregate.

**Consequences:** The database rejects bad records even if the API is wrong. Triggers and policies need a broad test suite and rerun after every schema change. Posting an entry is one transaction and can be retried safely.

## ADR-005: Exact decimal money without database rounding

**Status:** Accepted

**Context:** Floating point causes rounding errors. A `NUMERIC(19,4)` column rounds a raw value before a trigger sees it; a JavaScript number rounds before it reaches the API.

**Decision:** PostgreSQL `NUMERIC` without a precision/scale type modifier, with range and scale checked by constraints and triggers. API and browser inputs are decimal strings, parsed by a decimal library; amounts with more fractional digits than the currency allows are rejected, never rounded. Converted totals sum without intermediate rounding and round half-up only at the end. Rates are stored to at most 10 fractional digits. Money is never represented as a JavaScript number.

**Alternatives:** Integer minor units are exact and fast but awkward across currencies with 0–4 decimal places. `NUMERIC(19,4)` is simple but silently rounds inputs before checks.

**Consequences:** Exact records and predictable validation. Every input path, export and chart must use the decimal helper. Reports can be slow only at much larger data volumes than the MVP.

## ADR-006: Server-side sessions, CSRF and browser policy

**Status:** Accepted

**Context:** Recovery must revoke sessions immediately, no native mobile client exists, and cookies need protection against CSRF and XSS.

**Decision:** Random 32-byte session tokens in a `__Host-` HttpOnly, Secure, SameSite=Lax cookie, stored only as SHA-256 hashes; 7-day rolling inactivity and 30-day absolute expiry. A new session is created on sign-in; on reauthentication and password change the token and CSRF hashes are rotated **in place** on the same session row, preserving its `created_at` so it can still cancel an earlier device-reset request. The CSRF token is derived as `HMAC-SHA-256(serverKey, sessionToken)` and only its SHA-256 hash is stored; unsafe requests require the matching `X-CSRF-Token` and same-origin `Origin`. The app runs on one origin with a strict self-only CSP, no inline scripts or third-party scripts, HSTS, nosniff, no-referrer and a restrictive permissions policy. Pre-auth credential endpoints require same-origin Origin checks and rate limits.

**Alternatives:** JWTs avoid a lookup but are hard to revoke before expiry. Local-storage bearer tokens expose credentials to XSS. A third-party script CDN would weaken CSP.

**Consequences:** Easy revocation, one database lookup per request and a CSRF token requirement. A stolen cookie that keeps being used still expires at 30 days. A future mobile app needs a separately reviewed token design.

## ADR-007: Recovery without email or an administrator

**Status:** Accepted

**Context:** The product collects no email or phone, so it has no out-of-band channel. An administrator-assisted path needs knowledge questions and a delivery channel; both are weak or absent, and a single administrator is a high-value target.

**Decision:** Recovery codes first (about 10, single-use, peppered HMAC hashes, shown once, never expiring) and trusted device second. A device token is 32 random bytes, stored hashed and valid 90 days unused; it is not a sign-in credential. A trusted device requests a password reset effective after 48 hours, expiring 7 days later. One request is pending per user; it shows a banner in every active session, is cancelled by successful password sign-in, recovery-code use or a pre-existing reauthenticated session, and completes atomically with full revocation and code rotation. Entry and request limits are in ADR-016. There is no administrator recovery, TOTP, knowledge question or support override.

**Alternatives:** Email recovery was ruled out. Administrator recovery with knowledge questions would add a privileged role and a contact channel. Recovery codes alone leave a user with forgotten password and no saved codes stuck, so the trusted-device wait remains.

**Consequences:** Losing the password, every code and every device means permanent loss. A stolen or shared remembered device can take over after 48 hours if the owner does not sign in; the wait, banner, cancellation, rate limits, hashing and absence of an override mitigate it. Because there is no outside channel, the banner only warns an owner who has another active session. Sign-up intentionally reveals a taken username; rate limiting is the accepted control. Adding administrator recovery requires a new ADR and threat model.

## ADR-008: Frankfurter behind an interface; explicit historical FX policy

**Status:** Accepted

**Context:** Reports need historical rates for LKR and other currencies. Re-querying rates later means historical estimates can change when rates are corrected or manual rates added.

**Decision:** Use Frankfurter v2 behind a provider interface, pin Central Bank of Sri Lanka rates where published, record the source on every rate, and never silently substitute. Rate lookup takes the most recent rate date on or before the needed date; a manual rate wins only for the same user, pair and date. Flows use effective-date rates; stocks use latest or period-end rates; transfers keep their stored rate/date/source. Reports are derived and labelled with the rate date and source; exports include the rate rows used. Cross-currency transfers store the user-confirmed effective rate, date and source, with source-currency fees and hidden clearing accounts. Manual rates are private, positive, base-not-equal-quote.

**Alternatives:** Storing a converted reporting value on every posting would make history immutable but add complexity and lock in a rate provider or user decision. A single provider call without lookup rules would silently fall back to a later rate, which is misleading.

**Consequences:** Ledger amounts are immutable, but later rate corrections can change estimated historical reports; this is disclosed and shown. During outages stale rates are labelled. The rate provider receives currency pairs and dates, no user identifier. Realised FX gain/loss stays post-MVP.

## ADR-009: Privacy and data protection baseline (PDPA)

**Status:** Accepted

**Context:** Sri Lanka's Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025), under Gazette Extraordinary No. 2498/16, starts sections 2–3, Part I (sections 4–12) and Part III (sections 20–26) on 1 January 2027. As at 16 November 2026 no commencement dates were appointed for Part II, Part IV or Part VII. Hosting, database, backup and journal providers are likely outside Sri Lanka. The product holds financial data and login identifiers but no email, phone or real name.

**Decision:** Minimise data (no email, phone, real name or bank credentials; network addresses only as keyed hashes), affirm age 18+ at signup, publish a versioned privacy notice, and apply the retention schedule in the PRD (drafts 90 days idle; attempts/rate limits 30 days; idempotency 7 days; audit 12 months; backups 30 days; PITR 7 days; erasure journal 35 days). Select a written transfer agreement with each overseas recipient under section 26 and the Authority's Directives No. 1 of 2026, supported by a transfer risk assessment, rather than relying on an unspecified future safeguard. Maintain a Data Protection Management Programme, complaints channel, breach response, annual review and section 20 DPO assessment. The project owner handles the legal review that confirms the instrument, notice and contracts before launch.

**Alternatives:** Leaving the mechanism as "choose before launch" delayed a decision. Collecting an email would improve warnings but adds personal data and recovery design. Storing raw IPs simplifies abuse controls but retains more data.

**Consequences:** Privacy work is scheduled from M0 to M7. Every new field, processor or region needs a data-map, retention and notice update. If a recipient cannot sign the selected agreement, do not send production personal data there until another listed instrument is in place.

## ADR-010: Tenant isolation with PostgreSQL row-level security and separate service roles

**Status:** Accepted

**Context:** Application filters alone are one bug away from a cross-user read or write. Pre-authentication username lookup cannot be RLS-scoped because the user is unknown. A single app database role can see or change too much, and erasure must bypass tenant filters without letting ordinary requests do so.

**Decision:** Enable and force RLS on every table holding user data, with `app_user_id()` reading transaction-local `app.user_id`. Use five NOLOGIN roles: `app_auth` (BYPASSRLS; owns credential and security operations: `users` including deletion fields, sessions, trusted devices, recovery codes, device reset, auth rate limits, privacy-request inserts and built-in category seeding; no financial grants), `app_user` (RLS; owns financial, reporting, settings and export work with column-level `users` grants that hide `password_hash`, read-only `sessions` for validation, no identity-table writes and no audit read or job access; it may insert an audit event only with itself as actor), `lifecycle_worker` (service and retention tables including privacy-request purge; it can lock a due `users` row with a column-limited privilege but `guard_user` refuses any worker change to users), `eraser` (explicit erasure function and limited deletes; denied `privacy_requests`), and `audit_maintenance` (audit retention delete only). Production login roles can assume only their own role. Every authenticated financial transaction uses `SET LOCAL ROLE app_user` and `SET LOCAL app.user_id`; security and credential operations use `app_auth`. A mixed operation validates the session under `app_auth` and performs its financial work under `app_user` in the same transaction pattern. Security routes (sign-out, reauthentication, password change, recovery-code regeneration, session/device revocation and device-reset cancellation) run under `app_auth`.

**Alternatives:** Application-only filters are simpler but fail the isolation requirement. One powerful app role cannot be constrained by RLS cleanly and makes erasure indistinguishable from a request. Separate schemas or databases add operational cost without a second developer.

**Consequences:** Database isolation becomes a second independent boundary. `app_auth` is a deliberate, narrow exception that can read credential rows for all users; it must never receive financial-table grants. `SET LOCAL` context management, pool reset and test coverage of missing/foreign context are required. RLS policies add query overhead that is acceptable at MVP scale.

## ADR-011: Durable erasure journal and worker protocol

**Status:** Accepted

**Context:** Deleting rows in the primary database is not enough: backups, point-in-time recovery and retries can resurrect a profile, and an erase can fail halfway. Sending an email confirmation is unavailable. A database-only journal would be lost in the same restore.

**Decision:** A deletion request schedules erasure after 30 days and revokes sessions, devices and recovery codes. Only at the effective time does the worker create `erasure_jobs` in `JOURNAL_PENDING`. It writes an idempotent object to an external WORM Object Lock bucket, records the receipt/version as `JOURNALED`, then calls `erase_user_data` under `eraser`; that function refuses unless the job is JOURNALED and atomically deletes data, scrubs audit identity and marks `DB_ERASED`. An independent read-back reconciler sets `COMPLETE`. Failed steps retry with attempts/backoff. Every restore is isolated and re-applies the journal before serving traffic. Completed jobs and journal objects expire after 35 days.

**Alternatives:** A row in the primary database is lost in a restore. A best-effort object write before delete can erase a profile without a durable resume record. Sending a confirmation email is impossible without collecting an email address.

**Consequences:** External object storage, its retention and read-back checks become production dependencies. There is a visible state machine to monitor. The local schema suite proves state and role enforcement; M0 and release drills must prove WORM retention, restore and reconciliation end to end.

## ADR-012: Explicit account, category and tag lifecycle

**Status:** Accepted

**Context:** V0.1 allowed ambiguous unarchive/kind changes and did not clearly tie deletion and budgets to archives. Financial history needs stable references.

**Decision:** Accounts are created with their ledger account; type and currency never change. Archive is allowed only at zero balance, blocks new postings, and requires explicit unarchive. Delete is allowed only with no postings. Categories archive only after active children are archived; archived categories block new postings and new/edited budgets, but linked refunds and reversals of earlier transactions can use them. Delete requires no ledger account, no children and no budget; kind is fixed once ledger account, budget or children exist; unarchive requires an active parent. Tags archive to block new attachments; used tags can be archived but not renamed or deleted; unused tags can be deleted; posted transaction tags are immutable.

**Alternatives:** Cascading deletion loses financial history. Allow editing account types or category kinds creates ambiguous reports. Hard-blocking every archived-category correction makes legitimate reversals impossible.

**Consequences:** Users must archive and unarchive explicitly, and unused items can still be deleted. Shared pure functions must use the same active/archived predicates for UI and API. The database triggers encode the rules.

## ADR-013: Audit event catalogue and metadata allow-list

**Status:** Accepted

**Context:** A JSONB metadata column accepts arbitrary secrets or personal data. Free-form action names cannot be covered reliably and are hard to monitor.

**Decision:** Register every `(action, target_type)` pair in `audit_event_types` and enforce a composite foreign key. Allow only the metadata keys in `audit_metadata_keys` (`reason_code`, `scope`, `result_code`, `rate_limit_scope`, `privacy_notice_version`, `method`, `count`) with scalar values and strings at most 100 characters. Never put free text, amounts, usernames, IPs, tokens or codes in metadata. Success events commit in the business transaction; failed auth events are best-effort without changing the response. The coverage matrix in the architecture document lists every action.

**Alternatives:** Free-form JSON is flexible but unclassifiable and a privacy hazard. A separate unstructured text log is harder to make append-only and query for investigations.

**Consequences:** Adding an event requires a migration and code update. Monitoring can rely on action names. The append-only trigger and role grants keep request roles from changing history.

## ADR-014: Database-claimed background jobs and direct connection pools

**Status:** Accepted

**Context:** Jobs must not double-process across restarts or more than one worker, and connection-scoped settings (`SET LOCAL app.user_id`) are unsafe if pooled incorrectly.

**Decision:** Jobs use a deterministic `job_name`/`run_key` row in `job_runs`, a transaction advisory lock for singleton work, and `FOR UPDATE SKIP LOCKED` for per-user erasure work. Heartbeat older than 15 minutes makes a run reclaimable, but correctness comes from row locks and idempotent external keys. Run worker roles in a separate process. At MVP scale connect directly to PostgreSQL with separate small pools (app_user 10, app_auth 4, worker 2), explicit statement/lock/idle-in-transaction timeouts, and per-transaction role/context. Do not introduce PgBouncer until measurements justify it; any pooler must support the same transaction semantics.

**Alternatives:** In-process `setInterval` with a single instance is simple but stops on deploy and duplicates in a second instance. A message queue adds infrastructure and duplicate-delivery handling. Large shared pools hide connection pressure.

**Consequences:** Multiple workers are safe for claimed rows. A stuck advisory lock or job needs a runbook. Connection pools and migration changes are part of capacity and security reviews.

## ADR-015: Singapore processing region, WORM journal and processor controls

**Status:** Accepted; the always-on (no-sleep) requirement is superseded by ADR-017.

**Context:** Cross-border transfers require a selected safeguard, and provider regions and terms change. The project owner intends to use hosting that is available for free. Sleeping free tiers were originally rejected; ADR-017 now accepts sleep and cold starts while keeping the other controls here.

**Decision:** Target production compute (`sin1`), primary PostgreSQL 16, PITR/daily backups and the WORM journal bucket in Singapore. The owner intends to use free-tier hosting where it qualifies; a free tier must permit commercial use, stay in the agreed region and provide the required backup/PITR and Object Lock retention (sleeping is allowed under ADR-017). Record provider terms, regions and any paid fallback at M0. No production personal data goes to a new region or processor without a data-map/notice update and a signed transfer agreement under ADR-009. Logs and monitoring stay in-region and redacted. Confirm all prices, regions, retention and subprocessors before loading production data.

**Alternatives:** Multi-region active-active is unnecessary at 1,000 users. US-only defaults are simpler but add a cross-border assessment. Free tiers are preferable on cost but often restrict commercial use or lack PITR, WORM retention or the required region; if no free tier meets the remaining mandatory controls, choose a compliant paid option or explicitly revise the requirement.

**Consequences:** The privacy notice and processor register must name the region and providers. Provider or region changes become a controlled decision, not a configuration tweak. If the chosen free tier, region or retention differs from the baseline, the data-map, notice and legal review must happen before production data is loaded.

## ADR-016: Scoped idempotency, API contracts and abuse limits

**Status:** Accepted

**Context:** V0.1 used a transaction-row idempotency key, which conflicts with permanent financial records and allows the same key to be confused across operations. Auth-only rate limits leave other expensive actions exposed.

**Decision:** Store idempotency only in `idempotency_keys`, unique on `(user_id, scope, key)`, with scope being the server-owned operation name, TTL 7 days. The 28 starred endpoints in `docs/planning/07-API-Contract.md` require an `Idempotency-Key` (16–128 URL-safe characters): accounts, categories, tags, budgets, manual rates, transactions, corrections, reversals, drafts and their deletes and action routes. The server checks the key **before** doing any work: same request hash replays the stored status and body (with `Idempotency-Replayed: true`, and no body for 204); a different hash returns 409. Expired keys are ignored and deleted before reuse. Otherwise the business transaction inserts its key as the last statement; on insert conflict it rolls back, reads the winner and returns that result or 409. Profile deletion takes no key because success revokes the session; public, auth and security-credential endpoints take none so secrets are never stored in replayable responses. API inputs are decimal/date strings with strict validation and stable error bodies mapped from stable SQLSTATEs. Search is literal, server-side, filtered and cursor-paginated (limit 1–100). Rate limits cover signup, sign-in, hash concurrency, reauth/password, recovery codes, device reset, export, deletion, manual rates, authenticated reads/writes and the public privacy contact form, as listed in the architecture matrix and API contract.

**Alternatives:** Transaction-row keys make idempotency permanent and collide across types. Offset pagination and wildcard search degrade and are hard to make stable. Per-IP-only limits fail behind shared networks and mobile carriers.

**Consequences:** A duplicate that loses the insert conflict rolls back its business transaction and reads the winner's response. The check-first replay path returns the stored response without re-running validation or writes. Scope names become part of the API contract. Limits and 429 responses need ongoing tests and monitoring.

## ADR-017: Sleeping free-tier hosting with cold starts and infrequent jobs

**Status:** Accepted. Supersedes the always-on (no-sleep) requirement in ADR-015 and PRD section 14; all other ADR-015 controls remain.

**Context:** The owner intends to run on free-tier hosting. Hosting that qualifies on region, commercial-use terms, backup/PITR and WORM retention may still sleep when idle and run scheduled jobs only infrequently. Requiring always-on hosting would force a paid plan before the product can launch.

**Decision:** Accept sleeping free-tier compute and infrequent scheduled jobs, provided the provider still permits commercial use, stays in the agreed region and meets the backup/PITR and Object Lock retention controls. The application tolerates cold starts with generous client timeouts and retries writes with the same idempotency key. Expiry is checked lazily on read and write for sessions, devices, reset requests, drafts and idempotency keys; correctness never depends on a purge having run. Erasure work may run journal, erase and acknowledge within one scheduled run when scheduling is daily, and no public endpoint triggers jobs. Argon2id's per-instance concurrency cap applies per running instance, not globally. Provider terms and accepted limits are recorded at M0; accepting a limit does not change a provider's terms of use.

**Alternatives:** Always-on free tiers or a paid always-on plan meet the original requirement but cost money or may not exist for the chosen stack. A queue or scheduler service adds cost and complexity. Accepting sleep without check-first idempotency and lazy expiry would risk duplicate writes and stale sessions.

**Consequences:** First requests after idle may be slow, and clients must retry safe reads and keyed writes on timeout. Jobs may run late; alerts and monitoring must treat missed schedules as expected within the provider's cadence. The 99% availability target is measured after warm-up. Security, backup/PITR, region and WORM retention controls are not waived; if a provider fails them, a compliant paid fallback is required.

## ADR-018: JournalStore abstraction with filesystem implementation for M6; Object Lock bucket at hosting

**Status:** Accepted (M6 owner gate decision, 29 December 2026). **Extends** ADR-011 (the erasure protocol is unchanged), ADR-015 (the Singapore Object Lock bucket remains the hosting requirement) and ADR-017 (sleeping-host single-run erasure; no control waived). It does not supersede any earlier ADR.

**Context:** M6 implements the durable erasure pipeline (`JOURNAL_PENDING → JOURNALED → DB_ERASED → COMPLETE`) and must be testable and reviewable now. Hosting is not provisioned (M0 provisioning items and the terms gate remain open; the Singapore S3 Object Lock bucket does not exist yet), no production personal data exists before hosting, and the protocol's storage dependency (`JournalStore`: deterministic key, conditional create, receipt/version, read-back) is independent of the storage backend. The owner approved three M6 gate decisions: (1) the journal is implemented behind a `JournalStore` interface with a filesystem implementation in M6, with the real Object Lock bucket at hosting; (2) runbooks and alert specifications are written now, while alert-delivery wiring is deferred to hosting; (3) a local logical-restore drill is approved for M6, while the full PITR drill remains gated on hosting (M7).

**Decision:**

1. **JournalStore interface.** The erasure journal is accessed only through a `JournalStore` abstraction with the semantics in architecture §8.2:
   - deterministic object key `erasure/<userId>.json`;
   - payload exactly `{userId, erasedAt, version}` and **nothing else** (no username, ledger content, free text or other personal data);
   - **idempotent conditional create**: writing an existing object with the same version is accepted as a retry and returns the existing receipt; a conflicting existing object is an error, never overwritten;
   - a durable **receipt/version** is returned by the store; the worker records `journal_version` and sets `JOURNALED` only after that receipt;
   - **read-back**: an independent reconciler reads the object back and verifies key, version and payload against the job before setting `COMPLETE` with `journal_acked_at`;
   - retention/purge: the M6 worker purges completed `erasure_jobs` DB rows 35 days after acknowledgement. The worker does **not** delete journal objects: journal-object deletion is a hosting-time concern handled by the Object Lock bucket lifecycle/retention on the hosted store. The local filesystem `JournalStore` deliberately has no delete operation (WORM-like; synthetic data only, manual cleanup of the directory is an out-of-band operator action).
2. **M6 backend — filesystem implementation.** The M6 worker stores journal objects in a filesystem directory outside the database and its dumps, implementing conditional create, receipt/version and read-back across the same interface. **The filesystem implementation is not WORM.** It has no Object Lock, no immutability and no enforced retention: anyone with filesystem access can alter or delete an object, and it is protected only by host access controls and backups of the drill environment. The store exposes only put/get — deliberately no delete — so the worker cannot purge journal objects in M6. This is acceptable **only** pre-production, because no production personal data exists before hosting; the filesystem store must not be used for production data. Until the hosted bucket exists, the erasure guarantee rests on the **protocol** — deterministic keys, conditional create, receipt/version, read-back reconciliation and restore re-application — not on storage immutability.
3. **Hosting-time switch.** Before any production personal data is loaded, the journal moves to the Singapore S3 Object Lock bucket with Versioning + Object Lock at creation, Compliance mode default retention 35 days, Block Public Access, encryption, lifecycle for noncurrent versions, and a journal-writer IAM role limited to `s3:PutObject` on `erasure/*` with no delete or retention-bypass permission. The switch replaces only the `JournalStore` implementation behind the same interface; the protocol, state machine, payload, key and read-back semantics do not change. The switch checklist (WORM retention/delete-denial verification, backup/PITR residency, processor agreements, the 35-vs-37-day retention arithmetic, and the hosted drill) is in `docs/runbooks/backup-restore.md` §5; the ADR-015 controls and hosting terms gate are not waived.
4. **Alert-delivery deferral.** The runbooks and alert specifications in `docs/runbooks/` are written now for every architecture §9.4/M6 alert (backup/PITR failure, stuck erasure jobs and retry spike, two consecutive job failures, 5xx/latency, auth 429 spikes, break-glass access, token/session incident, database saturation, breach notification). Delivery wiring to any sink (PagerDuty, email, webhook or similar) is **deferred to hosting**; until then, detection is the manual procedure in the runbooks (job tables, audit events, attempts/`last_error`, provider dashboards once hosted). Wiring a sink later automates the detection column only and does not change the procedures or thresholds.
5. **Drill gates.** A **local logical-restore drill** (`pg_dump` → isolated PostgreSQL 16 container → journal re-application → zero-residual check, using the filesystem `JournalStore` and synthetic data) is approved and performed in M6 (`docs/runbooks/backup-restore.md` §4). The **full PITR and hosted Object Lock drill** (real provider PITR restore within the 7-day window, scheduled-snapshot restore, WORM retention/delete-denial evidence, re-application, zero-residual, measured RTO ≤ 4 h and RPO ≤ 15 min) remains **gated on hosting at M7** and cannot be marked complete in M6 because no provider, PITR or Object Lock bucket exists yet. Restore promotion rules (isolated restore, never promote before reconciliation plus zero-residual, `ops.backup.restore` recorded) apply to both drills and any real restore.

**Alternatives:** Waiting for the hosted Object Lock bucket before implementing and testing the erasure pipeline would block M6 on unprovisioned accounts and the open terms gate, and would leave the state machine, worker and read-back unverified. Storing the journal in the primary database is rejected by ADR-011 because it is lost in the same restore. Calling a filesystem API directly without an interface would entrench a pre-production backend and make the hosting switch a rewrite rather than an implementation swap. Declaring the filesystem store "WORM-equivalent" via file permissions was rejected: permissions are not immutability and cannot support a compliance claim.

**Consequences:** The erasure state machine, worker, read-back and restore reconciliation are implemented and exercised in M6 with synthetic data, and the hosting switch is a bounded implementation of one interface. The M6 evidence proves the protocol and role checks only; it does **not** prove Object Lock retention, backup/PITR or the hosted WORM integration. Operational documentation must state the filesystem limitation plainly (no WORM claim in runbooks, incident notes or privacy evidence), and production data must not be loaded before the Object Lock switch and hosted drill. In M6 the worker purges completed `erasure_jobs` DB rows only; the filesystem `JournalStore` deliberately has no delete, and journal-object deletion is handled at hosting by the Object Lock bucket lifecycle/retention. The 35-day job/object retention versus the 30-day daily copies plus 7-day PITR window (37 days) arithmetic gap remains an open pre-provisioning item (`docs/records/14-Hosting-Decision.md` §2) and is carried visibly in the runbooks. Monitoring is specified but not wired until hosting; missed alerts before then are covered by manual review of `job_runs`, `erasure_jobs` and `audit_events` per the runbooks.
