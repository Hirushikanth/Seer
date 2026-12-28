# IRONVEIL — Product Requirements Document

Hirushikanth Vidyanandan · V0.1 · 26 December 2026

## 1. Overview

IRONVEIL is a public, web-based expense tracker that helps individuals see and understand their money across cash, bank accounts, e-wallets and credit cards. It keeps strict financial records, supports multiple currencies, needs no email address, phone number or bank access, and is designed to meet Sri Lanka's Personal Data Protection Act (PDPA) from the day its main duties start.

**Terms:** *User* (or *profile*) means a login identity; *account* means a financial account (cash, bank, e-wallet or credit card).

## 2. Goals and non-goals

**Goals**

- Show accurate balances, income and spending for each user.
- Keep a complete, auditable history of every financial change.
- Help users stay within monthly budgets.
- Collect as little personal data as possible and keep it secure.

**Not in the MVP**

- Administrator-assisted recovery, support overrides and knowledge-based questions
- TOTP and passkeys as sign-in methods
- Bank connections or synchronisation
- Shared or household accounts
- Transfers to other people
- Mobile app and offline use
- Realised exchange gain/loss classification (an unrealised exchange adjustment is shown)
- CSV import, receipts, recurring transactions, AI insights, savings goals, subscription and calendar features
- PDF reports, category icons, budget rollover and forecasting
- Breached-password checking (for example HIBP or a local deny-list)

## 3. Users and roles

| Role | Can do |
|---|---|
| User | Manage their own accounts, transactions, budgets, security and data |

The product owner operates the service as data controller but has no in-app support override. No one can reset a user's password, read their recovery codes or view their ledger through the application. Operator access to production systems follows section 13.

## 4. Authentication, sessions and recovery

- **AUTH-1** Sign up and sign in with a unique username and a password of at least 15 and at most 64 characters. Spaces and passphrases are allowed, there are no composition rules, and passwords are never silently truncated. Passwords use Unicode with one documented normalization rule. No email or phone number is collected. Because a username must be unique, sign-up is the one response that reveals whether a username is already taken; sign-up is rate-limited and this is an accepted enumeration point. Sign-in, recovery-code, trusted-device, password-change and reauthentication responses never reveal whether a username exists, including through timing.
- **AUTH-2** Hash passwords with Argon2id using parameters benchmarked on the hosting, starting at 64 MiB and 3 iterations. Cap concurrent hash computations to what the instance's memory allows (initially 2) and reject excess requests with 429 and `Retry-After` instead of exhausting memory. After 5 consecutive failed sign-in attempts, delay further attempts progressively: 2 seconds after the 5th failure, doubling after each further failure with ±20% jitter, capped at 15 minutes. Return HTTP 429 with `Retry-After` instead of waiting inside the request. Failures reset on success or after 30 minutes without a failure; attempts rejected during a delay do not increase the count. Unknown usernames take the same time and receive the same responses as known ones. Do not hard-lock the username.
- **AUTH-3** At signup, generate about 10 one-time recovery codes, each 16 random bytes shown once as 26 case-insensitive Base32 characters, and store only a peppered HMAC-SHA-256 hash. Codes do not expire. A signed-in user can regenerate the full set after re-entering their password, which immediately invalidates all old codes. Using a recovery code, completing trusted-device recovery or changing the password also revokes every remaining code and shows a fresh set once. Tell the user to store the username and codes safely and that using a code replaces the set.
- **AUTH-4** Sessions expire after 7 days of inactivity and 30 days in total, whichever comes first. Logout revokes the current session. Password change revokes all other sessions and every trusted device and rotates the current session. Recovery revokes all sessions and every trusted device.
- **AUTH-5** A signed-in user can change their password by entering the current and new passwords. Recent reauthentication means re-entering the password within the previous 15 minutes; the session stores when that happened. Failed reauthentication is rate-limited (5 failures per session per 15 minutes and 20 per network address per hour) and returns a generic response. On success the server updates the hash, revokes all other sessions and every trusted device, rotates the current session, revokes and reissues all recovery codes (shown once), and records an audit event.
- **AUTH-6** Recovery-code entry is rate-limited separately: 10 failed attempts per username hash and 30 per network address in a rolling 24 hours trigger a one-hour block. Entries during a block are rejected without recording another failure. Unknown usernames use the same dummy verification and generic response, and their failures count toward the network limit. A successful entry clears the username counter but not network counters.

