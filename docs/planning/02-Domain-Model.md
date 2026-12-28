# Seer — Domain Model

Hirushikanth Vidyanandan · V0.2 · 27 December 2026

V0.2 aligns the domain with the corrected schema, second design review and accepted API contract (`docs/planning/07-API-Contract.md`). Where this document and V0.1 differ, V0.2 applies.

## 1. Core idea

Everything that moves money is a **Transaction** made of two or more **Postings**. Each posting adds to or takes from one **LedgerAccount**, and the postings in each currency must add up to zero. Balances, spending and budgets are all calculated from postings. A **TransactionDraft** stores what the user has typed before any of that happens.

## 2. Bounded areas

| Area | Contains | Responsibility |
|---|---|---|
| Identity and recovery | User, RecoveryCode, TrustedDevice, DeviceResetRequest, Session, RecoveryCodeAttempt, SignInBucket, AuthRateLimit | Who can get in |
| Ledger | Account, Category, Tag, LedgerAccount, Transaction, TransactionDraft, Posting, TransactionTag, Correction, IdempotencyKey | Financial truth |
| Budgeting | Budget | Limits and warnings |
| Currency | ExchangeRate | Estimates for reports |
| Audit | AuditEvent, AuditEventType, AuditMetadataKey | What happened and who did it |
| Privacy | PrivacyRequest | Data-subject and privacy enquiries from people without an account |
| Lifecycle | DeletionRequest (fields on User), ErasureJob, external ErasureJournal | Export, deletion and retention |

There is no administrator role or support override in the MVP.

## 3. Entities

| Entity | Key attributes |
|---|---|
| User | id, username, passwordHash, reportingCurrency, timeZone, preferences, adultAttestedAt, termsVersion, privacyNoticeVersion, createdAt, deletionRequestedAt, deletionEffectiveAt |
| RecoveryCode | id, userId, codeHash, createdAt, usedAt, revokedAt |
| TrustedDevice | id, userId, name, platform, tokenHash, createdAt, lastUsedAt, expiresAt (90 days unused), revokedAt |
| DeviceResetRequest | id, userId, deviceId, status, createdAt, effectiveAt (createdAt + 48 hours), expiresAt (effectiveAt + 7 days), completedAt, cancelledAt, cancelReason, cancelledBySessionId |
| Session | id, userId, deviceId, tokenHash, csrfTokenHash, createdAt, expiresAt (7 days of inactivity), absoluteExpiresAt (30 days), reauthenticatedAt, lastSeenAt, revokedAt |
| RecoveryCodeAttempt | id, usernameHash, addressHash, attemptedAt (failed entries only) |
| SignInBucket | usernameHash, addressHash, failedLogins, lastFailedAt, nextAllowedAt. Shared by known and unknown usernames |
| AuthRateLimit | scope, keyHash, windowStart, count, blockedUntil |
| Account | id, userId, name, type, currency, status (ACTIVE/ARCHIVED), description, withdrawalFee (bank only), creditLimit and dueDay (card only, both optional) |
| Category | id, userId, name, kind (INCOME/EXPENSE), parentId, archivedAt, systemKey (stable built-in key, otherwise null). Built-ins are copied per user at signup |
| Tag | id, userId, name, archivedAt |
| LedgerAccount | id, userId, currency (exactly one), accountId, categoryId or systemCode (OPENING_EQUITY or FX_CLEARING), kind |
| Transaction | id, userId, type, status (DRAFT/POSTED), effectiveDate, postedAt, correctionId, correctionRole, originalTransactionId, payee, notes, fxRate, fxRateDate, fxRateSource |
| TransactionDraft | id, userId, payload (typed form fields as JSON, validated on save and again on post), createdAt, updatedAt |
| Posting | id, transactionId, userId, ledgerAccountId, amount (Money, signed), currency |
| TransactionTag | userId, transactionId, tagId |
| Correction | id, userId, originalTransactionId, reversalTransactionId, replacementTransactionId, createdAt |
| Budget | id, userId, categoryId (empty for overall), month, limitAmount, currency |
| ExchangeRate | id, userId (set only for manual rates), base, quote, date, rate, source |
| AuditEvent | id, actorId, action, targetType, targetId, outcome, requestId, addressHash, metadata, occurredAt. Action/target must exist in AuditEventType |
| IdempotencyKey | userId, scope, key, requestHash, responseStatus, resourceId, responseBody (null only for 204), createdAt, expiresAt |
| PrivacyRequest | id, contact, message, createdAt, expiresAt (createdAt + 12 months). Not user-owned; immutable; purged after expiry |
| ErasureJob | userId, state, requestedAt, journalWrittenAt, journalVersion, erasedAt, journalAckedAt, attempts, lastError, updatedAt |
| ErasureJournal (external) | userId, journalVersion, erasedAt. WORM object outside the primary database and its backups |

