# IRONVEIL — Implementation Plan

Hirushikanth Vidyanandan · V0.1 · 26 December 2026

All nine ADRs (001–009) are accepted. Build the ledger early, because everything else depends on it. Calendar dates depend on weekly available time, which is not yet fixed; the effort column gives indicative focused developer-days (8-hour days including tests and document updates, excluding learning and scope changes). The ranges total roughly 50–66 days — about 40–53 weeks at 10 hours a week or 20–26 weeks at 20 hours a week. Re-estimate after M2.

## Milestones

| Milestone | Modules | Effort (dev-days) | Done when |
|---|---|---|---|
| M0 Foundation and privacy baseline | Setup, Operations | 2–3 | The app deploys, backups restore, and threat model and data map exist |
| M1 Identity | Identity | 7–9 | Users are isolated; sign-in, change password and recovery-code reset pass tests |
| M2 Ledger core | Ledger, Audit | 8–10 | Bad records are rejected and correction/refund invariants hold |
| M3 Daily use | Ledger, web | 9–12 | Real spending can be recorded and corrected from the UI |
| M4 Money features | Currency, Budgeting | 7–9 | Multi-currency, budgets and exchange difference work |
| M5 Insight and rights | Reporting | 6–8 | Dashboard and exports match the ledger; export works |
| M6 Trusted-device recovery and deletion | Identity, Lifecycle | 6–8 | Device recovery and profile erasure pass tests |
| M7 Release | All | 5–7 | PRD acceptance criteria pass |

## M0: Foundation and privacy baseline

- [ ] Create the repository, web app and API
- [ ] Set up PostgreSQL, Prisma, migrations, separate app and eraser roles, and CI
- [ ] Add linting, tests, dependency scanning and secret scanning
- [ ] Choose paid always-on hosting with commercial-use terms (Vercel Hobby is non-commercial; Render free sleeps; Neon needs PITR); record the chosen plans, regions and providers
- [ ] Enable encrypted daily backups and point-in-time recovery, and run a first restore drill
- [ ] Write the threat model, data map and retention schedule (ADR-009)
- [ ] Start the Data Protection Management Programme: records of processing, complaints channel, breach runbook, section 20 DPO assessment
- [ ] Sign or queue processor agreements and choose the section 26 cross-border instrument; deploy an empty app

## M1: Identity

- [ ] Create users, sessions, recovery codes, sign-in buckets, recovery-code attempts and rate-limit tables
- [ ] Register, sign in, sign out and reauthenticate; enforce 15–64 character passwords allowing spaces, with no composition rules or silent truncation, and document Unicode handling
- [ ] Implement Argon2id (benchmark from 64 MiB and 3 iterations), the concurrent-hash cap and 429 responses
- [ ] Add progressive sign-in delays (after the 5th failure, min(2^(n-4), 900) seconds with ±20% jitter; 429 + Retry-After; atomic updates; reset on success or after 30 minutes), dummy-hash checks and username-hash buckets for unknown usernames
- [ ] Add cookies, CSRF protection, HSTS, Content Security Policy, trusted proxy configuration, per-IP limits and signup rate limiting; accept signup enumeration in the privacy note
- [ ] Expire sessions after 7 days idle or 30 days absolute; add session revocation and list/revoke endpoints
- [ ] Issue about 10 recovery codes at signup (16 random bytes, 26 Base32 characters, peppered HMAC-SHA-256, shown once)
- [ ] Implement recovery-code redemption with immediate password reset, atomic revocation and code rotation; enforce 10 failed entries per username and 30 per network in rolling 24 hours with a one-hour block, dummy verification and generic responses
- [ ] Implement password reauthentication and change-password with reauth rate limits, session rotation, other-session/device revocation and recovery-code rotation
- [ ] Implement recovery-code regeneration after password reauthentication
- [ ] Add append-only audit events with outcome and request ID; record sign-in successes/failures, password changes, recovery-code use and sign-out without secrets
- [ ] Add username-enumeration timing/response tests, cross-user tests and rate-limit tests

## M2: Ledger core

- [ ] Create ledger tables and indexes: per-user built-in categories, composite ownership foreign keys on ledger accounts, tags, transaction tags, original transactions and postings
- [ ] Add triggers for immutability, balance per currency, currency decimal scale, date bounds, category cycles and kind, account type/currency immutability, archive-at-zero and archived-account rejection
- [ ] Add `transaction_drafts` with validated payload storage and `idempotency_keys` for all create and post endpoints (7-day retention)
- [ ] Write the Money type and decimal rules (strings in JSON, NUMERIC in PostgreSQL, no floating point)
- [ ] Build the Posting Engine for opening balance (zero creates nothing, negative allowed with warning, card debt), income, expense and transfer
- [ ] Implement reversal mirroring, one reversal per transaction, no reversal of a reversal, linked-refund cap in the same currency, and row locks against simultaneous refunds or reversals
- [ ] Implement atomic corrections (`POST /transactions/:id/correct`): reversal and replacement in one transaction with one idempotency key
- [ ] Add transaction tags with user ownership and immutability after posting
- [ ] Write tests for every rejected bad operation: unbalanced, wrong currency, extra decimals, year 2099 date, archived account posting, used account type/currency change, category cycle, reversal of a reversal, non-mirroring reversal, over-refund, cross-currency linked refund, cross-user account/category/tag/original references, posted-row edits and audit changes
- [ ] Test concurrent duplicate submissions and simultaneous refunds/reversals