Recovery is offered in this order:

1. **Recovery code.** Resets the password immediately and ends all sessions and trusted devices. All remaining codes are replaced and shown once.
2. **Trusted device.** A device where the user chose "remember this device", kept until 90 days unused. A reset requested from it takes effect after 48 hours. Any other signed-in session can cancel it as described below.

Administrator-assisted recovery, knowledge questions and claim codes are not part of the MVP. A user who loses the password, every recovery code and every trusted device cannot recover the account; say so at signup.

**Trusted-device rules**

- Choosing "remember this device" after password sign-in creates a random device token, stored only as a hash. It is not a sign-in credential. It lets that device request and complete a device recovery, expires after 90 days unused, and can be listed and revoked in settings.
- A trusted device can request a password reset. There is at most one pending request per user. The request takes effect 48 hours after it is made (`effective_at`) and closes as expired 7 days after that if unused. Request and completion attempts are rate-limited to 5 per device and 20 per network address in a rolling hour; repeated completion failures trigger a one-hour block.
- While a request is pending, show a prominent in-app security banner in every active session. There is no email or phone channel, so this banner is the only warning.
- A pending request is cancelled by any successful password sign-in, by using a recovery code, or from a session created before the request after recent reauthentication. Cancellation is audited.
- After the effective time and before expiry, the requesting trusted device can set a new password. In one database transaction the server updates the password, marks the request completed, revokes all sessions and trusted devices (including the requesting device), revokes and reissues all recovery codes (shown once), and records an audit event. The user then signs in with the new password.
- A stolen or shared remembered device can complete a takeover after 48 hours if the owner does not sign in during that window. The 48-hour wait, banner, cancellation rules, token hashing, request rate limits and absence of an administrative override are the mitigations; stronger device binding is post-MVP.
- Sign-in, password-change, recovery and revocation events go into the audit log with outcome and request context, and without passwords, codes, tokens or answers.

## 5. Accounts

- **ACC-1** Types: cash, bank, e-wallet and credit card. Users can have several of each.
- **ACC-2** Each account has a name, type, currency, opening balance, status and optional description.
- **ACC-3** Balances come only from ledger entries. An opening balance is recorded in the ledger and is not income. A zero opening balance creates no transaction. Negative opening balances are allowed for cash, bank and e-wallet accounts with a warning.
- **ACC-4** A credit card's opening balance is debt, not spending. The user enters the amount owed; the ledger stores it as a negative balance.
- **ACC-5** Accounts with posted transactions cannot be deleted. They can be archived only when the balance is zero. Archived accounts reject new postings until unarchived. Accounts with no postings can be deleted. An account's type and currency cannot change once it has a ledger account.
- **ACC-6** Negative cash, bank or e-wallet balances trigger a warning but are allowed.

### Bank withdrawal fees

- **FEE-1** Each bank account has a user-set withdrawal fee in its own currency. The default is 0.
- **FEE-2** When money is withdrawn from that account to cash, the fee is filled in automatically. The user can change it for that transaction.
- **FEE-3** The fee is a separate expense under "Bank charges" and counts toward budgets.
- **FEE-4** Changing the setting affects new transactions only. Posted records keep their original fee.
- **FEE-5** Deposits have no fee by default.

Example: with a fee of LKR 5, withdrawing LKR 1,000 reduces the bank by 1,005, adds 1,000 to cash and records an expense of 5.

## 6. Transactions and ledger

