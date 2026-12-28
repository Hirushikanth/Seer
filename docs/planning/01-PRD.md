# Seer — Product Requirements Document

Hirushikanth Vidyanandan · V0.2 · 27 December 2026

V0.2 incorporates the second design review and the accepted API-contract changes. It replaces V0.1 where they differ; `docs/planning/07-API-Contract.md` is the accepted interface contract.

## 1. Overview

Seer is a public, web-based expense tracker that helps individuals see and understand their money across cash, bank accounts, e-wallets and credit cards. It keeps strict financial records, supports multiple currencies, needs no email address, phone number or bank access, and is designed to meet Sri Lanka's Personal Data Protection Act (PDPA) from the day its main duties start.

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

- **AUTH-1** Sign up and sign in with a unique username and a password of at least 15 and at most 64 Unicode code points. Usernames are 3–32 ASCII characters matching `[A-Za-z][A-Za-z0-9_-]{2,31}`, are lower-cased for uniqueness and are immutable after sign-up. Passwords allow spaces and passphrases, have no composition rules and are never silently truncated. Both username lookup and password hashing use NFC; the API must apply NFC before checking length 15–64. Whenever a password is set (sign-up, recovery-code reset, trusted-device reset completion or password change), the NFC-normalized password is also rejected if it contains the username case-insensitively or equals an entry in a small built-in list of obvious common passwords maintained in the API code; this is a limited built-in check, not a downloaded or large blocklist, and rejection returns a generic 422 validation error on the password field without echoing or logging the password. No email or phone number is collected. Signup requires an explicit 18-or-over affirmation and acceptance of the current terms and privacy notice; the database stores the affirmation time and the two version strings, not a date of birth. Because usernames are unique, sign-up is the one response that reveals whether a username is already taken; sign-up is rate-limited and this is an accepted enumeration point. Sign-in, recovery-code, trusted-device, password-change and reauthentication responses never reveal whether a username exists, including through timing.
- **AUTH-2** Hash passwords with Argon2id (v1.3, memory 64 MiB, 3 iterations, parallelism 1 as the initial benchmark point) using parameters benchmarked on the hosting. Cap concurrent hash computations to what the instance's memory allows (initially 2) and reject excess requests with 429 and `Retry-After` instead of exhausting memory. After 5 consecutive failed sign-in attempts, delay further attempts progressively: 2 seconds after the 5th failure, doubling after each further failure with ±20% jitter, capped at 15 minutes. Return HTTP 429 with `Retry-After` instead of waiting inside the request. Delay state is shared by known and unknown usernames and keyed by username hash plus network-address hash, so timing and 429 behaviour do not reveal existence. Failures reset on success or after 30 minutes without a failure; attempts rejected during a delay do not increase the count. Do not hard-lock the username.
- **AUTH-3** At signup, generate about 10 one-time recovery codes, each 16 random bytes shown once as 26 case-insensitive Base32 characters, and store only a peppered HMAC-SHA-256 hash. Codes do not expire. A signed-in user can regenerate the full set after re-entering their password, which immediately invalidates all old codes. Using a recovery code, completing trusted-device recovery, changing the password or cancelling a deletion request also revokes every remaining code and shows a fresh set once. Tell the user to store the username and codes safely and that using a code replaces the set.
- **AUTH-4** Sessions use a random 32-byte token (never a password or device token) stored only as a SHA-256 hash. They expire after 7 days of inactivity and 30 days in total, whichever comes first. Logout revokes the current session. Password change revokes all other sessions and every trusted device and rotates the current session. Recovery revokes all sessions and every trusted device. A request that changes state also needs the session's CSRF token, described in the architecture document.
- **AUTH-5** A signed-in user can change their password by entering the current and new passwords. Recent reauthentication means re-entering the password within the previous 15 minutes; the session stores when that happened. Failed reauthentication is rate-limited (5 failures per session per 15 minutes and 20 per network address per hour) and returns a generic response. On success the server updates the hash, revokes all other sessions and every trusted device, rotates the current session, revokes and reissues all recovery codes (shown once), and records an audit event.
- **AUTH-6** Recovery-code entry is rate-limited separately: 30 failed attempts per network address in a rolling 24 hours trigger a one-hour block for that address. Failed attempts are recorded with keyed username and address hashes for detection but never block a username, so a stranger cannot lock the owner out of recovery. Requests during an address block are rejected without recording another failure. Unknown usernames use the same dummy verification and generic response, and their failures count toward the network limit. A successful entry does not clear network counters.