## M3: Daily use

- [ ] Accounts: create, edit, list, archive, unarchive and delete unused accounts; show warnings for negative balances
- [ ] Categories (seeded built-ins plus custom and subcategories) and tags
- [ ] Screens for income, expense, transfer, refund and correction
- [ ] Drafts UI that saves and restores every field, posts atomically and discards
- [ ] Bank withdrawal fee filled in automatically (default 0; bank accounts only); changing it leaves posted fees unchanged
- [ ] Credit limit, amount owed and due reminder
- [ ] Transaction history with search and filters, showing posting dates on reversals
- [ ] Basic settings: reporting currency, time zone, date and number formats, theme and default account
- [ ] Integration tests that a draft creates no postings until posted

## M4: Money features

- [ ] Frankfurter v2 client behind a provider interface, pinned to Central Bank of Sri Lanka rates for LKR where published; backfill, cache and daily fetch job; record source
- [ ] Contract test that LKR rates and their source are returned
- [ ] Manual rates (private, positive, base != quote, override fetched rates for the same pair and date), missing-date rule, half-up end rounding and no-rate display
- [ ] Cross-currency transfers through hidden FX clearing accounts; store rate, date and source on the transaction; show the exchange difference line
- [ ] Budgets with explicit currency (default reporting currency), overall and per-category; parent budgets include subcategories
- [ ] Budget progress converts spending at the transaction-date rate; 80% and exceeded warnings; reporting-currency changes do not alter budget limits

## M5: Insight and rights

- [ ] Dashboard totals, exchange difference, spending by category and recent activity
- [ ] Reports for daily to custom ranges, income against expense, category breakdown and balance history showing rate dates and sources
- [ ] CSV export neutralising formula injection and JSON export of the user's data
- [ ] Settings/security screens: sessions, trusted devices (read-only until M6), export, privacy notice page and privacy contact

## M6: Trusted-device recovery and deletion

- [ ] Remember-this-device tokens (hashed, 90 days unused), list and revoke in settings
- [ ] Trusted-device reset request with 48-hour wait, 7-day expiry, one pending per user, request and completion rate limits (5 per device and 20 per network per hour, repeated completion failures blocked for an hour)
- [ ] Pending-reset banner in all active sessions; cancellation by password sign-in, recovery-code use or a pre-existing reauthenticated session
- [ ] Atomic completion: new password, completed status, all sessions and trusted devices revoked, recovery codes rotated, audit event
- [ ] Expiry job for pending reset requests
- [ ] Profile deletion request with password confirmation, 30-day cancellation by signing in, suspension during grace period
- [ ] Erasure job under the eraser role: delete user data, scrub audit identity, write to the external erasure journal, free the username
- [ ] Restore drill proving erased users are re-erased after a backup restore
- [ ] Retention purge jobs (30-day attempts/buckets/rate limits, 7-day idempotency, 12-month audit)

## M7: Release

- [ ] Update threat model and run security review: CSP, CSV injection, dependency and secret scans, Argon2 memory test under load
- [ ] Load test at 1,000 registered users, 50 concurrently active users (about 20 requests/second), p95 under 2 seconds
- [ ] Accessibility check against WCAG 2.2 AA
- [ ] Final backup restore drill with erasure re-application
- [ ] Privacy compliance review: published notice, processor agreements, section 26 cross-border instrument recorded, DPMP and DPO assessment filed, legal review completed
- [ ] Run every PRD acceptance criterion

## Every task is done when

- It has tests that pass in CI.
- It checks that the data belongs to the signed-in user.
- It has a security and privacy check where relevant.
- Related documents are updated if the design changed.

## Main risks

| Risk | Response |
|---|---|
| Ledger rules are harder than expected | Finish and test M2 before building screens; database triggers and invariant tests |
| Stolen or shared trusted device enables takeover | 48-hour wait, banner, cancellation rules, request rate limits and audit; no administrative override to social-engineer |
| Losing all credentials locks a user out permanently | Stated at signup; recovery-code rotation and device recovery; no support override |
| Argon2id memory exhaustion | Benchmark on hosting, cap concurrent hashes, 429 excess requests |
| PDPA or cross-border non-compliance | M0 privacy baseline, processor agreements and section 26 instrument before launch, legal review |
| Backup restore brings back erased profiles | External erasure journal and a tested re-erasure step after restore |
| Hosting sleeps or terms forbid commercial use | Paid always-on plans with commercial terms; verify at M0 |
| Sync or rate provider lacks LKR data | Contract test, pinned source, manual rates and no-rate display |
| Manual entry discourages regular use | Keep entry fast; validating the product with a few users after M3; import, recurring entries and offline use are post-MVP candidates with the evidence from that check |
| Scope grows | Keep new ideas in the post-MVP list |