- **TXN-1** User types: income, expense, transfer, refund and reversal. Opening balance is a system type, created when an account is set up or its opening balance is corrected. It needs no category and is not income or spending.
- **TXN-2** Required: type, amount, account and date; category for income and expense. Optional: payee, notes and tags. A transfer also records its destination, and a cross-currency transfer records the amount received. A linked refund or a reversal records the original transaction.
- **TXN-3** Amounts are above zero and use no more decimal places than the currency allows. Dates cannot be in the future, are at least 1 January 2000, and use the user's time zone.
- **TXN-4** Drafts store everything the user has entered — type, amount, accounts, category, date, payee, notes, tags, fee, destination, amount received and original transaction — in a draft record. Drafts have no ledger effect, can be edited or discarded, and create no postings. Posting a draft validates ownership and builds the transaction and postings atomically, then removes the draft. A draft can also be posted directly from a single request.
- **TXN-5** Correct mistakes in one operation that, in a single database transaction, posts a reversal of the original and a replacement transaction. The reversal mirrors the original postings exactly, keeps the original effective date and records when it was made; if either part fails, nothing is saved. A reversal cannot itself be reversed, can happen only once, and is blocked while unreversed linked refunds exist. Because a reversal keeps the original effective date, it can change an earlier month's report; reports show the reversal together with its posting date.
- **TXN-6** Use double-entry accounting. Entries balance within each currency.
- **TXN-7** Use decimal-safe arithmetic only, never floating point.
- **TXN-8** Every transaction has a unique ID. Every creating or posting request accepts an `Idempotency-Key` scoped to the user and operation and kept for at least 7 days. Reusing a key with the same request returns the first result; reusing it with a different request returns 409 Conflict. This applies to transactions, draft posting, corrections, refunds, accounts, categories, tags, budgets and manual rates.
- **TXN-9** Every financial change is auditable.

## 7. Transfers

- **TRF-1** Transfers are only between the user's own accounts and are not income or expense.
- **TRF-2** Any transfer can have an optional fee in the source currency, recorded as a separate expense.
- **TRF-3** Cash withdrawal is a bank-to-cash transfer; deposit is cash-to-bank.
- **TRF-4** Between currencies, the user enters the amount sent and received. The transaction stores the effective rate, its date and its source, and balances each currency through hidden system clearing accounts.
- **TRF-5** Clearing accounts are not user accounts. Their value in the reporting currency is shown as an "Exchange difference" line in net worth and reports, so a cross-currency transfer at a user-entered rate explains any movement. Realised gain/loss classification is post-MVP.

## 8. Credit cards

- **CC-1** A purchase is an expense and increases the amount owed.
- **CC-2** Paying the bill is a transfer from another account to the card, not a second expense.
- **CC-3** The user may set a credit limit and due day. The app shows amount owed, available credit and an in-app due reminder.
- **CC-4** The user enters interest and late fees from the statement as expenses. The app does not calculate interest or minimum payments.

## 9. Refunds

- **REF-1** A refund is a new transaction. A linked refund points to the original expense; unlinked refunds are allowed.
- **REF-2** A linked refund must be in the same currency as the original purchase. Partial and multiple refunds are allowed, and linked refunds cannot total more than the purchase. Extra money is recorded as income or as an unlinked refund.
- **REF-3** An unlinked refund needs an expense category.
- **REF-4** A refund reduces spending in the month it is received, by effective date.
- **REF-5** A purchase with unreversed linked refunds cannot be reversed.
- **REF-6** Money returned in a different currency from the purchase is recorded as an unlinked refund or income, because exchange gain/loss tracking is out of scope.

## 10. Currencies and exchange rates

- **FX-1** Each account keeps its own currency. The user picks a reporting currency, LKR by default.
- **FX-2** Estimates use Frankfurter v2 behind an interface so the provider can be replaced. For LKR pairs, request the Central Bank of Sri Lanka source where Frankfurter publishes it and record the source on every rate; do not silently substitute another source.
- **FX-3** Use the transaction-date rate for history and the latest rate for current balances. If no rate is published for the exact date, use the most recent rate on or before that date and show its date.
- **FX-4** If rates are unavailable, use the last saved rate, show its date and still allow transactions. If no rate was ever saved, show each currency separately with no combined total.
- **FX-5** Actual amounts entered by the user always take priority over reference rates.
- **FX-6** A user can enter a manual rate when none is available. Manual rates are private to that user, must be positive with different base and quote currencies, and take priority over fetched or cached rates for the same pair and date.
- **FX-7** Converted report and budget totals are summed without intermediate rounding and rounded half-up to the target currency's smallest unit only at the end. The rate used, its date and source are retained.
- **FX-8** Every budget stores its own currency, defaulting to the reporting currency when created. Spending in other currencies converts at the transaction-date rate to the budget currency. Changing the reporting currency never changes a budget's numeric limit: existing budgets keep their currency and are shown converted at the latest rate with the rate date, or the user can edit them.
- **FX-9** The effective rate of a cross-currency transfer is stored on the transaction as rate, date and source.