Recovery is offered in this order:

1. **Recovery code.** Resets the password immediately and ends all sessions and trusted devices. All remaining codes are replaced and shown once.
2. **Trusted device.** A device where the user chose "remember this device", kept until 90 days unused. A reset requested from it takes effect after 48 hours. Any other signed-in session can cancel it as described below.

Administrator-assisted recovery, knowledge questions and claim codes are not part of the MVP. A user who loses the password, every recovery code and every trusted device cannot recover the account; say so at signup.

**Trusted-device rules**

- Choosing "remember this device" after password sign-in creates a random 32-byte device token, stored only as a hash. It is not a sign-in credential. It lets that device request and complete a device recovery, expires after 90 days unused, and can be listed and revoked in settings.
- A trusted device can request a password reset. There is at most one pending request per user. The request takes effect 48 hours after it is made (`effective_at`) and closes as expired 7 days after that if unused. Request and completion attempts are rate-limited to 5 per device and 20 per network address in a rolling hour; repeated completion failures trigger a one-hour block.
- While a request is pending, show a prominent in-app security banner in every active session. There is no email or phone channel, so this banner is the only warning.
- A pending request is cancelled by any successful password sign-in, by using a recovery code, or from a session created before the request after recent reauthentication. Cancellation is audited.
- After the effective time and before expiry, the requesting trusted device can set a new password. In one database transaction the server updates the password, marks the request completed, revokes all sessions and trusted devices (including the requesting device), revokes and reissues all recovery codes (shown once), and records an audit event. The user then signs in with the new password.
- A stolen or shared remembered device can complete a takeover after 48 hours if the owner does not sign in during that window. The 48-hour wait, banner, cancellation rules, token hashing, request rate limits and absence of an administrative override are the mitigations; stronger device binding is post-MVP. The in-app banner is only useful while the owner still has another active session.
- Sign-in, password-change, recovery and revocation events go into the audit log with outcome and request context, and without passwords, codes, tokens or answers.

## 5. Accounts

- **ACC-1** Types: cash, bank, e-wallet and credit card. Users can have several of each.
- **ACC-2** Each account has a name, type, currency, opening balance, status and optional description.
- **ACC-3** Balances come only from ledger entries. An opening balance is recorded in the ledger and is not income. A zero opening balance creates no transaction. Negative opening balances are allowed for cash, bank and e-wallet accounts with a warning. An account has at most one unreversed opening-balance transaction; changing it uses the correction flow.
- **ACC-4** A credit card's opening balance is debt, not spending. The user enters the amount owed; the ledger stores it as a negative balance. A card opening balance must be negative.
- **ACC-5** Accounts have three live operations. **Archive** is allowed only at a zero balance and blocks new postings until the user explicitly unarchives the account. **Unarchive** returns an archived zero-balance account to active use. **Delete** is allowed only when the account has never had a posted entry. Type and currency cannot change after creation because every account gets a ledger account immediately. Archived accounts and their history remain visible and exportable.
- **ACC-6** Negative cash, bank or e-wallet balances trigger a warning but are allowed. A positive credit-card balance (an overpayment) is also allowed with a warning.
- **ACC-7** Every account request and its audit event are committed together. Another user's account can never be read, changed or referenced; the database enforces the same rule as the API.

### Bank withdrawal fees

- **FEE-1** Each bank account has a user-set withdrawal fee in its own currency. The default is 0 and it must fit the currency's decimal places.
- **FEE-2** When money is withdrawn from that account to cash, the fee is filled in automatically. The user can change it for that transaction.
- **FEE-3** The fee is a separate expense under the built-in "Bank charges" category (`expense_bank_charges`) and counts toward budgets. Built-in categories cannot be renamed, archived, reparented or deleted.
- **FEE-4** Changing the setting affects new transactions only. Posted records keep their original fee.
- **FEE-5** Deposits have no fee by default.

Example: with a fee of LKR 5, withdrawing LKR 1,000 reduces the bank by 1,005, adds 1,000 to cash and records an expense of 5.

## 6. Transactions and ledger

