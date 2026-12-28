# IRONVEIL — Domain Model

Hirushikanth Vidyanandan · V0.1 · 26 December 2026

## 1. Core idea

Everything that moves money is a **Transaction** made of two or more **Postings**. Each posting adds to or takes from one **LedgerAccount**, and the postings in each currency must add up to zero. Balances, spending and budgets are all calculated from postings. A **TransactionDraft** stores what the user has typed before any of that happens.

## 2. Bounded areas

| Area | Contains | Responsibility |
|---|---|---|
| Identity and recovery | User, RecoveryCode, TrustedDevice, DeviceResetRequest, Session, RecoveryCodeAttempt, SignInBucket, AuthRateLimit | Who can get in |
| Ledger | Account, Category, Tag, LedgerAccount, Transaction, TransactionDraft, Posting, IdempotencyKey | Financial truth |
| Budgeting | Budget | Limits and warnings |
| Currency | ExchangeRate | Estimates for reports |
| Audit | AuditEvent | What happened and who did it |
| Lifecycle | DeletionRequest (on User), ErasureJournal | Export, deletion and retention |

There is no administrator role or support override in the MVP.

## 3. Entities

| Entity | Key attributes |
|---|---|
| User | id, username, passwordHash, settings, failedLogins, lastFailedLoginAt, loginNextAllowedAt, createdAt, deletionRequestedAt, deletionEffectiveAt |
| RecoveryCode | id, userId, codeHash, usedAt, revokedAt |
| TrustedDevice | id, userId, tokenHash, createdAt, lastUsedAt, expiresAt (90 days unused), revokedAt |
| DeviceResetRequest | id, userId, deviceId, status, createdAt, effectiveAt (createdAt + 48 hours), expiresAt (effectiveAt + 7 days), completedAt, cancelledAt, cancelReason, cancelledBySessionId |
| Session | id, userId, deviceId, tokenHash, createdAt, expiresAt (7 days of inactivity), absoluteExpiresAt (30 days), reauthenticatedAt, lastSeenAt, revokedAt |
| RecoveryCodeAttempt | id, usernameHash, addressHash, attemptedAt (failed entries only) |
| SignInBucket | usernameHash, failedLogins, lastFailedAt, nextAllowedAt (unknown usernames only) |
| AuthRateLimit | scope, keyHash, windowStart, count, blockedUntil |
| Account | id, userId, name, type, currency, status, description, withdrawalFee (bank only, default 0), creditLimit and dueDay (card only) |
| Category | id, userId, name, kind (income or expense), parentId, archivedAt. Built-ins are copied to each user at signup, so userId is always set |
| Tag | id, userId, name |
| LedgerAccount | id, userId, currency (exactly one), accountId, categoryId or systemCode (OPENING_EQUITY or FX_CLEARING), kind |
| Transaction | id, userId, type, status (DRAFT or POSTED), effectiveDate, postedAt, idempotencyKey, requestHash, correctionId, originalTransactionId, payee, notes, fxRate, fxRateDate, fxRateSource |
| TransactionDraft | id, userId, payload (typed form fields as JSON, validated on save and again on post), createdAt, updatedAt |
| Posting | transactionId, userId, ledgerAccountId, amount (Money, signed), currency |
| TransactionTag | userId, transactionId, tagId |
| Budget | id, userId, categoryId (empty for overall), month, limitAmount, currency |
| ExchangeRate | id, userId (set only for manual rates), base, quote, date, rate, source |
| AuditEvent | id, actorId, action, targetType, targetId, outcome, requestId, addressHash, occurredAt |
| IdempotencyKey | userId, scope, key, requestHash, responseStatus, resourceId, responseBody, createdAt, expiresAt |
| ErasureJournal | userId, erasedAt (kept outside primary database backups) |

**Value objects:** Money (decimal amount and currency) and ExchangeRate. They have no identity of their own.

**Sign-in rules:** Known users keep progressive-delay state on User; unknown usernames use a SignInBucket keyed by username hash, with a dummy Argon2id check and identical responses. After 5 consecutive failures, the delay before the next attempt is min(2^(n-4), 900) seconds with ±20% jitter; failures reset on success or after 30 minutes without a failure. Sign-up reveals whether a username is taken because usernames are unique; sign-in and recovery never do. Reauthentication is fresh for 15 minutes and is stored on the session as `reauthenticatedAt`.

**Recovery rules:** Recovery codes are single-use and never expire; using one, changing the password or completing a trusted-device reset revokes every code and issues a fresh set once. Failed recovery-code entries are capped at 10 per username hash and 30 per network address in a rolling 24 hours, triggering a one-hour block; failures during a block are not recorded, and unknown usernames use dummy verification and count toward the network limit. A trusted device requests a reset that takes effect after 48 hours and expires 7 days after that; at most one request is pending per user, and request or completion attempts are limited to 5 per device and 20 per network address in a rolling hour with repeated completion failures blocked for an hour. A pending request is cancelled only by a successful password sign-in, use of a recovery code, or a session created before the request after reauthentication. Completion is atomic: new password, completed status, revocation of all sessions and trusted devices, and recovery-code rotation.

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
    USER ||--o{ RECOVERY_CODE : holds
    DEVICE_RESET_REQUEST }o--|| TRUSTED_DEVICE : asks