**Value objects:** Money (decimal amount and currency), Rate (decimal with date and source) and Pool of postings. They have no identity of their own.

**No permanent idempotency on Transaction.** An idempotency key belongs to a request, not to a financial record. Keys live in `IdempotencyKey` for 7 days and are unique per `(userId, scope, key)`, where scope names the operation. The 28 starred operations in `docs/planning/07-API-Contract.md` require a key; keys are checked before work, and a 204 result has a null stored body.

**Session and CSRF rules.** A session token is random, stored only as a SHA-256 hash, and rotated **in place** on reauthentication and password change: the session row and its `createdAt` stay the same, so a pre-existing session can still cancel a device reset. The CSRF token is derived as `HMAC-SHA-256(serverKey, sessionToken)`; only the SHA-256 of that value is stored, and the server can re-derive it for `GET /session`. `app_auth` resolves sessions, writes credentials and updates rate limits; `app_user` performs financial, reporting, settings and export work with only read access to `sessions` for revalidation. Mixed operations validate under `app_auth` and run their work under `app_user` inside one transaction pattern.

**Sign-in rules:** A `SignInBucket` exists for a `(usernameHash, addressHash)` pair whether the username exists or not, so the delay path is identical. After 5 consecutive failures, the delay before the next attempt is `min(2^(n-4), 900)` seconds with ±20% jitter; failures reset on success or after 30 minutes without a failure. Usernames are lower-cased for uniqueness and are immutable. Passwords are NFC-normalized, measured in Unicode code points (15–64), never trimmed and never silently truncated. When a password is set (sign-up, recovery reset, device-reset completion or password change), it is rejected if it contains the username case-insensitively or equals an entry in the small built-in list of obvious common passwords; rejection returns 422 `VALIDATION_FAILED` without logging or echoing the value. Sign-up reveals whether a username is taken because usernames are unique; sign-in and recovery never do. Reauthentication is fresh for 15 minutes and is stored on the session as `reauthenticatedAt`.

**Recovery rules:** Recovery codes are single-use and never expire; using one, changing the password, completing a trusted-device reset or cancelling a deletion revokes every code and issues a fresh set once. Failed recovery-code entries are capped at 30 per network address in a rolling 24 hours, triggering a one-hour block for that address; failures are recorded with keyed username and address hashes for detection but never block a username, failures during a block are not recorded, and unknown usernames use dummy verification and count toward the network limit. A trusted device requests a reset that takes effect after 48 hours and expires 7 days after that; at most one request is pending per user, and request or completion attempts are limited to 5 per device and 20 per network address in a rolling hour with repeated completion failures blocked for an hour. A pending request is cancelled only by a successful password sign-in, use of a recovery code, or a session created before the request after reauthentication. Completion is atomic: new password, completed status, revocation of all sessions and trusted devices, and recovery-code rotation.

## 4. Relationship diagram

```mermaid
erDiagram
    USER ||--o{ ACCOUNT : owns
    USER ||--o{ CATEGORY : owns
    USER ||--o{ TAG : owns
    USER ||--o{ TRANSACTION : records
    USER ||--o{ TRANSACTION_DRAFT : saves
    USER ||--o{ TRUSTED_DEVICE : remembers
    USER ||--o{ SESSION : has
    USER ||--o{ DEVICE_RESET_REQUEST : requests
    ACCOUNT ||--|| LEDGER_ACCOUNT : has
    CATEGORY ||--o{ LEDGER_ACCOUNT : "one per user and currency"
    CATEGORY |o--o{ BUDGET : limits
    TRANSACTION ||--|{ POSTING : "2 or more"
    TRANSACTION ||--o{ TRANSACTION_TAG : tagged
    TAG ||--o{ TRANSACTION_TAG : labels
    LEDGER_ACCOUNT ||--o{ POSTING : receives
    TRANSACTION |o--o{ TRANSACTION : "refunds or reverses"
    CORRECTION ||--|| TRANSACTION : "original"
    CORRECTION ||--|| TRANSACTION : "reversal"
    CORRECTION ||--|| TRANSACTION : "replacement"
    USER ||--o{ RECOVERY_CODE : holds
    DEVICE_RESET_REQUEST }o--|| TRUSTED_DEVICE : asks
    USER ||--o| ERASURE_JOB : erases
```

## 5. How transactions post

A positive amount is money into a ledger account and a negative amount is money out. Every transaction is inserted as DRAFT, gets postings, then becomes POSTED in one database transaction.