- **TXN-1** User types: income, expense, transfer, refund and reversal. Opening balance is a system type, created when an account is set up or its opening balance is corrected. It needs no category and is not income or spending.
- **TXN-2** Required: type, amount, account and date; category for income and expense. Optional: payee, notes and tags. A transfer also records its destination, and a cross-currency transfer records the amount received. A linked refund or a reversal records the original transaction. A replacement created by a correction keeps the original's type.
- **TXN-3** Amounts are non-zero, use no more decimal places than the currency allows, and stay below 1,000,000,000,000,000. Dates cannot be in the future, are at least 1 January 2000, and use the user's time zone. API input is a decimal string, never a JavaScript number or scientific notation; excess decimal places are rejected, not rounded.
- **TXN-4** Drafts store everything the user has entered — type, amount, accounts, category, date, payee, notes, tags, fee, destination, amount received and original transaction — in a validated draft record. Drafts have no ledger effect, can be edited or discarded, and create no postings. Posting a draft validates ownership and builds the transaction and postings atomically, then removes the draft. A draft can also be posted directly from a single request. A draft untouched for 90 days expires and is purged; the expiry is shown in the interface.
- **TXN-5** Correct mistakes in one operation that, in a single database transaction, creates a `corrections` record, posts a reversal of the original and a replacement transaction of the same type. The reversal mirrors the original postings exactly, keeps the original effective date and copies its FX details; the replacement can change date, account, category, amount, payee, notes and tags. The pair is linked by the correction, cannot be half-saved, and is checked by a deferred database constraint. A transaction can be reversed only once; a reversal cannot itself be reversed; and reversing a purchase is blocked while unreversed linked refunds exist. Because a reversal keeps the original effective date, it can change an earlier month's report; reports show the reversal together with its posting date.
- **TXN-6** Use double-entry accounting. Entries balance within each currency. A reversal may span two currencies only when it reverses a cross-currency transfer.
- **TXN-7** Use decimal-safe arithmetic only, never floating point.
- **TXN-8** Every transaction has a unique ID. Every covered state-changing request requires an `Idempotency-Key`, scoped to the signed-in user and the server-owned operation name (for example `transactions.create`, not merely "transaction"), kept for 7 days. The server checks the key before doing work; reusing a key with the same request returns the first status and body (with no body for 204); reusing it with a different request returns 409 Conflict. Expired keys are ignored and deleted before reuse. Idempotency records live only in `idempotency_keys`; `transactions` has no idempotency column. The 28 covered operations are the starred endpoints in `docs/planning/07-API-Contract.md`: accounts, categories, tags, budgets, manual rates, transactions, corrections, reversals, drafts and their deletes. Profile deletion is not covered because a successful request revokes the session; public, authentication and security-credential endpoints are also unkeyed so secrets are not stored in replayable responses.
- **TXN-9** Every financial change is auditable with action, target, outcome, request ID, hashed network address and allow-listed metadata. Free text and secrets never go into audit metadata.
- **TXN-10** A transactional write requires a still-current session, a matching CSRF token for browser requests, and database context for the signed-in user. A request without that context sees no tenant rows.

## 7. Transfers

- **TRF-1** Transfers are only between the user's own accounts and are not income or expense.
- **TRF-2** Any transfer can have an optional fee in the source currency, recorded as a separate expense. A same-currency transfer has exactly one source and one destination account; the source is reduced by the amount received plus the fee.
- **TRF-3** Cash withdrawal is a bank-to-cash transfer; deposit is cash-to-bank.
- **TRF-4** Between currencies, the user enters the total amount sent from the source account, any fee, and the amount received. There is exactly one source and one destination account. The source account and source clearing account are in the source currency; the destination clearing account and destination account are in the destination currency. The fee exists only in the source currency. The amount cleared is the amount sent minus the fee, and the stored effective rate is `amount received / (amount sent - fee)`, rounded half-up to 10 decimal places for display and storage; the entered amounts are authoritative.
- **TRF-5** Clearing accounts are hidden system ledger accounts. Their reporting-currency value is shown as an "Exchange difference" line in net worth and reports, so a cross-currency transfer at a user-entered rate explains any movement. Realised gain/loss classification is post-MVP.
- **TRF-6** The transfer stores the rate, rate date and source. For a user-entered rate the source is `MANUAL`; for a fetched rate it is the named provider/source. Reversing the transfer copies those fields and mirrors every posting, including both clearing accounts and the fee.

## 8. Credit cards

