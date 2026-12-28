# IRONVEIL — System Architecture

Hirushikanth Vidyanandan · V0.1 · 26 December 2026

## 1. Recommendation

Build a **modular monolith**: one web app, one API and one PostgreSQL database. It suits a single developer and 1,000 users, and lets each transaction save atomically. Microservices would add work without helping.

## 2. Overview

```mermaid
flowchart TB
    Web[React web app] --> API
    subgraph API[NestJS API]
        Identity[Identity and Recovery]
        Ledger[Ledger and Posting Engine]
        Budgeting
        Currency
        Reporting
        Lifecycle[Lifecycle and Erasure]
        Audit
    end
    Ledger --> DB[(PostgreSQL)]
    Identity --> DB
    Budgeting --> DB
    Reporting --> DB
    Lifecycle --> DB
    Audit --> DB
    Currency --> DB
    Currency --> Rates[Frankfurter v2 rates]
    DB --> Backup[Daily backups and WAL/PITR]
    DB --> Journal[(Erasure journal)]
```

The browser talks only to the API, and only the API reaches the database and the rate provider.

## 3. Technology

| Part | Choice | Reason |
|---|---|---|
| Frontend | React, Vite, TypeScript, Tailwind, TanStack Query | Same stack as Tally, so less to learn |
| Backend | NestJS, TypeScript | Clear module boundaries and guards |
| Data access | Prisma, with raw SQL for locks, triggers and reports | Typed queries with control where needed |
| Database | PostgreSQL 16 | Transactions, constraints and exact NUMERIC |
| Hosting | Vercel with a commercial-use plan, Render paid always-on instance, Neon with point-in-time recovery | Familiar, but free tiers sleep or forbid commercial use; confirm current terms and prices at build |

## 4. Backend modules

| Module | Owns |
|---|---|
| Identity and Recovery | Users, sessions, recovery codes, trusted devices, device reset requests, password change, sign-in delays and rate limits |
| Ledger | Accounts, categories, tags, transaction drafts, accounts' ledger accounts and the Posting Engine |
| Budgeting | Budgets and warnings |
| Currency | Frankfurter v2 rate fetching (pinned to Central Bank of Sri Lanka rates for LKR where published), caching and manual rates |
| Reporting | Read-only dashboard, reports, CSV and JSON export |
| Lifecycle | Profile export requests, deletion requests, erasure job, retention purges and the erasure journal |
| Audit | Append-only event log with request context |

There is no administrator or recovery-admin module. Only the **Posting Engine** may write posted transactions and postings. Only the Ledger module creates drafts; it converts one to a posted transaction through the Posting Engine.

## 5. Recording a transaction

1. The browser saves a draft with `POST /transaction-drafts` and an `Idempotency-Key`. The API validates shape and size, stores the typed payload in `transaction_drafts`, and writes nothing to postings.
2. To post, the browser calls `POST /transaction-drafts/:id/post` with an `Idempotency-Key`. Quick entry can instead call `POST /transactions` with the same payload and an idempotency key, which posts immediately.
3. The API checks the session and that the draft and every referenced account, category, tag and original transaction belong to the user; archived accounts, bad dates and currency scale are rejected.
4. In one database transaction it locks the original transaction (for refunds and reversals), inserts the transaction as DRAFT, inserts postings, changes status to POSTED so the trigger checks apply, deletes the draft, writes the audit event and stores the idempotency result.
5. A repeated key with the same request returns the stored first result; the same key with a different request hash returns 409 Conflict. Keys are kept 7 days.
6. Corrections call `POST /transactions/:id/correct`. One database transaction creates and posts the reversal and the replacement together, so a correction cannot half-finish. Reversals keep the original effective date; reports also show the posting date.

Database enforcement backs this up:

- Composite ownership foreign keys on accounts, categories, tags, transaction tags, postings and `original_transaction_id`; ledger accounts cannot reference another user's category.
- Triggers for balance per currency, immutable posted rows, reversal mirroring, refund limits, archived-account rejection, account type/currency immutability, category cycles, currency decimal scale, date bounds and audit append-only.
- Unique partial indexes for one posted reversal per transaction and one pending device reset per user.
- Idempotency keys are unique per `(user_id, scope, key)`; budget rows are unique per `(user_id, month, category_id)` with `NULLS NOT DISTINCT`.
- Erasure runs under a separate database role. The app's role does not own tables and has no TRUNCATE or audit UPDATE/DELETE.

## 6. API outline

| Area | Endpoints |
|---|---|
| Auth | POST /auth/register, /auth/login, /auth/logout, /auth/reauth, /auth/change-password; POST /auth/recovery-codes/regenerate |
| Recovery | POST /recovery/code; POST /recovery/device/request, /recovery/device/complete, /recovery/device/:id/cancel; GET /recovery/status |
| Accounts | GET, POST /accounts; GET, PATCH, DELETE /accounts/:id; POST /accounts/:id/archive, /accounts/:id/unarchive |
| Transactions | GET, POST /transactions; GET /transactions/:id; POST /transactions/:id/correct, /transactions/:id/refund |
| Drafts | GET, POST /transaction-drafts; GET, PATCH, DELETE /transaction-drafts/:id; POST /transaction-drafts/:id/post |
| Categories and tags | GET, POST /categories; PATCH, DELETE /categories/:id; GET, POST /tags; PATCH, DELETE /tags/:id |
| Budgets | GET, POST /budgets; PATCH, DELETE /budgets/:id |
| Rates | GET /rates; GET, POST, DELETE /rates/manual |
| Reports | GET /dashboard, /reports/summary, /balance-history; GET /reports/export.csv, /export.json |
| Settings and profile | GET, PATCH /settings; POST /profile/export, /profile/deletion, /profile/deletion/cancel |
| Security | GET /sessions, DELETE /sessions/:id; GET /trusted-devices, DELETE /trusted-devices/:id |

Every creating or posting POST accepts an `Idempotency-Key`. Money travels as strings, such as "1005.00", so JavaScript never rounds it. Sensitive endpoints (change password, regenerate recovery codes, delete profile) require recent reauthentication.

## 7. Security