## 11. Categories and budgets

- **CAT-1** Built-in categories are copied to each user at signup so every category has one owner. Users can add custom categories and subcategories; income and expense categories are separate. A subcategory has the same kind as its parent, and cycles are impossible.
- **BUD-1** Monthly overall and per-category budgets, each in an explicit currency.
- **BUD-2** Warn at 80% and when exceeded, with a progress bar.
- **BUD-3** Card purchases count at purchase time; repayments do not count.
- **BUD-4** A parent-category budget includes spending in all its subcategories; subcategory budgets remain separate.

## 12. Dashboard, history, reports and settings

- **Dashboard:** total and per-account balances, income, expenses, net cash flow, exchange difference, spending by category, recent transactions and budget progress.
- **History:** search and filter.
- **Reports:** daily, weekly, monthly, yearly and custom ranges; income against expense; category breakdown; balance history; exchange difference; CSV and JSON export.
- **Settings:** reporting currency, time zone, date and number formats, theme and default account. Security settings: change password, regenerate recovery codes, list and revoke sessions and trusted devices, export data, close the profile.

## 13. Privacy and data protection

The product owner is the controller under Sri Lanka's Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025). Under Gazette Extraordinary No. 2498/16, sections 2 and 3, Part I (processing duties, sections 4–12) and Part III (controllers and processors, sections 20–26) take effect on 1 January 2027. Part II data-subject rights and the penalty provisions have later commencement dates, so the product builds for them now.

**Data inventory and retention**

| Data | Purpose | Lawful basis | Retention |
|---|---|---|---|
| Username, password hash, settings | Provide and secure the account | Contract | Until erasure of the profile |
| Accounts, transactions, payees, notes, tags, budgets, manual rates, categories | Provide the tracker | Contract | Until erasure of the profile |
| Sessions, trusted-device hashes, recovery-code hashes, sign-in and recovery-code attempt data, rate-limit hashes (keyed hashes of usernames and network addresses) | Security, abuse prevention, recovery | Legitimate interests | Active rows while needed; attempt, bucket and rate-limit rows purged after 30 days; expired or revoked session/device rows purged within 30 days |
| Idempotency records | Prevent duplicate financial entries | Contract | Purged after 7 days |
| Audit events (actor and target identity, action, outcome, request ID, hashed network address, time) | Accountability and security investigations | Legitimate interests | 12 months; identity scrubbed at erasure |
| Backups | Recovery from failure | Legitimate interests | Daily copies 30 days; point-in-time recovery 7 days |
| Erasure journal (opaque user ID and time only) | Stop erased profiles returning after a restore | Legal obligation and legitimate interests | Kept while backups could contain the profile, then deleted |

The service is for adults, collects no email address, phone number, real name or bank credentials, and must not be used to store special-category data about others. Payee and notes fields are free text the user controls.

**Privacy duties**

- Publish a plain-language privacy notice at signup and in settings: controller identity and contact, purposes, lawful bases, recipients (hosting, database, storage and rate providers), transfers outside Sri Lanka, retention periods, user rights and the right to complain to the Data Protection Authority.
- Provide a published privacy contact channel (web form and address) separate from user accounts, since no user email is held. Answer requests within one month, with the extension allowed by the amended Act.
- Give users self-service export of their data (CSV and JSON) and erasure from settings.
- Record processor agreements with hosting, database, backup and rate providers, and list sub-processors.
- For transfers outside Sri Lanka, use a safeguard permitted by section 26 and the Authority's Directives No. 1 of 2026 before launch: binding corporate rules, an agreement with the recipient, a code of conduct, a certification scheme or a documented cross-border processing impact assessment. Record the assessment and name recipients and countries in the notice. Send no user identifiers to the rate provider.
- Maintain a Data Protection Management Programme: records of processing, a complaints channel, breach identification and notification to the Authority as required by section 23 (and in-app notice to affected users, as no email is held), retention jobs and an annual review.
- Assess whether a Data Protection Officer is required under section 20 and record the outcome. Operator access to production data is limited to a logged, MFA-protected break-glass procedure; routine support has no access to ledger data.
- Closing a profile requires the password. The account is suspended and can be cancelled by signing in within 30 days. After 30 days, erasure runs under a separate database role: user data is deleted and audit identity is scrubbed. Backups expire within another 30 days, and after any restore an erasure journal re-applies every erasure newer than the backup.
- Obtain legal review of the notice, contracts and cross-border instrument before launch.