- **CC-1** A purchase is an expense and increases the amount owed.
- **CC-2** Paying the bill is a transfer from another account to the card, not a second expense.
- **CC-3** A card can have an optional credit limit and due day (1–31). Amount owed is the negative of its ledger balance. If a limit is set, available credit is `limit - amount owed`; exceeding it shows a warning but never blocks a valid purchase. A refund posted to the card reduces the amount owed.
- **CC-4** A cash advance is a transfer from the card to another account, increasing the card debt; any fee is an expense. A positive card balance from overpayment is allowed with a warning.
- **CC-5** The user enters interest and late fees from the statement as expenses. The app does not calculate interest, minimum payments or statement balances.
- **CC-6** A due reminder appears in the app. A due day beyond the end of a month is clamped to that month's last day. There is no email or phone reminder channel.
- **CC-7** A card follows the account lifecycle: archive only at a zero balance, unarchive explicitly, delete only if it has never had a posted entry.

## 9. Refunds

- **REF-1** A refund is a new transaction. A linked refund points to the original expense and cannot be dated before that purchase; unlinked refunds are allowed.
- **REF-2** A linked refund must be in the same currency as the original purchase and must use expense categories from that purchase. Partial and multiple refunds are allowed, and for every category the sum of unreversed linked refunds cannot exceed that category's amount on the purchase. This per-category rule is stricter than a single overall total.
- **REF-3** An unlinked refund needs an active expense category and is the path for money returned in another currency or to a different category.
- **REF-4** A refund reduces spending in the month it is received, by effective date. A refund in an archived category is allowed only when it is linked to an original purchase in that category; it does not make the category available for new spending.
- **REF-5** A purchase with unreversed linked refunds cannot be reversed; reverse the refunds first. A refund can itself be reversed once; the cap then reflects only unreversed linked refunds.
- **REF-6** Money returned in a different currency from the purchase is recorded as an unlinked refund or income, because exchange gain/loss tracking is out of scope.
- **REF-7** Refunding more than the purchase does not become income automatically. Extra money must be recorded separately as income or an unlinked refund.

## 10. Currencies and exchange rates

- **FX-1** Each account keeps its own currency. The user picks a reporting currency, LKR by default. The supported currency catalogue is LKR, USD, EUR, GBP, INR, AUD, JPY, SGD, AED and CAD; LKR has 2 decimal places, JPY 0 and the others 2. A ledger account has exactly one currency, and its postings must use that currency.
- **FX-2** Estimates use Frankfurter v2 behind an interface so the provider can be replaced. For LKR pairs, request the Central Bank of Sri Lanka source where Frankfurter publishes it and record the source on every rate; do not silently substitute another source.
- **FX-3** Rate lookup for a date chooses the most recent rate date on or before the needed date, never a later date. If both a manual rate and a fetched rate exist for the chosen date and pair, the user's manual rate wins. Manual rates are private to that user. If no rate exists on or before the date, no conversion is invented.
- **FX-4** If rates are unavailable, use the last saved rate on or before the date, show its date and source, and still allow transactions. If no rate was ever saved, show each currency separately with no combined total.
- **FX-5** Actual amounts entered by the user always take priority over reference rates. A cross-currency transfer keeps the amounts and stored effective rate the user confirmed.
- **FX-6** A user can enter a manual rate when none is available. Manual rates are private to that user, must be positive with different base and quote currencies, and take priority over fetched rates for the same pair and date. Manual rates and fetched rates are estimates, never edits to posted amounts.
- **FX-7** Converted report and budget totals are summed without intermediate rounding and rounded half-up to the target currency's smallest unit only at the end. The rate used, its date and source are retained for display and export.
- **FX-8** Every budget stores its own currency, defaulting to the reporting currency when created. Spending in other currencies converts at the transaction-date rate to the budget currency. Changing the reporting currency never changes a budget's numeric limit: existing budgets keep their currency and are shown converted at the latest rate with the rate date, or the user can edit them.
- **FX-9** The effective rate of a cross-currency transfer is stored on the transaction as rate, date and source. It is not recomputed from later rate-provider data.

**Historical valuation policy**