- **Sessions:** server-side sessions in HttpOnly, Secure, SameSite cookies, expiring after 7 days of inactivity or 30 days in total, whichever comes first, and revoked on logout, password change or recovery. The web host forwards /api to the API to keep one origin. CSRF protection, HSTS and a Content Security Policy are required.
- **Passwords:** 15–64 characters, spaces allowed, no composition rules, no silent truncation and one documented Unicode normalization rule. Argon2id with parameters benchmarked on the hosting, starting at 64 MiB and 3 iterations. A semaphore caps concurrent hashes at what the instance's memory allows (initially 2); excess requests receive 429 with `Retry-After` instead of exhausting memory.
- **Sign-in delay:** after 5 consecutive failures, the next attempt waits min(2^(n-4), 900) seconds with ±20% jitter. Store `login_next_allowed_at`, reject earlier attempts with HTTP 429 and `Retry-After` without incrementing the count, and update state atomically under a row lock. Reset failures on success or after 30 minutes without a failure. Unknown usernames are verified against a dummy Argon2id hash and tracked in a username-hash bucket, so timing and 429 responses do not reveal existence. Add per-IP limits (for example 30 sign-in requests per minute, dropping to 10 after abuse), configure trusted proxy hops and trust forwarding headers only from those proxies, and rate-limit signup.
- **Sign-up enumeration:** a duplicate username is reported at sign-up because usernames are unique. Sign-up is rate-limited and this is accepted residual risk; every other response stays non-enumerating.
- **Change password:** requires the current password; failures are limited to 5 per session per 15 minutes and 20 per network address per hour. Recent reauthentication means re-entering the password within the previous 15 minutes, recorded on the session. Success revokes other sessions and trusted devices, rotates the current session, revokes and reissues recovery codes, and writes an audit event.
- **Recovery codes:** about 10 codes at signup, 16 random bytes each shown once as 26 Base32 characters, stored as peppered HMAC-SHA-256 hashes and compared in constant time. They never expire. Entry is limited to 10 failed attempts per username hash and 30 per network address in a rolling 24 hours, triggering a one-hour block; blocked entries are not counted; unknown usernames use dummy verification and count toward the network limit. A successful entry clears the username counter but not network counters. Any successful recovery, password change or manual regeneration replaces all codes and shows the new set once.
- **Trusted devices:** choosing remember-me issues a random token stored only as a hash, expiring after 90 days unused. It is not a sign-in credential. A reset request from that device creates one pending request per user, effective after 48 hours and expiring 7 days later. Request and completion attempts are rate-limited to 5 per device and 20 per network address per rolling hour, with repeated completion failures blocked for an hour. A pending request shows a banner in every active session. It is cancelled by any successful password sign-in, by use of a recovery code, or by a pre-existing session after recent reauthentication. Completion after the effective time and before expiry sets the new password, marks the request completed, revokes all sessions and trusted devices, rotates recovery codes and writes audit in one transaction.
- **Residual risk:** a stolen or shared remembered device can complete a reset after 48 hours if the owner does not sign in during the window. There is no email or phone channel, so the in-app banner is the only warning, and there is no administrative override. A user who loses all credentials cannot recover the account.
- **Authorisation:** every query is scoped to the signed-in user, with composite foreign keys in the database and automated cross-user tests including another user's transaction, category, tag and original-transaction IDs.
- **Recovery worker and limits:** PostgreSQL holds the attempt rows, buckets and rate-limit windows for the single-instance MVP; move to a shared limiter such as Redis if the API scales out. State updates are atomic under row locks.
- **Audit:** sign-in successes and failures, password changes, recovery events, revocations and operator break-glass access go into the append-only audit log with outcome, request ID and hashed network address, never passwords, codes, tokens or answers. Only erasure may scrub identity; only retention may delete rows older than 12 months.
- **Data protection:** passwords are Argon2id hashes; recovery codes, session tokens and device tokens are hashed; network addresses are stored only as keyed hashes; secrets live outside the database. Database and backups use provider encryption at rest and encrypted backups. CSV exports neutralise formula injection. A threat model is written in M0 and updated before release.
- **Operator access:** the product owner has no in-app access to user data. Break-glass production access needs MFA, is time-limited and logged; the normal app role cannot read or alter audit history.
- **Privacy:** privacy notice, retention jobs, export, deletion with erasure journal and restore re-erasure, processor agreements and a section 26 cross-border instrument are delivered as part of the plan (ADR-009).

## 8. Operations

- **Jobs:** daily rate fetch and rate history backfill; hourly expiry of sessions and pending device resets; daily purge of rate-limit rows, attempt rows, sign-in buckets and idempotency keys past their retention; daily audit retention (12 months); daily erasure of profiles past the 30-day grace period.
- **Backups:** encrypted daily copies kept 30 days plus continuous WAL / point-in-time recovery with a 7-day window, giving an RPO of at most 15 minutes. Restore drills run in M0 and again before release. The erasure journal is stored outside the database backups; after any restore, every user erased after the backup's timestamp is erased again.
- **Monitoring:** health check, error tracking, uptime alerts, latency alerts and failed-job alerts for rate fetch, cleanup, erasure and backup verification.
- **Hosting:** always-on paid plans with commercial-use terms. A sleeping instance would miss the 2-second target and skip jobs. Confirm the providers' processor terms as part of the privacy baseline; a breach runbook names the Authority's notification process and an in-app notice route.

## 9. Trade-offs and later changes

- Balances are summed from postings. This is simple and correct; add cached balances only if reports become slow.
- Jobs run inside the API. Move them to a worker when running more than one instance.
- A mobile app can reuse the API, but may need token-based sign-in.
- Rate limits, sign-in delay and recovery state live in PostgreSQL for the single-instance MVP; move to a shared limiter such as Redis if the API scales out.
- Administrator-assisted recovery and user TOTP/passkeys are deliberately out of the MVP; adding them requires a new ADR, a contact channel and a threat-model update.
- Clearing balances are shown as an exchange difference instead of realised gain/loss categories; add proper FX gain/loss reports later.