## 14. Non-functional requirements

| Area | Requirement |
|---|---|
| Security | HTTPS and HSTS, secure cookies, CSRF protection, Content Security Policy, Argon2id with a concurrency cap, rate limits, append-only audit with outcome and request context, encrypted backups, least-privilege database roles |
| Export safety | CSV exports neutralise formula injection (`=`, `+`, `-`, `@`, tab and carriage return at the start of a cell) |
| Performance | 1,000 registered users, design load of 50 concurrently active users (about 20 requests per second), p95 page load under 2 seconds |
| Availability | 99% monthly, on always-on paid hosting plans with commercial-use terms |
| Backup and recovery | Point-in-time recovery with RPO at most 15 minutes, 7-day recovery window, daily copies kept 30 days, RTO at most 4 hours, restore tested at M0 and again before release |
| Platform | Responsive on phone and desktop browsers |
| Accessibility | Aim for WCAG 2.2 AA |
| Privacy | PDPA Part I and Part III readiness before 1 January 2027 |

## 15. Acceptance criteria

The MVP is done when:

- Every balance matches its ledger entries and every transaction balances per currency.
- The database rejects unbalanced postings, wrong-currency postings, amounts with too many decimals, dates before 2000 or in the future, posting to an archived account, changing a used account's type or currency, category cycles, reversal of a reversal, a reversal that does not mirror the original, refunds over the purchase or in another currency, and cross-user references in accounts, categories, tags, postings and original transactions.
- Retried identical create, post, correction and refund requests with the same key create no duplicates, and a reused key with a changed request returns 409 Conflict for every covered endpoint.
- Drafts save and restore every entered field and create no postings until posted; posting a draft is atomic and removes it.
- Posted records cannot be edited or deleted during normal use, and a correction saves the reversal and replacement together or not at all; the reversal keeps the original effective date and reports show its posting date.
- Replies and tests show that one user cannot access or reference another user's data.
- Progressive sign-in delays return 429 with `Retry-After`, reset as specified, and do not reveal whether a username exists. Sign-up is rate-limited and documented as the only username-enumeration point.
- Argon2id runs with the benchmarked parameters and a concurrency cap; excess hashing requests receive 429.
- Sessions expire after 7 days of inactivity or 30 days in total.
- Changing the password requires the current password, revokes other sessions and trusted devices, rotates recovery codes and is rate-limited.
- Recovery codes work once, are rate-limited (10 per username and 30 per network in 24 hours with a one-hour block), rotate on use, and never expire until used or revoked.
- Trusted-device recovery waits 48 hours, shows a banner in active sessions, is rate-limited (5 per device and 20 per network per hour), can be cancelled by sign-in, recovery code use or a pre-existing reauthenticated session, expires 7 days after the waiting period, and completes atomically with full revocation and code rotation.
- No administrator-recovery, knowledge-question or support-override endpoint exists.
- A withdrawal applies the account's fee, and changing the fee leaves past records unchanged.
- Budget warnings appear at 80% and when exceeded; budgets keep their currency when the reporting currency changes.
- Cross-currency transfers store the rate, date and source and show an exchange difference line.
- CSV export neutralises formula injection and the app sends a Content Security Policy.
- Audit events record outcome and request context without secrets.
- The privacy notice is published, data export works, deletion has its 30-day cancellation and erasure, and erased profiles do not return after restoring a backup.
- Processor agreements and a section 26 cross-border instrument are recorded before launch.
- A backup has been restored and the erasure journal re-applied in a test.

## 16. Assumptions to check

- Budgets store an explicit currency, defaulting to the reporting currency at creation.
- Month boundaries follow the user's time zone.
- The interface is in English only.
- Users are adults (18 or over).
- The controller is established in Sri Lanka; hosting is likely outside Sri Lanka and needs the section 26 safeguards above.
- Capacity planning uses 50 concurrently active users for the 1,000-user target; revisit after load testing.