- **Flows** (income, expense, refunds, category spending and budget progress) use the transaction's `effective_date` rate. A reversal uses the original effective date and therefore moves the flow back in that period; reports also show the reversal's posting date.
- **Stocks** (account balance, net worth and balance history) convert each account's balance at the latest available rate for current net worth, or at the period-end date for balance history. Each valuation shows the rate date and source.
- **Reports are derived, not stored.** If a fetched rate is corrected or a user adds a manual rate for an older date, later recalculation can change an estimate. Posted amounts, balances by currency and the ledger never change. An export includes the rate rows used so it remains reproducible.
- **Exchange difference** is the reporting-currency value of hidden FX clearing accounts, shown separately from user-account net worth. It explains why a transfer at one rate and a later valuation at another do not match.
- **Missing-rate presentation.** When any item in a combined total lacks a rate, do not silently omit it: show the converted subtotal with the uncovered currencies listed separately and a "rate missing" warning. When no rate exists at all, show currencies separately.

**Worked examples**

1. **Cross-currency transfer.** The user sends LKR 30,005 from a bank account, pays a LKR 5 fee and receives USD 100. Postings are bank −30,005 LKR, fee +5 LKR, LKR clearing +30,000, USD clearing −100 and USD account +100. The cleared amount is LKR 30,000 and the stored rate is 100 / 30,000 = 0.0033333333 (10 decimal places, half-up). If USD is later valued at LKR 310, USD 100 is worth LKR 31,000 in current net worth; the LKR clearing balance +30,000 and USD clearing balance −100 have a net reporting value of −LKR 1,000, shown as exchange difference.
2. **Missing date.** A purchase is effective 10 January. The only published rate on or before that date is for 8 January. The January report uses the 8 January rate and shows that date. If the user later adds a manual rate for 9 January, a February recalculation uses 9 January for that purchase and labels it `MANUAL`; the ledger still records the same purchase amount.
3. **Budget currency.** A budget is LKR 50,000. A USD 10 purchase is converted at its effective-date rate, summed exactly with other purchases, and only the final budget percentage is rounded. If no USD/LKR rate exists, the LKR progress is shown as partial and the USD 10 is listed as uncovered; no total is invented.

## 11. Categories and budgets

- **CAT-1** Built-in categories are copied to each user atomically at signup so every category has one owner. The 15 built-ins are income **Salary**, **Business**, **Interest**, **Other income** and expense **Food**, **Transport**, **Housing**, **Utilities**, **Health**, **Education**, **Entertainment**, **Shopping**, **Personal care**, **Bank charges**, **Other expense**; each has a stable `system_key`. Built-ins cannot be renamed, archived, reparented, kind-changed or deleted (only user erasure removes them). Users can add custom categories and subcategories; income and expense categories are separate. A subcategory has the same kind as its parent, and cycles are impossible.
- **CAT-2** Categories and tags can be archived. Archiving a parent category requires active subcategories to be archived first. Archived entries remain in history and exports.
- **CAT-3** Archived categories reject new postings and new or edited budgets. A linked refund or reversal of an earlier transaction may still post against an archived category. Deletion is allowed only when the category has no ledger account, no children and no budget. Kind cannot change once a category has a ledger account, a budget or children. A category may be unarchived only after its parent is active.
- **CAT-4** A tag can be archived, which blocks attaching it to a new transaction. A tag that has ever been attached cannot be renamed or deleted; an unused tag can be deleted. Tags on posted transactions cannot be changed.
- **BUD-1** Monthly overall and per-category budgets, each in an explicit currency. Overall budgets have no category. A budget for an expense category only; an income category cannot have one.
- **BUD-2** Progress is net expense for the period (expense minus refunds, excluding income and transfers), converted to the budget currency. For a parent-category budget, spending in all its subcategories counts; a subcategory budget covers only itself. Card purchases count when purchased; card repayments do not count.
- **BUD-3** Warning state is computed from the unrounded converted ratio: **OK** below 80%; **NEAR** at 80% or more and below 100%; **OVER** at 100% or more. Show the state as a persistent progress-bar label and amount, not as a repeated pop-up. Negative net spending is shown as 0% progress. At exactly the limit show "limit reached" in the OVER state. The app makes no push, email or phone warning.
- **BUD-4** Changing the reporting currency does not change a budget's limit or currency. A missing conversion rate leaves the affected spending uncovered and flagged, as in section 10.

## 12. Dashboard, history, reports and settings

