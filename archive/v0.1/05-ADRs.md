# IRONVEIL — Architecture Decision Records

Hirushikanth Vidyanandan · V0.1 · 26 December 2026

All records below are **Accepted**; there are no proposed or pending records. Changing a decision means adding a new ADR that supersedes the old one.

| ADR | Decision | Status |
|---|---|---|
| 001 | Modular monolith | Accepted |
| 002 | TypeScript stack with PostgreSQL | Accepted |
| 003 | Immutable double-entry ledger | Accepted |
| 004 | Draft, then post, with database guards | Accepted |
| 005 | Exact decimal money | Accepted |
| 006 | Server-side sessions | Accepted |
| 007 | Recovery without email or an administrator | Accepted |
| 008 | Frankfurter behind an interface | Accepted |
| 009 | Privacy and data protection baseline (PDPA) | Accepted |

## ADR-001: Modular monolith

**Status:** Accepted

**Context:** One developer, about 1,000 users, and transactions that must save atomically.

**Decision:** One API with separate modules and one database.

**Alternatives:** Microservices allow independent scaling but add deployment work and distributed transactions. Serverless functions cost little when idle but complicate connections and scheduled jobs.

**Consequences:** Simple to build and test. Module boundaries need discipline, and everything deploys together.

## ADR-002: TypeScript stack with PostgreSQL

**Status:** Accepted

**Context:** The ledger needs strong transactions and constraints, and a familiar stack saves time.

**Decision:** React and Vite, NestJS, Prisma and PostgreSQL.

**Alternatives:** Spring Boot or ASP.NET Core have mature decimal types but are a different stack from Tally. MongoDB is flexible but suits relational ledger rules less well.

**Consequences:** One language throughout. Triggers and some indexes need hand-written SQL, and decimals need care in JavaScript.

## ADR-003: Immutable double-entry ledger

**Status:** Accepted

**Context:** Financial records must be auditable and never silently changed.

**Decision:** Every movement posts balanced entries. Balances are calculated, and mistakes are corrected by reversal and replacement.

**Alternatives:** An editable transaction list with a stored balance is easier but loses history and can drift.

**Consequences:** Strong history and accurate balances. The model is harder to learn, and reports may later need cached totals.

## ADR-004: Draft, then post, with database guards

**Status:** Accepted

**Context:** An application bug must not be able to save unbalanced or edited records, and a saved draft must keep everything the user typed.

**Decision:** A draft is a row in `transaction_drafts` holding the typed form payload, with no postings. Only the Posting Engine writes posted records: it inserts a transaction as DRAFT, adds postings and marks it POSTED inside one database transaction. Triggers and composite foreign keys check balance, ownership, immutability, reversal mirroring, refund limits, archived accounts, currency scale, date bounds and category cycles. Corrections post a reversal and replacement together in one transaction. Every create and post endpoint takes an idempotency key.

**Alternatives:** Application checks alone are simpler but can be bypassed. Storing drafts on the transaction row does not fit any required fields because the posted row is immutable and has no place for unposted amounts, accounts or categories. A deferred constraint trigger also works but is harder to follow.

**Consequences:** The database enforces the core rules. Triggers need tests, and account erasure needs a separate role and an erasure journal so restores do not resurrect deleted profiles.

## ADR-005: Exact decimal money

**Status:** Accepted

**Context:** Floating-point numbers cause rounding errors.

**Decision:** NUMERIC in the database, decimal types in the API and strings in JSON. Postings use at most the currency's decimal places.

**Alternatives:** Integer minor units are exact and fast but need care where currencies have different decimal places.

**Consequences:** Exact results. Plain JavaScript numbers must never be used for money, including in the browser.

## ADR-006: Server-side sessions

**Status:** Accepted

**Context:** Recovery must revoke sessions and devices immediately.

**Decision:** Random tokens in HttpOnly, Secure, SameSite cookies with 7-day rolling inactivity expiry and a 30-day absolute limit, revoked on logout, password change or recovery, with hashes stored in the database.

**Alternatives:** JWTs avoid a lookup but are hard to revoke before expiry.

**Consequences:** Easy revocation, one database lookup per request and CSRF protection required. A stolen cookie that keeps being used still expires at 30 days. A mobile app may need another method.