| Type | Rule |
|---|---|
| OPENING_BALANCE | Exactly one account posting and one `OPENING_EQUITY` posting in one currency. At most one unreversed opening balance per account. Card amount must be negative (debt); cash, bank and e-wallet may be positive or negative (negative shows a warning). Zero means no transaction. |
| INCOME | One or more ACCOUNT postings, all positive; one or more INCOME CATEGORY postings, all negative. No system accounts. |
| EXPENSE | One or more ACCOUNT postings, all negative; one or more EXPENSE CATEGORY postings, all positive. No system accounts. |
| TRANSFER, same currency | Exactly one net-negative source ACCOUNT and exactly one net-positive destination ACCOUNT; optional fee postings are positive EXPENSE CATEGORY postings. No system accounts. |
| TRANSFER, cross-currency | Exactly one source ACCOUNT and one destination ACCOUNT; exactly one FX_CLEARING ledger in each currency. Clearing is positive in the source currency and negative in the destination currency. The fee is a positive EXPENSE CATEGORY only in the source currency. |
| REFUND, linked | Original must be a posted, not-reversed EXPENSE. Same currency. The refund cannot be dated before the purchase. Positive ACCOUNT postings, negative EXPENSE CATEGORY postings drawn only from categories on the original. Each category's cumulative unreversed linked refunds cannot exceed that category's original amount. |
| REFUND, unlinked | Positive ACCOUNT postings and negative EXPENSE CATEGORY postings. No system accounts. The path for cross-currency or different-category money back. |
| REVERSAL | Original must be posted and not itself a REVERSAL. Postings are the exact negation of the original per ledger account and currency. Keeps the original effective date and copies FX fields. At most one posted reversal per original. Blocked while any linked refund on the original is unreversed. |
| Correction | A correction consists of one ordinary REVERSAL of the original and a REPLACEMENT of the same type as the original. Both carry the correction ID and are posted in one transaction. |

Examples:

| Event | Postings |
|---|---|
| Opening balance, LKR 45,000 | Bank +45,000; Opening equity −45,000 |
| Opening overdraft, LKR 2,000 | Bank −2,000; Opening equity +2,000 |
| Credit card opening debt, LKR 10,000 | Card −10,000; Opening equity +10,000 |
| Salary, 100,000 | Bank +100,000; Salary income −100,000 |
| Food paid in cash, 500 | Cash −500; Food expense +500 |
| Card purchase, 5,000 | Card −5,000; Shopping expense +5,000 |
| Card bill payment, 5,000 | Bank −5,000; Card +5,000 |
| Withdrawal, 1,000 with fee 5 | Bank −1,005; Cash +1,000; Bank charges +5 |
| LKR 30,005 sent, fee 5, USD 100 received | Bank −30,005 LKR; Fee +5 LKR; LKR clearing +30,000; USD clearing −100; USD account +100 |
| Refund of the cash purchase, 200 | Cash +200; Food expense −200 |
| Reversal of the salary | Bank −100,000; Salary income +100,000 |

FX clearing accounts are hidden system accounts. Their reporting-currency value is shown as the exchange-difference line; it is not income or an expense.

## 6. Rules that must always hold

1. Postings in a transaction total zero in each currency. Every transaction has at least two postings.
2. Every ledger account holds one currency; its postings use that currency and no more decimal places than it allows. An account has one ledger account, created with it.
3. Posted transactions, their postings and their tags never change. Erasure may delete them only through the eraser role and a journaled job.
4. A transaction can be reversed only once, only if posted and not itself a reversal. The reversal mirrors the original, keeps the original effective date and copies its FX details. A purchase with unreversed linked refunds cannot be reversed.
5. A reversal may span two currencies only when the original is a cross-currency transfer. Other non-transfer transactions stay in one currency.
6. A linked refund is in the original's currency, is dated on or after the purchase and uses categories from the original. Per category, unreversed linked refunds never exceed the original category amount. A refund does not need the category to be active when it is linked to that original.
7. A correction is a single aggregate: one original, one reversal and one same-type replacement. It exists only if all three posted in the same transaction. A correction replacement cannot itself be a reversal; it can later be reversed by an ordinary reversal or corrected by a new correction like any other posted transaction.
8. Everything a transaction or ledger account references belongs to the same user. A category tree has no cycles and a subcategory has its parent's kind. The 10 supported currencies are seeded once in the reference table, and the 15 built-in categories are copied per user at signup; built-ins have a stable `systemKey` and cannot be renamed, archived, reparented, kind-changed or deleted (only erasure removes them), so there is no shared-category exception.
9. An account can be archived only at zero balance, rejects postings while archived, and can be unarchived explicitly. Type and currency never change after creation. An account with postings cannot be deleted.
10. A custom category can be archived after its active children are archived; its archive blocks new postings and new or edited budgets. Deletion is allowed only when unused by ledger accounts, children and budgets. Built-in categories are exempt from all of these changes. A used tag can be archived but not renamed or deleted; an unused tag can be deleted. Tags of posted transactions cannot change.
11. A pending device reset can be cancelled only by a successful password sign-in, a recovery-code use, or a session created before the request after reauthentication.
12. Completing a trusted-device reset updates the password, closes the request, revokes all sessions and trusted devices, revokes and reissues recovery codes and writes an audit event in one transaction. Changing a password, using a recovery code and cancelling deletion do the same for recovery codes.
13. A draft stores only the typed payload and has no postings. Posting it creates the posted transaction and postings, removes the draft and writes the audit event in one transaction. Drafts with no update for 90 days expire.
14. Amounts are non-zero, below 1,000,000,000,000,000 and have no more decimal places than the currency allows. Raw values are never rounded to fit. Effective dates run from 1 January 2000 to today in the user's time zone.
15. Every cross-currency transfer stores its effective rate, rate date and source. A same-currency transaction carries no FX fields.
16. Audit events are append-only. Only erasure may scrub actor/target identity; only the audit-maintenance role may delete rows older than 12 months. Metadata keys must be allow-listed and values scalar.
17. An erasure job moves only `JOURNAL_PENDING → JOURNALED → DB_ERASED → COMPLETE`. Database erasure runs only under the eraser role, only for a JOURNALED job, and marks `DB_ERASED` in the same transaction.
18. Tenant rows are filtered by PostgreSQL row-level security using the transaction's `app.user_id`. Missing context returns no tenant rows. `PrivacyRequest` is not tenant data: it has forced RLS with no policies and is reached only through `app_auth` for insert and `lifecycle_worker` for retention.
19. Built-in categories exist only as seeded per-user rows with `systemKey` and a matching kind at root level; the signing-up function creates all 15 atomically and idempotently.