- **Dashboard:** total and per-account balances in their own currencies with reporting-currency valuation where rates exist, income, net expenses, net cash flow, exchange difference, spending by category, recent transactions and budget progress with warning state.
- **History:** search and filter across payee, notes, category, tag, account, type, currency, amount range and effective dates. Search is server-side, case-insensitive and treats the query as literal text (no user-supplied wildcard or full-text syntax). Results use cursor pagination, newest effective date first, and show effective and posting dates for reversals. The API contract is in the architecture document.
- **Reports:** daily, weekly, monthly, yearly and custom ranges; income against expense; category breakdown; balance history; exchange difference; CSV and JSON export. Reports use effective dates and the policy in section 10.
- **Report formulas:** income is the negated sum of income-category postings; expenses are the sum of expense-category postings net of refunds; net cash flow is income minus expenses; account balance is the sum of posted postings for that account; net worth is the sum of user-account balances converted to the reporting currency; exchange difference is the reported value of FX clearing accounts. Transfers and card repayments do not enter income or expenses. A reversal changes the period of its original effective date and shows its posting date.
- **Settings:** reporting currency, time zone, date and number formats, theme and default account. Security settings: change password, regenerate recovery codes, list and revoke sessions and trusted devices, export data, and close the profile.
- **Free-text safety:** payee, notes and tag names are user-controlled and visible only to that user. The interface warns users not to enter other people's sensitive or special-category data. The service is not a password manager, document store or medical record. Search results and exports include only the owner's data.

## 13. Privacy and data protection

The product owner is the controller under Sri Lanka's Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025). Under Gazette Extraordinary No. 2498/16, sections 2 and 3, Part I (processing duties, sections 4–12) and Part III (controllers and processors, sections 20–26) take effect on 1 January 2027. As at 16 November 2026 the Authority had not appointed commencement dates for Part II (data-subject rights), Part IV or Part VII; the product builds for those duties now and the commencement status must be rechecked in the Gazette before launch.

**Data inventory and retention**

| Data | Purpose | Lawful basis | Retention |
|---|---|---|---|
| Username, password hash, settings, 18-or-over affirmation, accepted terms/privacy versions | Provide and secure the account | Contract; legal compliance | Until erasure of the profile |
| Accounts, transactions, payees, notes, tags, budgets, manual rates, categories, drafts | Provide the tracker | Contract | Until erasure; abandoned drafts expire after 90 days without update |
| Sessions, trusted-device hashes, recovery-code hashes, sign-in and recovery-code attempt data, sign-in buckets, rate-limit hashes (keyed hashes of usernames and network addresses) | Security, abuse prevention, recovery | Legitimate interests | Active rows while needed; attempt, bucket and rate-limit rows purged after 30 days, sign-in buckets after 30 minutes idle; expired or revoked session/device rows purged within 30 days |
| Idempotency records | Prevent duplicate financial entries | Contract | 7 days |
| Privacy contact requests (`privacy_requests`: contact string and message, received time) | Respond to data-subject and privacy enquiries without a user account | Legal obligation; legitimate interests | 12 months after receipt, then purged |
| Audit events (actor and target identity, action, outcome, request ID, hashed network address, allow-listed metadata, time) | Accountability and security investigations | Legitimate interests | 12 months; actor and target identity scrubbed at erasure |
| Erasure job rows | Prove journal, erase and acknowledgement steps | Legal obligation and legitimate interests | Completed job purged 35 days after acknowledgement |
| Backups | Recovery from failure | Legitimate interests | Daily copies 30 days; point-in-time recovery 7 days |
| Erasure journal (opaque user ID, journal version and time) | Stop erased profiles returning after a restore | Legal obligation and legitimate interests | 35 days after erasure, then deleted from the WORM store |

The service is for adults, collects no email address, phone number, real name or bank credentials, and must not be used to store special-category data about others. Payee and notes fields are free text the user controls. Hosting, database, backup, object storage and logs are targeted at Singapore; the subprocessor list records any other country before data is sent there.

**Privacy duties**