## ADR-007: Recovery without email or an administrator

**Status:** Accepted

**Context:** The product collects no email address or phone number, so it has no out-of-band channel to reach a user. An administrator-assisted path would need knowledge questions to identify the claimant and a contact channel to deliver a claim code; both are weak or missing, and a single administrator would be a high-value target with no backup.

**Decision:** Offer recovery codes first (about 10, single-use, stored as peppered HMAC hashes, shown once, never expiring) and a trusted device second. A trusted device holds a hashed token, expires after 90 days unused, and can request a password reset that takes effect after 48 hours. One request is pending per user; it shows a banner in every active session, is cancelled by any successful password sign-in, recovery-code use or a pre-existing reauthenticated session, and expires 7 days after the waiting period. Completion is atomic and revokes all sessions and trusted devices. Any recovery or password change rotates every recovery code. Recovery-code entry is rate-limited (10 per username and 30 per network address in rolling 24 hours, one-hour block) with dummy verification for unknown usernames. There is no administrator recovery, TOTP, knowledge question or support override in the MVP.

**Alternatives:** Email recovery was ruled out. Administrator recovery with knowledge questions was considered and dropped: it adds a privileged role, needs a contact channel that does not exist, and weak questions invite social engineering. Recovery codes alone would leave a user with a forgotten password and no saved codes stuck, so the trusted-device wait remains as a second path.

**Consequences:** Losing the password, every recovery code and every trusted device means permanent loss of access; signup says so. A stolen or shared remembered device can take over after 48 hours if the owner does not sign in during the window; the wait, banner, cancellation rule, request/completion rate limits (5 per device and 20 per network per hour), token hashing and absence of an override are the mitigations. Sign-up necessarily reveals whether a username is taken; sign-up is rate-limited and other responses stay non-enumerating. Adding administrator recovery later requires a new ADR, a contact channel and a threat-model update.

## ADR-008: Frankfurter behind an interface

**Status:** Accepted

**Context:** Reports need free historical rates, including LKR.

**Decision:** Use Frankfurter v2 behind a provider interface. Frankfurter offers Central Bank of Sri Lanka rates for LKR; pin that source for LKR pairs where it is published, record the source for every fetched rate, and never silently substitute a different source. Backfill and cache rates, and allow manual rates as a fallback. Manual rates are positive, private to the user, and override fetched rates for the same pair and date.

**Alternatives:** ExchangeRate-API Open Access needs attribution and is rate-limited. Manual rates avoid dependence but burden the user. Reading rates from another provider directly would add a second integration for little gain.

**Consequences:** No API key to manage. Estimates can be stale during outages, so their date and source are shown. The rate provider receives only currency pairs and dates, no user identifiers.

## ADR-009: Privacy and data protection baseline (PDPA)

**Status:** Accepted

**Context:** Sri Lanka's Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025), begins applying its core processing duties (sections 2–3, Part I, sections 4–12) and controller and processor duties (Part III, sections 20–26) on 1 January 2027 under Gazette Extraordinary No. 2498/16. Hosting, database and backup providers are likely outside Sri Lanka. The product holds financial data and login identifiers but no email, phone or real name.

**Decision:** Minimise data from the start (no email, phone, real name or bank credentials; network addresses stored only as keyed hashes). Publish a privacy notice at signup, keep retention schedules (attempt rows 30 days, idempotency 7 days, audit 12 months, daily backups 30 days, PITR 7 days), provide self-service export and deletion with a 30-day grace period and an external erasure journal, sign processor agreements, and use a section 26 transfer safeguard under the Authority's Directives No. 1 of 2026 before launch. Maintain a Data Protection Management Programme with records, a complaints channel, breach response and an annual review, and record the section 20 DPO assessment.

**Alternatives:** Treating privacy as "check before launch" leaves compliance work too late. Collecting an email address would improve notifications and recovery but increases personal data and was ruled out. Storing raw IP addresses would make rate limiting simpler but retains more personal data.

**Consequences:** Privacy work is scheduled from M0 to M7, not left to release. Every new data field or processor needs a data-map and retention update. Legal review of the notice, processor contracts and cross-border instrument is required before launch.