**Aggregate boundaries.** Posting a Transaction saves the transaction, its Postings and tags together or not at all, and locks every referenced account, category and tag `FOR SHARE` in ID order before archive checks so a concurrent archive cannot race the posting. A draft is separate until posted and expires after 90 idle days by computed `updatedAt`, without relying on a purge job. A Correction saves the correction row, reversal and replacement together; its deferred constraint checks run at commit. Refund and reversal checks lock the original transaction `FOR UPDATE`, so simultaneous requests serialize. A device-reset request and completion each run in one transaction with the session/device changes they imply.

## 7. Calculated, not stored

- **Account balance:** sum of its posted postings.
- **Amount owed on a card:** the negative of its balance.
- **Monthly spending:** sum of expense-category postings dated in that month, net of refunds; reversals offset the original month because they keep the original effective date. Transfers and card repayments are excluded.
- **Budget spending:** a parent-category budget includes its category and all subcategories; a subcategory budget covers only itself. The unrounded total converts to the budget currency at each transaction's effective-date rate. Warning state is OK below 80%, NEAR from 80% to below 100%, OVER at 100% or more. Negative net spending displays as 0%.
- **Reversed status:** true when a posted reversal points to the transaction.
- **Net worth:** user-account balances converted at the latest available rates. The reporting-currency value of hidden FX clearing accounts is the separate **exchange difference** line.
- **Budget currency:** fixed on the budget. A reporting-currency change does not reinterpret the limit.

## 8. Modelling choices

- **Fees are postings inside the transfer**, so reversing or correcting the transfer moves the fee too.
- **Opening balance is a system transaction type** (PRD TXN-1). A zero opening balance is not posted. A second live opening balance is rejected.
- **The ledger allows several categories and accounts**, although the common entry screen offers one account and one or more categories.
- **Built-in categories are copied to each user** by the narrow `seed_builtin_categories(user)` function, atomically and idempotently, so ownership foreign keys and RLS need no exception. Their stable `systemKey` lets a bank withdrawal fee always post to `expense_bank_charges`.
- **Drafts live in `transaction_drafts`** with validated payload, not as postings or columns on the immutable transaction. Draft expiry is a retention flag computed from `updated_at`.
- **Idempotency is separate from Transaction** and scoped to an operation. Reusing a key for another operation is allowed; reusing it within the operation with a different request hash is not.
- **A Correction is a real entity**, not only two transaction IDs inferred from timestamps. Deferred constraints prove that the reversal and replacement point to the original and the same correction.
- **Budgets carry an explicit currency**; reports convert flows and stocks by the policy in PRD section 10.
- **Cross-currency refunds are unlinked**; realised FX gain/loss is post-MVP. Clearing balances are shown as exchange difference.
- **Trusted-device and recovery-code recovery are the only recovery paths.** Administrator recovery, TOTP and knowledge questions are post-MVP; adding any needs a new ADR and threat model.
- **Audit metadata is not free-form JSON.** Actions, target types and metadata keys are registered; values are short scalars.
- **A user erase is a journaled workflow**, not a cascading delete from a request role.
- **Privacy enquiries are stored separately from users** in `PrivacyRequest` for 12 months, because the contact form requires no account and must not be swept into erasure or tenant data.