```

## 5. How transactions post

A positive amount is money into a ledger account and a negative amount is money out.

| Event | Postings |
|---|---|
| Opening balance, LKR 45,000 | Bank +45,000; Opening equity −45,000 |
| Opening balance, LKR 0 | No transaction |
| Opening overdraft, LKR 2,000 | Bank −2,000; Opening equity +2,000 |
| Credit card opening debt, LKR 10,000 | Card −10,000; Opening equity +10,000 |
| Salary, 100,000 | Bank +100,000; Salary income −100,000 |
| Food paid in cash, 500 | Cash −500; Food expense +500 |
| Card purchase, 5,000 | Card −5,000; Shopping expense +5,000 |
| Card bill payment, 5,000 | Bank −5,000; Card +5,000 |
| Withdrawal, 1,000 with fee 5 | Bank −1,005; Cash +1,000; Bank charges +5 |
| LKR 30,000 to USD 100 | Bank −30,000 LKR; Clearing +30,000 LKR; Clearing −100 USD; USD account +100 USD |
| Refund of the cash purchase, 200 | Cash +200; Food expense −200 |
| Reversal of the salary | Bank −100,000; Salary income +100,000 |

A reversal repeats the original postings with opposite signs and the original effective date. A refund moves money back into an account and reduces the expense category. FX clearing accounts belong to a hidden system code and their reporting-currency value is shown as the exchange difference line.

## 6. Rules that must always hold

1. Postings in a transaction total zero in each currency.
2. Every ledger account holds one currency, and its postings must use it.
3. A posted transaction, its postings and its tags never change. Erasure may delete them only under the eraser role.
4. A transaction can be reversed only once, only if it is posted and not itself a reversal; the reversal must mirror the original postings, keep the original effective date, and wait until all linked refunds are reversed.
5. A linked refund must be in the same currency as its posted expense, and the sum of linked refunds never exceeds the purchase. Cross-currency money back is an unlinked refund or income.
6. An idempotency key is unique per user and operation; reusing it with a different request hash returns 409 Conflict. Keys are kept at least 7 days.
7. Everything a transaction or ledger account references belongs to the same user. Built-in categories are per-user copies, so there are no shared categories. A category tree has no cycles and a subcategory has its parent's kind.
8. An account can be archived only at a zero balance; archived accounts reject postings until unarchived. An account's type and currency cannot change once it has a ledger account. A zero opening balance creates no transaction.
9. A pending device reset can be cancelled only by a successful password sign-in, a recovery-code use, or a session created before the request after reauthentication.
10. Completing a trusted-device reset updates the password, closes the request, revokes all sessions and trusted devices, revokes and reissues recovery codes and writes an audit event in one transaction. Changing a password and using a recovery code also reissue recovery codes.
11. A user draft stores only the typed payload and has no postings. Posting it creates the posted transaction and postings, removes the draft and writes the audit event in one transaction.
12. Amounts have no more decimal places than their currency allows, and effective dates run from 1 January 2000 to today in the user's time zone.
13. Every cross-currency transfer stores its effective rate, rate date and rate source.
14. Audit events are append-only; only erasure may scrub identity and only retention may delete expired rows.

**Aggregate boundary:** posting a Transaction saves it and its Postings together or not at all. A saved draft is a separate TransactionDraft row with no Postings until it is posted. Rules 4 and 5 also need the original transaction locked while a new refund or reversal is saved, so two simultaneous requests cannot both pass.

## 7. Calculated, not stored

- **Account balance:** sum of its posted postings.
- **Amount owed on a card:** the negative of its balance.
- **Monthly spending:** sum of expense postings dated in that month. Card repayments are excluded automatically.
- **Budget spending:** a parent-category budget includes the sum for its category and all its subcategories; a subcategory budget covers only itself. Spending converts to the budget's currency at the transaction-date rate.
- **Reversed status:** true when a posted reversal points to the transaction.
- **Net worth:** user account balances converted to the reporting currency at the latest rate. The reporting-currency value of hidden FX clearing accounts is shown separately as **exchange difference**, because the ledger sums to zero in each currency but not after conversion.
- **Budget currency:** fixed on the budget. A reporting-currency change does not reinterpret the limit.

## 8. Modelling choices

- A fee is extra postings inside its transfer, so both are reversed together.
- Opening balance is a system transaction type (PRD TXN-1). A zero opening balance is simply not posted.
- The ledger allows several categories in one transaction, but the MVP screen offers one.
- Built-in categories are copied to each user at signup so ownership foreign keys need no exceptions.
- Drafts live in `transaction_drafts` with a validated payload rather than as postings or as columns on the immutable transaction.
- Budgets carry an explicit currency.
- Cross-currency refunds are unlinked; realised FX gain/loss is post-MVP.
- Trusted-device and recovery-code recovery are the only recovery paths. Administrator recovery, TOTP and knowledge questions are post-MVP; adding any of them needs a new ADR and threat model.