- Publish a plain-language privacy notice at signup and in settings: controller identity and contact, purposes, lawful bases, recipients (hosting, database, storage and rate providers), transfers outside Sri Lanka, retention periods, user rights and the right to complain to the Data Protection Authority. Record the notice version accepted by each user.
- Provide a published privacy contact channel (web form and address) separate from user accounts, since no user email is held. Answer requests within one month, with the extension allowed by the amended Act.
- Give users self-service export of their data (CSV and JSON) and erasure from settings.
- Record processor agreements with hosting, database, backup and rate providers, and list sub-processors.
- **Cross-border instrument selected:** a written data-transfer agreement with each overseas recipient, using the agreement instrument permitted by section 26 of the Act and the Authority's Personal Data Protection (Instruments for Cross-Border Data Flows) Directives No. 1 of 2026, supported by a documented transfer risk assessment. Do not send production personal data to a recipient until its agreement is signed and the legal review confirms that this instrument applies. If a recipient cannot use it, use another listed instrument before sending data or do not use that recipient. Keep records of recipients and countries in the notice. Send no user identifiers to the rate provider.
- Maintain a Data Protection Management Programme: records of processing, a complaints channel, breach identification and notification to the Authority as required by section 23 (and in-app notice to affected users, as no email is held), retention jobs and an annual review.
- Assess whether a Data Protection Officer is required under section 20 and record the outcome. Operator access to production data is limited to a logged, MFA-protected break-glass procedure; routine support has no access to ledger data.
- **Closing a profile.** The request requires the current password, recent reauthentication and a clear warning; it is not an idempotency-key endpoint because success revokes the caller's session. The account becomes suspended, all sessions, trusted devices and recovery codes are revoked, and the 30-day deletion fields are set. During the grace period only a successful password sign-in is allowed; it cancels deletion, restores access and issues a fresh recovery-code set. At the effective time, a worker creates the erasure job, writes the external journal, erases under the separate eraser role, scrubs audit identity and records acknowledgement. If any step fails, the user remains suspended and the job is retried; data is never partially erased. Backups expire within 35 days of erasure, and after any restore every journal entry is re-applied before the restored service receives traffic.
- Obtain legal review of the notice, contracts and cross-border instrument before launch; the project owner will take care of this review.

## 14. Non-functional requirements

| Area | Requirement |
|---|---|
| Security | HTTPS and HSTS, `__Host-` secure session cookie, CSRF token plus Origin checks, strict CSP, Argon2id with a concurrency cap, the rate limits in the architecture document, append-only audit with allow-listed metadata, encrypted backups, least-privilege database roles and row-level security |
| Export safety | CSV exports neutralise formula injection (`=`, `+`, `-`, `@`, tab and carriage return at the start of a cell) |
| Performance | 1,000 registered users, design load of 50 concurrently active users (about 20 requests per second), p95 page load under 2 seconds after warm-up; first requests after a cold start may be slower under ADR-017 |
| Availability | 99% monthly target, on hosting that permits commercial use and meets the region, backup and recovery requirements; the owner intends to use free-tier hosting where it qualifies. Sleeping free-tier hosting is accepted under ADR-017: cold starts and infrequent scheduled jobs are tolerated by client retry with the same idempotency key, lazy expiry checks and idempotent single-run workers. Region, commercial terms, backup/PITR and WORM retention controls are not waived |
| Backup and recovery | Point-in-time recovery with RPO at most 15 minutes, 7-day recovery window, daily copies kept 30 days, RTO at most 4 hours including erasure reconciliation; restore tested at M0 and again before release |
| Platform | Responsive on phone and desktop browsers |
| Accessibility | Aim for WCAG 2.2 AA; keyboard and screen-reader flows for signup, entry, corrections, deletion and warnings |
| Privacy | PDPA Part I and Part III readiness before 1 January 2027; recheck Part II, IV and VII status before launch |

## 15. Acceptance criteria

The MVP is done when:

- Every balance matches its ledger entries and every transaction balances per currency.
- The supported catalogue contains the 10 currencies and 15 built-in categories with stable keys listed in this PRD; signup seeds the categories atomically and protects every built-in from rename, archive, reparent, kind change and delete.
- The database rejects: unbalanced postings; wrong-currency postings; amounts with too many decimals without rounding them; amounts outside the bound; dates before 2000 or in the future; posting to an archived account or category; changing a used account's type or currency; category cycles and mixed kinds; reversal of a reversal; a second reversal of the same transaction; a reversal that does not mirror the original or copy FX details; linked refunds dated before the purchase, in another currency or above the remaining amount for any purchase category; second opening balances on one account; correction pairs with a mismatched replacement type; destructive changes to built-in categories; and cross-user references.
- Opening balances, income, expense, transfers, refunds, reversals and corrections follow the posting templates in the domain model. A cross-currency reversal spanning two currencies is accepted when it mirrors a cross-currency transfer.
- A correction creates one correction record, one reversal and one same-type replacement, all posted or all absent. The reversal keeps the original effective date; reports show its posting date.
- Archived categories reject new postings and new or edited budgets, linked refunds/reversals of earlier transactions still work, and category/tag/account deletion follows the lifecycle rules. Deleting a used account, changing its type/currency, or deleting a used tag is rejected.
- Every owned row is isolated by both application filters and PostgreSQL row-level security. `app_user` sees no other user's account, transaction, category, tag, budget or rate and cannot read any erasure job, job run or audit history; `app_auth` has no ledger-table grant.
- Every one of the 28 starred operations requires an `Idempotency-Key` scoped per user and operation, checked before work: retried identical create, update, post, archive, delete, correction, reversal and refund requests create no duplicates and replay the first result (including bodyless 204s), while a reused key with a changed request returns 409 Conflict. Profile deletion and credential/security endpoints take no key. Idempotency records expire after 7 days, are deleted before reuse, and no permanent idempotency columns exist on transactions.
- Drafts save and restore every entered field, create no postings until posted, are removed atomically when posted, and expire after 90 days of inactivity.
- Posted records cannot be edited or deleted during normal use. Normal deletion is only through the erasure role; posted rows and audit rows are immutable to request roles.
- Progressive sign-in delays return 429 with `Retry-After`, reset as specified, share state for known and unknown usernames and do not reveal whether a username exists. Sign-up is rate-limited and documented as the only username-enumeration point.
- Argon2id runs with the benchmarked parameters and a concurrency cap; excess hashing requests receive 429.
- When a password is set at sign-up, recovery reset, device-reset completion or password change, a password containing the username or matching the small built-in obvious-password list is rejected with 422 `VALIDATION_FAILED`; passwords are never logged.
- Sessions expire after 7 days of inactivity or 30 days in total; the CSRF token is required for state-changing requests; cookies and CSP pass the browser security tests.
- Changing the password requires the current password, revokes other sessions and trusted devices, rotates recovery codes and is rate-limited.
- Recovery codes work once, are rate-limited (30 per network in 24 hours with a one-hour block; failures never block a username), rotate on use, and never expire until used or revoked.
- Trusted-device recovery waits 48 hours, shows a banner in active sessions, is rate-limited (5 per device and 20 per network per hour), can be cancelled by sign-in, recovery code use or a pre-existing reauthenticated session, expires 7 days after the waiting period, and completes atomically with full revocation and code rotation.
- No administrator-recovery, knowledge-question or support-override endpoint exists.
- A withdrawal applies the account's fee, and changing the fee leaves past records unchanged.
- Budget warning states appear as specified at 80% and 100%, budgets keep their currency when the reporting currency changes, and missing rates leave uncovered amounts flagged.
- Cross-currency transfers store the rate, date and source, follow the fee/clearing formulas and show the exchange difference line. The historical examples in section 10 pass as report tests.
- Credit-card opening debt, purchases, payments, refunds, overpayment, available credit, optional (nullable) credit limit and due day, due-day clamping and over-limit warnings behave as specified.
- CSV export neutralises formula injection and the app sends the Content Security Policy.
- Audit events record outcome and request context without secrets; metadata keys and outcomes outside the allowlist are rejected; coverage includes every action listed in the architecture matrix.
- The privacy notice is published, the public privacy-request form stores immutable requests for 12 months under its rate limit, data export works, deletion uses the suspension/cancellation rule, and erasure follows the journal → erase → acknowledge protocol. An erased profile does not return after restoring a backup and re-applying the journal.
- Cold starts and infrequent scheduled jobs are handled: clients time out and retry writes with the same idempotency key, reads and writes check lazy expiry, and no public endpoint triggers worker jobs.
- Processor agreements and the selected section 26 transfer agreements are recorded before launch.
- A backup has been restored, the erasure journal re-applied and the restored service tested before release.

## 16. Assumptions to check

- Budgets store an explicit currency, defaulting to the reporting currency at creation.
- The supported currency catalogue is the 10 seeded ISO 4217 codes (LKR, USD, EUR, GBP, INR, AUD, JPY, SGD, AED, CAD), and the 15 built-in categories are the seeded starter catalogue; adding either needs a migration and metadata update.
- Month boundaries follow the user's time zone.
- The interface is in English only.
- Users are adults (18 or over); age is affirmed, not verified.
- The controller is established in Sri Lanka. Production processing, storage, backups and logs are targeted at Singapore with written transfer agreements; any other location needs a data-map and notice update first.
- Capacity planning uses 50 concurrently active users for the 1,000-user target; revisit after load testing.
- The effective dates in Gazette No. 2498/16 and any later commencement Gazette must be rechecked before launch.
