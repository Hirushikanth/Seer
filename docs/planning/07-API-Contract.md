# Seer — API Contract

Hirushikanth Vidyanandan · V0.2 accepted · 27 December 2026

This is the accepted API contract for the Seer V0.2 PRD, architecture, database design and ADRs. Sections 1–10 and the OpenAPI 3.1 specification in section 11 are normative. Section 10 records the changes that were accepted and applied to the other V0.2 documents and schema.

## 1. Conventions

| Topic | Rule |
|---|---|
| Base URL | `/api/v1`, same origin as the web app. No CORS. |
| Format | JSON, UTF-8, `camelCase`. Requests with a body must send `Content-Type: application/json`; exports are the only file responses. |
| IDs | UUID strings. Exchange-rate IDs are positive numeric strings (`^[1-9][0-9]*$`). |
| Money and rates | Decimal strings, never JSON numbers. Pattern `^-?(0\|[1-9][0-9]{0,14})(\.[0-9]+)?$`; no `+`, spaces or exponent. Amounts have no more decimal places than the currency allows and stay below 1,000,000,000,000,000; excess decimals are rejected, not rounded. Rates are positive, at most 10 decimal places and use the same integer bound. |
| Dates | `YYYY-MM-DD` calendar dates. Transaction, opening-balance and report dates use the user's time zone and range from `2000-01-01` to the user's local today. A budget or dashboard `month` is the first day of its month. Exchange-rate dates range from `2000-01-01` to `current_date + 1 day` (server UTC). Timestamps are UTC ISO 8601. |
| Unknown request fields | Rejected with 422. Unknown response fields are ignored. |
| Amount signs | Entry amounts are positive and `type` gives the direction. Postings, balances and report values are signed. |
| Caching | `Cache-Control: no-store` on every response holding private data, every authenticated response and every export. |
| Tracing | Every response has `X-Request-Id` (UUID), repeated in error bodies. |
| Body limit | 32 KB for JSON request bodies; a draft payload is at most 16 KB. Bodies over the limit return 413; a non-JSON content type on a JSON body returns 415. |
| Headers | `Set-Cookie` accompanies signup, sign-in, session rotation, trusted-device creation and responses that clear a cookie. `Retry-After` (seconds) accompanies 429. `Idempotency-Replayed: true` marks a replay. `Content-Disposition: attachment` accompanies an export. |

## 2. Versioning

- The major version is in the path: `/api/v1`. The OpenAPI `info.version` follows semantic versioning (currently `1.0.0`).
- Compatible changes stay in v1: new endpoints, new optional request fields, new response fields.
- Breaking changes need `/api/v2`: removing or renaming a field, changing its type or meaning, adding a required request field, or tightening validation. A security fix may tighten v1, with a changelog entry.
- New enum values count as breaking, because clients switch on them.
- The only client is the Seer web app, deployed with the API, so do not build two versions side by side until a second client exists.

## 3. Authentication and authorization

| Level | Requirements | Database role |
|---|---|---|
| Public | Same-origin `Origin` on unsafe methods; rate limits | `app_auth` |
| Device | `__Host-seer_device` cookie; same-origin `Origin` on unsafe methods | `app_auth` |
| Session | `__Host-seer_session` cookie; `X-CSRF-Token` and same-origin `Origin` on unsafe methods | Session resolution under `app_auth`; financial, reporting, settings and export work under `app_user` with `app.user_id` |
| Session + reauth | Session with password entry in the last 15 minutes | Same as Session; the security operation itself runs under `app_auth` |

**Role boundaries.**

- `app_auth` owns credentials and security operations: signup, sign-in, recovery, trusted-device recovery, session resolution, sign-out, reauthentication, password change, recovery-code rotation, session and device revocation, device-reset request/cancel/complete, rate-limit counters, privacy-request inserts, profile deletion/cancellation and built-in category seeding. It has no grant on accounts, categories, tags, drafts, transactions, postings, budgets, exchange rates, idempotency keys, corrections or jobs.
- `app_user` runs authenticated accounts, categories, tags, drafts, transactions, budgets, manual rates, reports, exports, settings and the search/list queries. Its `users` access is column-limited: it cannot read `password_hash` or update deletion, attestation or username fields. It has read-only `sessions` access for revalidation and no identity-table writes. It cannot read audit history, erasure jobs, job runs, privacy requests or authentication-rate tables.
- Security routes (`GET /session`, `DELETE /session`, `POST /session/reauth`, `GET /sessions`, `DELETE /sessions/{id}`, `GET /trusted-devices`, `POST /trusted-devices`, `DELETE /trusted-devices/{id}`, `DELETE /device-reset`, `POST /security/password`, `POST /security/recovery-codes` and `POST /profile/deletion`) run under `app_auth`.
- A mixed financial route resolves the session under `app_auth`, then runs its financial or reporting work under `app_user` in the same transaction pattern with `app.user_id` set from the verified session. `app_user` may read its own session row through RLS to revalidate. The user ID never comes from the request.
- Sign-up creates the user, recovery codes and session under `app_auth` and seeds the 15 built-in categories through the narrow `seed_builtin_categories(user_id)` function, atomically and idempotently, in the same transaction.

**Session resolution and lazy expiry.** A guard hashes the session cookie token with SHA-256 and looks it up through `app_auth`. It rejects missing, revoked, expired, or absolute-expired rows (`revoked_at IS NOT NULL`, `expires_at <= now()`, or `absolute_expires_at <= now()`). Expiry is checked on read and write; the API never relies on a purge job having run. A valid session updates `last_seen_at` under `app_auth`.

**Cookies.** Both are `Secure; HttpOnly; SameSite=Lax; Path=/` with no `Domain`: `__Host-seer_session` and `__Host-seer_device`. The session cookie lasts 7 days idle and 30 days absolute. The device cookie lasts 90 days unused and is not a sign-in credential. Clearing a cookie sends `Set-Cookie` with an expired date. A valid device cookie resolves a non-revoked, non-expired `trusted_devices` row through `app_auth`.

**CSRF and Origin.** Every unsafe method — `POST`, `PUT`, `PATCH`, `DELETE`, including public, auth and device requests — requires `Origin` equal to the configured app origin. Missing or foreign `Origin` returns 403 `ORIGIN_REJECTED` before the controller; there is no `Referer` fallback. Every authenticated unsafe request also requires `X-CSRF-Token` matching the session's derived CSRF token, compared in constant time, or returns 403 `CSRF_INVALID`.

**CSRF token.** The database stores only hashes, so the token is derived as `HMAC-SHA-256(serverKey, sessionToken)`; `sessions.csrf_token_hash` stores the SHA-256 of that derived value. `GET /session`, signup, sign-in, reauthentication and password change return the derived token. The server re-derives it because it holds the raw session token from the cookie or response.

**Token rotation.** Sign-in and signup create a new session. Reauthentication and password change replace the token and CSRF hashes **in place** on the **same session row**, preserving `created_at`: a session created before a device-reset request can still cancel that request. Both responses send a fresh `Set-Cookie` and return the new `csrfToken`. Recovery, device-reset completion and password reset create no session; afterwards the user signs in. Recovery and device-reset completion clear both cookies.

**Reauthentication.** Password entry at sign-in or a successful password confirmation sets `sessions.reauthenticated_at = now()`. Reauthentication expires 15 minutes later (`reauthenticatedUntil = reauthenticated_at + 15 minutes`). Routes marked `Session + reauth` require a non-null timestamp within that window or return 403 `REAUTH_REQUIRED`. A wrong current password returns 401 `INVALID_CREDENTIALS`.

**Profile state during deletion.** A deletion request revokes every session, trusted device and recovery code and sets a 30-day grace period. During grace only a successful password sign-in is allowed for that account; it cancels the deletion, clears both deletion fields, issues a fresh session and a fresh recovery-code set, and returns `deletionCancelled: true`. After the effective time the profile is suspended: any valid credential attempt, including sign-in, returns 423 `PROFILE_SUSPENDED`; no API route cancels deletion or erases data. A new deletion request from an active account is allowed; profile deletion is not an idempotency-key endpoint because success revokes the caller's session.

**Trusted-device reset state machine.**

- `POST /auth/device-reset` requires a valid device cookie. If the user already has a `PENDING` request, including one created by another trusted device, it returns that request with 202 and changes nothing. If the latest request is past `expires_at` but still marked `PENDING`, it is first marked `EXPIRED`. Otherwise it creates one `PENDING` request with `createdAt = now()`, `effectiveAt = createdAt + 48 hours`, and `expiresAt = effectiveAt + 7 days`.
- `GET /auth/device-reset` returns the user's latest request for this device's user (lazy-expiring it if due), or 404 `NOT_FOUND` if none exists.
- A pending request is cancelled (**CANCELLED**) by a successful password sign-in (`cancelReason: PASSWORD_SIGNIN`), by recovery-code use (`RECOVERY_CODE`), or by `DELETE /device-reset` from a session created before the request after recent reauthentication (`REAUTH_SESSION`). The session route runs under `app_auth` and requires the caller's session to satisfy all three conditions; otherwise it returns 403 `RESET_CANCEL_DENIED` (wrong session age), 401 `UNAUTHENTICATED` (revoked/missing session), 403 `REAUTH_REQUIRED` (stale password entry), or 409 `RESET_NOT_PENDING` (no open request). Cancellation is audited.
- Completion (`POST /auth/device-reset/complete`) is allowed only from the trusted device that created the open `PENDING` request, after `effectiveAt` and at or before `expiresAt`. Another device receives 403 `DEVICE_MISMATCH`; before `effectiveAt` returns 409 `RESET_NOT_READY`; at/after `expiresAt` the request becomes **EXPIRED** and returns 409 `RESET_EXPIRED`; no open request returns 409 `RESET_NOT_PENDING`. Completion updates the password, marks the request `COMPLETED`, revokes every session and trusted device (including the caller), revokes and reissues recovery codes, returns those codes once, and writes audit events — all in one transaction.

**Ownership.** Another user's ID returns 404, the same as a missing one.

## 4. Status codes and errors

| Status | Meaning |
|---|---|
| 200 / 201 / 202 / 204 | OK / created / accepted for later / no content |
| 400 | Malformed JSON, cursor, query or header, including a missing or invalid `Idempotency-Key` |
| 401 | No valid session or device, or wrong credentials |
| 403 | `Origin`, CSRF, reauthentication, device-mismatch or reset-cancellation check failed |
| 404 | Not found, expired draft, missing rate, or owned by someone else |
| 409 | State conflict, including idempotency hash mismatch, duplicate name/username/rate, immutability and lifecycle conflicts |
| 413 / 415 | Body too large / not JSON |
| 422 | Validation or business rule failed |
| 423 | Profile suspended after the deletion grace period ended |
| 429 | Rate limited; includes `Retry-After` in seconds |
| 500 / 503 | Server error / temporarily unavailable |

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Check the highlighted fields.",
    "requestId": "6f1c2a9e-8d0b-4f57-9a43-1f6f0b2c7d11",
    "fields": [
      { "path": "amount", "code": "TOO_MANY_DECIMALS", "message": "LKR allows 2 decimal places." }
    ]
  }
}
```

Clients branch on `code`, never on `message`. `requestId` equals the response `X-Request-Id`. `fields` is present on validation failures and absent otherwise.

**Stable error codes.**

| Status | Codes |
|---|---|
| 400 | `MALFORMED_REQUEST`, `INVALID_CURSOR`, `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_IDEMPOTENCY_KEY` |
| 401 | `UNAUTHENTICATED`, `INVALID_CREDENTIALS` |
| 403 | `ORIGIN_REJECTED`, `CSRF_INVALID`, `REAUTH_REQUIRED`, `RESET_CANCEL_DENIED`, `DEVICE_MISMATCH` |
| 404 | `NOT_FOUND`, `RATE_NOT_FOUND` |
| 409 | `IDEMPOTENCY_KEY_REUSED`, `USERNAME_TAKEN`, `NAME_TAKEN`, `ALREADY_REVERSED`, `LINKED_REFUNDS_EXIST`, `BUDGET_EXISTS`, `OPENING_BALANCE_EXISTS`, `ACCOUNT_NOT_EMPTY`, `ACCOUNT_ARCHIVED`, `CATEGORY_ARCHIVED`, `TAG_ARCHIVED`, `RESOURCE_IN_USE`, `RESET_NOT_READY`, `RESET_EXPIRED`, `RESET_NOT_PENDING`, `RESET_ALREADY_PENDING`, `BUILT_IN_CATEGORY`, `CATEGORY_IN_USE`, `CATEGORY_HAS_ACTIVE_CHILDREN`, `CATEGORY_PARENT_ARCHIVED`, `DELETION_GRACE_ENDED`, `DELETION_STATE_CONFLICT`, `PURCHASE_REVERSED`, `INVALID_STATE_TRANSITION`, `IMMUTABLE_RECORD`, `RATE_EXISTS` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 415 | `UNSUPPORTED_MEDIA_TYPE` |
| 422 | `VALIDATION_FAILED`, `DATE_OUT_OF_RANGE`, `REFUND_EXCEEDS_REMAINING`, `REFUND_BEFORE_PURCHASE`, `CURRENCY_MISMATCH`, `CATEGORY_KIND_MISMATCH`, `CATEGORY_CYCLE`, `REFUND_ORIGINAL_INVALID`, `REVERSAL_ORIGINAL_INVALID`, `CORRECTION_ORIGINAL_INVALID`, `CORRECTION_TYPE_MISMATCH` |
| 423 | `PROFILE_SUSPENDED` |
| 429 | `RATE_LIMITED` |
| 500 | `INTERNAL_ERROR` |
| 503 | `SERVICE_UNAVAILABLE` |

**Stable SQLSTATE mapping.** Every trigger `RAISE EXCEPTION` in `../../schema/seer-v0.2.sql` uses a unique SQLSTATE `SE001`–`SE136`. Map failures by SQLSTATE, then named constraint/index, never by message text. Internal-only guards are included so the mapping is complete; they must not be reachable through a valid API request and map to 500.

| SQLSTATE(s) | HTTP | API code |
|---|---|---|
| `SE001`, `SE002`, `SE008`, `SE009`, `SE011`, `SE032`, `SE036`–`SE038`, `SE042`–`SE044`, `SE046`–`SE049`, `SE054`, `SE058`, `SE060`, `SE061`, `SE066`, `SE068`, `SE071`, `SE075`, `SE093`, `SE098` | 422 | `VALIDATION_FAILED` (or `DATE_OUT_OF_RANGE` for `SE032`) |
| `SE004` | 409 | `DELETION_GRACE_ENDED` |
| `SE005` | 409 | `DELETION_STATE_CONFLICT` |
| `SE010`, `SE012` | 409 | `ACCOUNT_NOT_EMPTY` |
| `SE013`, `SE015` | 409 | `BUILT_IN_CATEGORY` |
| `SE014`, `SE026`, `SE028` | 409 | `RESOURCE_IN_USE` |
| `SE018` | 409 | `CATEGORY_IN_USE` |
| `SE019`, `SE024` | 409 | `CATEGORY_PARENT_ARCHIVED` |
| `SE020` | 409 | `CATEGORY_HAS_ACTIVE_CHILDREN` |
| `SE021`, `SE025` | 422 | `CATEGORY_CYCLE` |
| `SE022`, `SE099`, `SE106` | 404 | `NOT_FOUND` |
| `SE023`, `SE053`, `SE057`, `SE074`, `SE100` | 422 | `CATEGORY_KIND_MISMATCH` |
| `SE030`, `SE031`, `SE087`, `SE088`, `SE090`, `SE094`–`SE096`, `SE121`–`SE124` | 409 | `IMMUTABLE_RECORD` |
| `SE035`, `SE117`, `SE118` | 409 | `INVALID_STATE_TRANSITION` |
| `SE039`, `SE091` | 409 | `ACCOUNT_ARCHIVED` |
| `SE040`, `SE092`, `SE101` | 409 | `CATEGORY_ARCHIVED` |
| `SE041`, `SE097` | 409 | `TAG_ARCHIVED` |
| `SE050` | 409 | `OPENING_BALANCE_EXISTS` |
| `SE076` | 422 | `REFUND_ORIGINAL_INVALID` |
| `SE077` | 422 | `REFUND_BEFORE_PURCHASE` |
| `SE078` | 409 | `PURCHASE_REVERSED` |
| `SE079` | 422 | `CURRENCY_MISMATCH` |
| `SE080` | 422 | `REFUND_EXCEEDS_REMAINING` |
| `SE081` | 422 | `REVERSAL_ORIGINAL_INVALID` |
| `SE084` | 409 | `ALREADY_REVERSED` |
| `SE086` | 409 | `LINKED_REFUNDS_EXIST` |
| `SE102` | 409 | `BUDGET_EXISTS` |
| `SE107` | 409 | `RESET_NOT_PENDING` |
| `SE108` | 409 | `RESET_NOT_READY` |
| `SE109` | 409 | `RESET_EXPIRED` |
| `SE111`, `SE113` | 401 | `UNAUTHENTICATED` |
| `SE112` | 403 | `RESET_CANCEL_DENIED` |
| `SE114` | 403 | `REAUTH_REQUIRED` |
| `SE125` | 422 | `CORRECTION_ORIGINAL_INVALID` |
| `SE128` | 422 | `CORRECTION_TYPE_MISMATCH` |
| All remaining `SE` codes (`SE003`, `SE006`, `SE007`, `SE016`, `SE017`, `SE027`, `SE029`, `SE033`, `SE034`, `SE045`, `SE051`, `SE052`, `SE055`, `SE056`, `SE059`, `SE062`–`SE065`, `SE067`, `SE069`, `SE070`, `SE072`, `SE073`, `SE082`, `SE083`, `SE085`, `SE089`, `SE103`–`SE105`, `SE110`, `SE115`, `SE116`, `SE119`, `SE120`, `SE126`, `SE127`, `SE129`–`SE136`) | 500 | `INTERNAL_ERROR` |

**Named constraints and indexes.** `users_username_lower_key` → 409 `USERNAME_TAKEN`. `categories_unique_name` and `tags_unique_name` → 409 `NAME_TAKEN`. `one_budget` → 409 `BUDGET_EXISTS`. `exchange_rates_manual_key` → 409 `RATE_EXISTS`. `one_reversal` → 409 `ALREADY_REVERSED`. `one_open_device_reset` is re-read as the existing pending request; if a race still surfaces it → 409 `RESET_ALREADY_PENDING`. CHECK constraint violations are validated before the database and map to 422 `VALIDATION_FAILED` if reached. A missing or foreign-owned referenced ID is resolved to 404 `NOT_FOUND` before insert; any other unexpected integrity violation is 500 `INTERNAL_ERROR`. Never return database text.

**Warnings.** Negative balances, overpaid cards and over-limit cards succeed and report `warnings`: `NEGATIVE_BALANCE`, `CARD_OVERPAID`, `OVER_CREDIT_LIMIT`.

## 5. Idempotency and pagination

**Required endpoints.** The **28** endpoints marked `*` require `Idempotency-Key` (16–128 URL-safe characters, `^[A-Za-z0-9_-]{16,128}$`). Missing key → 400 `IDEMPOTENCY_KEY_REQUIRED`; malformed key → 400 `INVALID_IDEMPOTENCY_KEY`. No other endpoint accepts a key; in particular `POST /profile/deletion`, public/auth/device endpoints and security-credential endpoints require none. Profile deletion revokes the session on success, so a repeated deletion request gets 401.

| Resource | Operations and scopes (28) |
|---|---|
| Accounts | `accounts.create`, `accounts.update`, `accounts.delete`, `accounts.archive`, `accounts.unarchive`, `accounts.opening_balance.update` |
| Categories | `categories.create`, `categories.update`, `categories.delete`, `categories.archive`, `categories.unarchive` |
| Tags | `tags.create`, `tags.update`, `tags.delete`, `tags.archive`, `tags.unarchive` |
| Drafts | `transaction_drafts.create`, `transaction_drafts.replace`, `transaction_drafts.delete`, `transaction_drafts.post` |
| Transactions | `transactions.create`, `transactions.reverse`, `transactions.correct` |
| Budgets and manual rates | `budgets.create`, `budgets.update`, `budgets.delete`, `rates.manual.create`, `rates.manual.delete` |

**Scope and request hash.** Scope is the server-owned operation name in the table. The request hash is SHA-256 over the UTF-8 canonical request: uppercase HTTP method, exact request path, and canonical body using RFC 8785 JSON Canonicalization Scheme (lexicographically sorted keys, no insignificant whitespace, array order preserved). Starred endpoints take no query string. An absent body hashes as zero bytes; an empty object is distinct from an absent body.

**Protocol.**

1. Under `app_user`, after resolving the session, look up `(user_id, scope, key)` **before** doing any work. If found and `expires_at <= now()`, it is expired: ignore it and delete the row before reusing the key. If found and unexpired with the same request hash, replay the stored status and body with `Idempotency-Replayed: true` and `Cache-Control: no-store`; do not validate or write again. If found with a different hash, return 409 `IDEMPOTENCY_KEY_REUSED`.
2. Otherwise do the business work and insert the key row as the last statement of the same transaction. A 204 stores `response_body = NULL` and replays 204 with no body; every other stored response is a JSON object of at most 16 KB (including the error body for stored 4xx business failures).
3. If the insert conflicts, the business transaction rolls back; read the winner and replay or return 409 as above.
4. If the transaction fails for any other reason, look the key up once more before returning the error: a concurrent duplicate may have committed the winner. Only 2xx/4xx business outcomes are stored; a transaction that rolls back leaves no row.

Keys last 7 days and are purged by `lifecycle_worker`. The same key string may be used in another scope. Sign-up, password, recovery, device and credential endpoints take no key, so secrets are never stored in a replayable response.

**Pagination.** Lists of transactions and drafts use cursor pagination: `limit` is an integer 1–100 (default 50), `cursor` is an opaque base64url string, and `nextCursor` is `null` at the end. Transactions sort by `(effective_date DESC, posted_at DESC, id DESC)`; drafts sort by `(updated_at DESC, id DESC)`. Expired drafts are excluded. Invalid cursors return 400 `INVALID_CURSOR`; invalid limits return 422 `VALIDATION_FAILED`. Other lists are returned whole.

## 6. Rate limits

Limits are per production client IP after trusted-proxy normalization; only trusted proxy hops are accepted. Keys are HMAC-SHA-256 values, never raw usernames or addresses. A blocked request does not increment its counter. `Retry-After` is the remaining wait in whole seconds. Blocked-window responses use 429 `RATE_LIMITED`.

| Scope | Limit | Window / block |
|---|---|---|
| Sign-up | 5 per address per hour; 20 per address per day | Hour/day; 1-hour block |
| Sign-in | Shared `(username, address)` progressive delay after 5 failures; 30 per address per minute and 300 per address per hour | 30-minute failure reset; 1-hour block for address limits |
| Sign-in hash work | 2 concurrent Argon2id hashes per instance; 100 ms permit wait | 429 with `Retry-After: 1`; per-instance under ADR-017 |
| Reauthentication / password change / recovery-code regeneration | 5 per session per 15 minutes; 20 per address per hour | 1-hour block |
| Recovery-code entry | 30 failures per address | Rolling 24 hours; 1-hour block; no per-username block |
| Device-reset request or completion | 5 per device and 20 per address | Rolling hour; 1-hour block on repeated failures |
| Data export | 3 per user; 10 per address | Hour |
| Deletion request or cancellation | 3 per user | Hour |
| Manual-rate writes | 60 per user | Hour |
| Privacy contact form | 5 per address | Hour |
| Authenticated reads / writes | 300 reads and 60 financial writes per user per minute; burst allowance 10 | Minute; 429 with `Retry-After` |

Counters live in `auth_rate_limits(scope, key_hash, window_start, count, blocked_until)`, reached only through `app_auth`. Sign-in attempt state lives in `sign_in_attempt_buckets`; recovery-code failures are recorded in `recovery_code_attempts` with keyed username and address hashes for detection, and only the per-address counter blocks recovery, never the username (D2). Signup enumeration remains the accepted exception. Every other auth response, timing path and 429 is shared by known and unknown usernames.

## 7. Endpoints

`*` = `Idempotency-Key` required (28 endpoints). All paths are under `/api/v1`. Unless stated, success responses are JSON. Errors follow section 4; every operation can also return 500/503. Every unsafe method requires `Origin`; every Session unsafe method also requires `X-CSRF-Token`.

### System

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `GET /health` | Liveness check | Public | none | 200 `Health` |
| `GET /meta/legal` | Current terms and privacy notice versions | Public | none | 200 `LegalVersions` |
| `GET /meta/currencies` | Supported currencies | Public | none | 200 `CurrencyList` |
| `POST /privacy-requests` | Privacy contact form | Public | `PrivacyRequest` | 202 `PrivacyRequestAccepted` |

### Authentication

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `POST /auth/signup` | Create a user, seed built-ins and sign in | Public | `SignupRequest` | 201 `SignupResult` |
| `POST /auth/signin` | Sign in; cancels pending deletion or device reset | Public | `SigninRequest` | 200 `SigninResult` |
| `POST /auth/recovery` | Reset password with a recovery code | Public | `RecoveryRequest` | 200 `RecoveryCodes` |
| `POST /auth/device-reset` | Request a reset from a trusted device | Device | none | 202 `DeviceReset` |
| `GET /auth/device-reset` | Latest request for this device's user (404 if none) | Device | none | 200 `DeviceReset` |
| `POST /auth/device-reset/complete` | Set a new password after 48 hours | Device (requesting device only) | `DeviceResetComplete` | 200 `RecoveryCodes` |

### Session and security

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `GET /session` | Current user, derived CSRF token, reset banner | Session | none | 200 `SessionView` |
| `DELETE /session` | Sign out; clears session cookie | Session | none | 204 |
| `POST /session/reauth` | Re-enter password; rotates session token in place | Session | `PasswordConfirm` | 200 `Reauth` |
| `GET /sessions` | List active sessions | Session | none | 200 `SessionList` |
| `DELETE /sessions/{id}` | Revoke a session (clears cookie if current) | Session | none | 204 |
| `GET /trusted-devices` | List active trusted devices | Session | none | 200 `DeviceList` |
| `POST /trusted-devices` | Remember this device (within 15 min of password entry) | Session + reauth | `DeviceCreate` | 201 `Device` |
| `DELETE /trusted-devices/{id}` | Revoke a device (clears cookie if current) | Session | none | 204 |
| `DELETE /device-reset` | Cancel a pending reset from an older reauthenticated session | Session + reauth | none | 204 |
| `POST /security/password` | Change password; revokes other sessions/devices; rotates session | Session | `PasswordChange` | 200 `Rotated` |
| `POST /security/recovery-codes` | Regenerate recovery codes | Session | `PasswordConfirm` | 200 `RecoveryCodes` |

### Profile

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `GET /settings` | Read settings | Session | none | 200 `User` |
| `PATCH /settings` | Update settings | Session | `SettingsUpdate` | 200 `User` |
| `POST /profile/export` | Download own data (JSON file or ZIP of CSVs) | Session | `ExportRequest` | 200 `file` |
| `POST /profile/deletion` | Schedule deletion in 30 days; revokes credentials | Session + reauth | `DeletionRequest` | 202 `Deletion` |

### Accounts

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `GET /accounts` | List accounts | Session | query | 200 `AccountList` |
| `POST /accounts` \* | Create account and optional opening balance | Session | `AccountCreate` | 201 `Account` |
| `GET /accounts/{id}` | Get account | Session | none | 200 `Account` |
| `PATCH /accounts/{id}` \* | Edit account (type and currency fixed) | Session | `AccountUpdate` | 200 `Account` |
| `DELETE /accounts/{id}` \* | Delete a never-posted account | Session | none | 204 |
| `POST /accounts/{id}/archive` \* | Archive at zero balance | Session | none | 200 `Account` |
| `POST /accounts/{id}/unarchive` \* | Unarchive | Session | none | 200 `Account` |
| `PUT /accounts/{id}/opening-balance` \* | Set, correct or remove the opening balance | Session | `OpeningBalanceUpdate` | 200 `Account` |

### Categories and tags

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `GET /categories` | List categories (including built-ins) | Session | query | 200 `CategoryList` |
| `POST /categories` \* | Create custom category | Session | `CategoryCreate` | 201 `Category` |
| `PATCH /categories/{id}` \* | Edit custom category | Session | `CategoryUpdate` | 200 `Category` |
| `DELETE /categories/{id}` \* | Delete an unused custom category | Session | none | 204 |
| `POST /categories/{id}/archive` \* | Archive custom category (children first) | Session | none | 200 `Category` |
| `POST /categories/{id}/unarchive` \* | Unarchive custom category | Session | none | 200 `Category` |
| `GET /tags` | List tags | Session | query | 200 `TagList` |
| `POST /tags` \* | Create tag | Session | `TagWrite` | 201 `Tag` |
| `PATCH /tags/{id}` \* | Rename an unused tag | Session | `TagWrite` | 200 `Tag` |
| `DELETE /tags/{id}` \* | Delete an unused tag | Session | none | 204 |
| `POST /tags/{id}/archive` \* | Archive tag | Session | none | 200 `Tag` |
| `POST /tags/{id}/unarchive` \* | Unarchive tag | Session | none | 200 `Tag` |

### Drafts

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `GET /transaction-drafts` | List unexpired drafts | Session | query | 200 `DraftList` |
| `POST /transaction-drafts` \* | Save a draft | Session | `DraftInput` | 201 `Draft` |
| `GET /transaction-drafts/{id}` | Get draft (404 if expired) | Session | none | 200 `Draft` |
| `PUT /transaction-drafts/{id}` \* | Replace draft payload | Session | `DraftInput` | 200 `Draft` |
| `DELETE /transaction-drafts/{id}` \* | Discard draft | Session | none | 204 |
| `POST /transaction-drafts/{id}/post` \* | Post a draft atomically | Session | none | 201 `Transaction` |

### Transactions

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `GET /transactions` | Search posted history | Session | query | 200 `TransactionList` |
| `POST /transactions` \* | Post income, expense, transfer or refund | Session | `EntryInput` | 201 `Transaction` |
| `GET /transactions/{id}` | Get posted transaction | Session | none | 200 `Transaction` |
| `POST /transactions/{id}/reverse` \* | Reverse a posted non-opening transaction | Session | none | 201 `Transaction` |
| `POST /transactions/{id}/correct` \* | Reverse and replace atomically | Session | `CorrectionRequest` | 201 `CorrectionResult` |

### Budgets and rates

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `GET /budgets` | Budgets with progress for a month (default current) | Session | query | 200 `BudgetList` |
| `POST /budgets` \* | Create budget | Session | `BudgetCreate` | 201 `Budget` |
| `PATCH /budgets/{id}` \* | Change limit or currency | Session | `BudgetUpdate` | 200 `Budget` |
| `DELETE /budgets/{id}` \* | Delete budget | Session | none | 204 |
| `GET /rates` | Rate that applies on a date (404 `RATE_NOT_FOUND` if none) | Session | query | 200 `Rate` |
| `GET /rates/manual` | List own manual rates | Session | none | 200 `RateList` |
| `POST /rates/manual` \* | Add manual rate | Session | `RateCreate` | 201 `Rate` |
| `DELETE /rates/manual/{id}` \* | Delete manual rate | Session | none | 204 |

### Reports

| Method and path | Purpose | Auth | Request | Success |
|---|---|---|---|---|
| `GET /dashboard` | Dashboard for one month (default current) | Session | query | 200 `Dashboard` |
| `GET /reports/income-expense` | Income against expense | Session | query | 200 `IncomeExpenseReport` |
| `GET /reports/categories` | Category breakdown | Session | query | 200 `CategoryReport` |
| `GET /reports/balance-history` | Net worth and exchange difference | Session | query | 200 `BalanceReport` |

### Rules the types do not express

**Entry fields by type (`EntryInput`).** `type` is `INCOME`, `EXPENSE`, `TRANSFER` or `REFUND`; `OPENING_BALANCE` and `REVERSAL` are rejected with 422 `VALIDATION_FAILED`. Fields not listed for a type are rejected with 422. `payee` (≤120 chars), `notes` (≤1000 chars) and `tagIds` (unique owned, unarchived UUIDs) are optional on every type. `date` is required and within `2000-01-01`..local today.

| Type | Required | Optional |
|---|---|---|
| `INCOME`, `EXPENSE` | `date`, `accountId`, `amount`, `categories` | `payee`, `notes`, `tagIds` |
| `TRANSFER`, same currency | `date`, `sourceAccountId`, `destinationAccountId`, `amount` | `fee` |
| `TRANSFER`, cross-currency | `date`, both account IDs, `amountSent`, `amountReceived` | `fee` |
| `REFUND` | `date`, `accountId`, `amount`, `categories` | `originalTransactionId`, `payee`, `notes`, `tagIds` |

- `amount`, `amountSent`, `amountReceived` and `fee` are positive/non-negative money strings; amounts are positive and `fee` is `≥ 0`. `categories` has at least one line, unique `categoryId`s and positive amounts that sum exactly to `amount`.
- Same-currency transfer: source and destination are two distinct active owned accounts with the same currency; the source loses `amount + fee`. `fee` defaults to `"0"`, except a bank-to-cash transfer with omitted `fee` uses the source bank account's `withdrawalFee`; sending `"0"` explicitly waives it. The fee posts to the built-in `expense_bank_charges` category ("Bank charges").
- Cross-currency transfer: source and destination accounts have different currencies; both IDs are distinct; `amountSent` includes the fee; `fee` defaults to `"0"` and must be less than `amountSent`; the stored rate is `amountReceived / (amountSent - fee)` rounded half-up to at most 10 decimal places, with `rateDate = date` and `source = "MANUAL"`. Entered amounts are authoritative.
- Income uses active owned `INCOME` categories; expense uses active owned `EXPENSE` categories. Archived accounts/categories/tags return 409 `ACCOUNT_ARCHIVED`/`CATEGORY_ARCHIVED`/`TAG_ARCHIVED`.
- Linked refund: `originalTransactionId` must be an owned posted `EXPENSE` (missing/foreign → 404; wrong type/status → 422 `REFUND_ORIGINAL_INVALID`), not reversed (409 `PURCHASE_REVERSED`), same currency (422 `CURRENCY_MISMATCH`), dated on or after the purchase (422 `REFUND_BEFORE_PURCHASE`), using only categories from the purchase, with each category's unreversed linked-refund total not exceeding the purchase's category amount (422 `REFUND_EXCEEDS_REMAINING`). A linked refund may use an archived category from the original purchase. Unlinked refunds require an active `EXPENSE` category in the account currency.
- A transaction can be reversed once. `POST /transactions/{id}/reverse` accepts only a posted non-reversal, non-opening transaction (`OPENING_BALANCE` and `REVERSAL` → 422 `REVERSAL_ORIGINAL_INVALID`); an already-reversed transaction → 409 `ALREADY_REVERSED`; a purchase with unreversed linked refunds → 409 `LINKED_REFUNDS_EXIST`. A reversal copies the original effective date and FX details and mirrors postings exactly.
- `POST /transactions/{id}/correct` accepts a posted non-reversal, non-opening transaction; `replacement.type` must equal the original's (422 `CORRECTION_TYPE_MISMATCH`); an original that is an opening balance or a reversal → 422 `CORRECTION_ORIGINAL_INVALID`; correction uses the same entry-field rules for the replacement and applies the same reversal conflicts. The response contains the correction ID, reversal and replacement; the original cannot be reversed again. Correcting an opening balance uses `PUT /accounts/{id}/opening-balance`.

**Accounts and opening balances.** `GET /accounts` supports an optional `status` (`ACTIVE` or `ARCHIVED`) filter and returns all accounts when omitted. `openingBalance.amountOwed` is for cards only (positive; stored as a negative ledger balance). Other types use signed `amount` (may be zero or negative; a zero opening balance creates no transaction). Sending both `amount` and `amountOwed`, the wrong field for the type, or `amountOwed <= 0` fails 422. On create, omission or zero creates no opening transaction. `PUT /accounts/{id}/opening-balance`: if there is no live opening balance, a non-zero `openingBalance` posts one; if one exists, a non-zero value replaces it through the correction flow; sending `openingBalance: null` or a zero `amount` reverses the current opening balance and leaves none. A card opening balance must remain negative (`amountOwed > 0`); a second live opening balance is 409 `OPENING_BALANCE_EXISTS`. Archived accounts return 409 `ACCOUNT_ARCHIVED`. `withdrawalFee` is bank-only, non-negative, defaults to `"0"`; `creditLimit` (positive) and `dueDay` (1–31) are card-only and optional; sending non-null card fields on a non-card or a fee on a non-bank returns 422. `PATCH` cannot change type or currency. Archive requires a zero posted balance (409 `ACCOUNT_NOT_EMPTY` otherwise); unarchive returns an archived account to active; repeating archive/unarchive in the already-reached state returns 200 unchanged. Delete requires no postings ever (409 `ACCOUNT_NOT_EMPTY` otherwise). Card `availableCredit` is `creditLimit - amountOwed` when a limit is set, otherwise `null`; `nextDueDate` clamps `dueDay` to the month's end when a due day is set, otherwise `null`.

**Categories and built-ins.** `GET /categories` supports `kind` (`INCOME`/`EXPENSE`) and `includeArchived` (default `false`), returning a flat list. Built-in categories have non-null `systemKey` and `builtIn: true`; custom categories have `systemKey: null` and `builtIn: false`. Requests cannot set `systemKey` or `builtIn` (unknown fields → 422). Built-ins cannot be renamed, archived, reparented, kind-changed or deleted: `PATCH`, archive, unarchive and delete return 409 `BUILT_IN_CATEGORY`. Custom category names are unique per `(parentId, kind)` (409 `NAME_TAKEN`); a parent must be owned, same-kind (422 `CATEGORY_KIND_MISMATCH`) and active when the child is active (409 `CATEGORY_PARENT_ARCHIVED`); self/ancestor parenting or cycles → 422 `CATEGORY_CYCLE`; archiving with active children → 409 `CATEGORY_HAS_ACTIVE_CHILDREN`; unarchiving under an archived parent → 409 `CATEGORY_PARENT_ARCHIVED`. Kind changes after any ledger, child or budget → 409 `CATEGORY_IN_USE`. Delete requires no ledger account, child or budget (409 `RESOURCE_IN_USE`). Repeating archive/unarchive in the same state returns 200 unchanged.

**Tags.** `GET /tags` supports `includeArchived` (default `false`). Names are trimmed NFC, 1–50 characters and unique per user (409 `NAME_TAKEN`). `used` is true once any transaction references the tag; a used tag cannot be renamed or deleted (409 `RESOURCE_IN_USE`) but can be archived. Archived tags cannot be newly attached (409 `TAG_ARCHIVED`). Archive/unarchive are allowed and repeat as 200; delete requires unused.

**Drafts.** `DraftInput` is an incomplete `EntryInput` with the same field constraints applied to present fields (unknown fields and invalid formats rejected immediately). A draft payload is at most 16 KB. Drafts have no ledger effect. `expiresAt = updatedAt + 90 days`; a draft past `expiresAt` is treated as absent on every read and write (404 `NOT_FOUND`), even before the purge runs, and is never listed. `PUT` replaces the payload and resets `updatedAt`/`expiresAt`, keeping `createdAt`. `POST /transaction-drafts/{id}/post` locks the draft row (`FOR UPDATE`), rechecks expiry, validates completeness and posts the transaction and postings atomically while removing the draft and writing audit. Two different posting requests race on the row lock: one succeeds, the other sees the draft gone and returns 404 `NOT_FOUND` (same-key retries replay). Posting validates ownership, archive state, dates, currency scale and refund rules, returning the same errors as `POST /transactions`.

**History search (`GET /transactions`).** All filters combine with AND. `from` and `to` are inclusive effective-date bounds (`from <= to`, `to` not in the future). `accountId`, `categoryId` (includes subcategories) and `tagId` must be owned; a foreign or missing ID returns 404. `currency` is required with `minAmount`/`maxAmount`; amounts are non-negative and compare absolute account-posting amounts in that currency; a transaction matches if any account posting matches; `minAmount <= maxAmount`. `q` is trimmed NFC, at most 120 characters, literal and case-insensitive with `%`, `_` and backslash escaped, matched against payee, notes, category names and tag names (OR across those four fields; no user wildcards or full-text syntax). Results contain only the user's posted transactions. `limit` 1–100 (default 50); `cursor` is opaque for `(effective_date DESC, posted_at DESC, id DESC)`. Invalid cursor → 400 `INVALID_CURSOR`; other invalid query values → 422 `VALIDATION_FAILED`/`DATE_OUT_OF_RANGE`.

**Budgets.** `month` is the first day of a calendar month; `GET /budgets?month=` and `GET /dashboard?month=` default to the current month in the user's time zone. `categoryId: null` is the overall budget; non-null must be an active owned `EXPENSE` category (404/422 `CATEGORY_KIND_MISMATCH`; archived → 409 `CATEGORY_ARCHIVED`). `limit` is positive and fits the currency's decimals; `currency` defaults to the reporting currency. One budget per `(user, month, category)`; duplicates → 409 `BUDGET_EXISTS`. `PATCH` changes only `limit` and `currency`; an archived-category budget is read-only (409 `CATEGORY_ARCHIVED`). Progress converts net expense (expenses minus refunds, excluding income and transfers) to the budget currency; missing rates leave `uncovered` amounts flagged and never invent a total. `limitConversion` converts `limit` to the reporting currency at the latest available rate with its date and source, and is `null` when the currencies match or no rate exists; `ratesUsed` lists the rate rows used converting that budget's spending. `state` is `OK` below 80%, `NEAR` at or above 80% and below 100%, and `OVER` at or above 100%; negative net spending shows 0%. `percentUsed` is a decimal string percentage rounded half-up to at most 2 decimal places.

**Rates.** `GET /rates?base&quote&date` requires distinct supported `base`/`quote` (base = quote → 422), and a date in the allowed rate range. It returns the most recent rate on or before `date`, with the user's manual rate winning a same-date tie; if no rate exists on or before the date it returns 404 `RATE_NOT_FOUND` and never invents a conversion. `POST /rates/manual` requires distinct supported currencies, positive `rate` with at most 10 decimals, and a date in range; duplicate own `(base, quote, date)` → 409 `RATE_EXISTS`. Manual rates are private to the owner; `GET /rates/manual` returns only them; deleting a missing/foreign ID returns 404.

**Reports.** `from` and `to` are inclusive dates within `2000-01-01`..local today with `from <= to`; invalid → 422 `DATE_OUT_OF_RANGE`/`VALIDATION_FAILED`. `interval` is `day`, `week` (ISO week starting Monday), `month` or `year`; default `month`. Periods are chronological, clipped to the requested range. Reports use the effective-date and valuation policy in PRD section 10; a `Total` with missing rates lists them in `uncovered` and has `amount: null` when nothing can be converted; `ratesUsed` lists the rate rows actually used. `Dashboard.ratesUsed` lists the rate rows used for its aggregate Totals, and each `Budget.ratesUsed` lists the rate rows used for its `spent`. Income is the negated sum of income-category postings, expenses are expense-category postings net of refunds, net cash flow is income minus expenses, and exchange difference is the reporting value of FX clearing accounts.

**Settings, export and deletion.** `PATCH /settings` accepts at least one of `reportingCurrency` (one of the 10 supported codes), `timeZone` (valid IANA identifier, at most 64 characters) or `preferences`; unknown fields → 422. `preferences` merges by field: `dateFormat` is `YYYY-MM-DD`, `DD/MM/YYYY` or `MM/DD/YYYY`; `numberFormat` is `1,234.56`, `1.234,56` or `1 234,56`; `theme` is `system`, `light` or `dark`; `defaultAccountId` is an owned account UUID or `null`. `POST /profile/export` requires `format` `json` or `csv`. `json` returns one UTF-8 JSON document of the user's owned data, including rate rows used; `csv` returns a ZIP attachment of CSV files with formula injection neutralised. Both set `Content-Disposition: attachment` and `Cache-Control: no-store` and write `privacy.export`; exports contain no password/session/token hashes. `POST /profile/deletion` requires `password` (current password, else 401 `INVALID_CREDENTIALS`), recent reauthentication within 15 minutes (else 403 `REAUTH_REQUIRED`) and `confirm` exactly `DELETE MY ACCOUNT` (else 422 `VALIDATION_FAILED`); success returns 202 `Deletion` and clears the cookies.

**Privacy contact form.** `POST /privacy-requests` takes `contact` (1–200 characters) and `message` (1–4000 characters), requires same-origin `Origin`, and is rate-limited to 5 per address per hour. It stores one immutable row in `privacy_requests` for 12 months (through `app_auth`), writes `privacy.request.submit` with a null actor, and returns 202 `PrivacyRequestAccepted` without creating, requiring or revealing a user account. There is no endpoint to read, edit or delete privacy requests; `lifecycle_worker` purges rows after expiry.

**Password setting (D1).** Whenever a password is set — `POST /auth/signup`, `POST /auth/recovery`, `POST /auth/device-reset/complete` and `POST /security/password` — the NFC-normalized value must be 15–64 Unicode code points, must not contain the username case-insensitively, and must not equal (case-insensitively) an entry in a small built-in list of obvious common passwords maintained in the API code. This is a limited built-in check, not a downloaded or large blocklist. A violation returns 422 `VALIDATION_FAILED` with the error field `password` (sign-up) or `newPassword` (the other routes) and a generic message; the value is never echoed or logged. Sign-in does not apply this new-password check to the candidate.

**Signup, sign-in and recovery.** `POST /auth/signup` requires `adultConfirmed: true`, current `termsVersion` and `privacyNoticeVersion` from `GET /meta/legal`, a valid username and a 15–64 Unicode-code-point password after NFC that passes the password-setting rule; `reportingCurrency` defaults to `LKR` and `timeZone` to `UTC`. Success returns 201 and sets the session cookie; duplicate username → 409 `USERNAME_TAKEN` (signup is the accepted enumeration point). `POST /auth/signin` accepts a username and candidate password (length/composition checked against the stored credential policy; wrong credentials → 401 `INVALID_CREDENTIALS`); success returns 200 and sets a new session cookie, cancels any pending device reset and, during a deletion grace period, cancels deletion and returns fresh recovery codes. After the grace period it returns 423 `PROFILE_SUSPENDED`, not cancellation. `POST /auth/recovery` requires a 26-character case-insensitive Base32 recovery code; success consumes it, rotates the full code set, revokes all sessions and trusted devices, cancels any pending device reset, returns 200 `RecoveryCodes` and sets no session.

**Sessions and security.** `GET /session` returns the user, derived CSRF token, `reauthenticatedUntil` (null or timestamp), session `expiresAt`, and a pending device reset if one exists. `DELETE /session` revokes the current session and clears its cookie. `POST /session/reauth` verifies the current password, sets `reauthenticated_at`, rotates the session token and CSRF hashes in place (same session row, same `created_at`), returns 200 `Reauth` and sets a fresh session cookie. `POST /security/password` verifies `currentPassword`, updates the password, revokes all other sessions and every trusted device, rotates the current session in place, revokes and reissues all recovery codes, returns 200 `Rotated` and sets a fresh session cookie. `POST /security/recovery-codes` verifies the password (also refreshing the 15-minute password window), revokes and reissues all codes, and returns 200 `RecoveryCodes`. `POST /trusted-devices` requires recent password entry, creates a device token stored only as a hash, sets `__Host-seer_device` for 90 days and returns 201 `Device`. `DELETE /trusted-devices/{id}` revokes an owned device and clears its cookie if it is the current device. `GET /sessions` and `GET /trusted-devices` return non-revoked, non-expired rows with `current` marking the caller's session/device.

## 8. DTOs

`?` marks an optional field. Enum values and formats are exact; `Currency` is one of the ten supported codes. Request objects reject unknown fields.

```typescript
type Uuid = string; // UUID
type Date = string; // YYYY-MM-DD
type Timestamp = string; // UTC ISO 8601
type Money = string; // signed decimal, currency scale, |amount| < 1e15
type PositiveMoney = string; // positive decimal string
type NonNegativeMoney = string; // zero or positive decimal string
type RateValue = string; // positive decimal, at most 10 fractional digits
type Currency = "LKR" | "USD" | "EUR" | "GBP" | "INR" | "AUD" | "JPY" | "SGD" | "AED" | "CAD";
type Username = string; // ^[A-Za-z][A-Za-z0-9_-]{2,31}$, not reserved
type Password = string; // 15-64 Unicode code points after NFC; never trimmed; no username substring (case-insensitive) and not in the small built-in obvious-password list
type RecoveryCode = string; // ^[A-Za-z2-7]{26}$, case-insensitive Base32
type AccountType = "CASH" | "BANK" | "EWALLET" | "CARD";
type AccountStatus = "ACTIVE" | "ARCHIVED";
type CategoryKind = "INCOME" | "EXPENSE";
type EntryType = "INCOME" | "EXPENSE" | "TRANSFER" | "REFUND";
type TxnType = "OPENING_BALANCE" | EntryType | "REVERSAL";
type BudgetState = "OK" | "NEAR" | "OVER";
type DeviceResetStatus = "PENDING" | "COMPLETED" | "CANCELLED" | "EXPIRED";
type CorrectionRole = "REVERSAL" | "REPLACEMENT";
type ExportFormat = "json" | "csv";
type WarningCode = "NEGATIVE_BALANCE" | "CARD_OVERPAID" | "OVER_CREDIT_LIMIT";
type ErrorCode =
  | "MALFORMED_REQUEST" | "INVALID_CURSOR" | "IDEMPOTENCY_KEY_REQUIRED" | "INVALID_IDEMPOTENCY_KEY"
  | "UNAUTHENTICATED" | "INVALID_CREDENTIALS"
  | "ORIGIN_REJECTED" | "CSRF_INVALID" | "REAUTH_REQUIRED" | "RESET_CANCEL_DENIED" | "DEVICE_MISMATCH"
  | "NOT_FOUND" | "RATE_NOT_FOUND"
  | "IDEMPOTENCY_KEY_REUSED" | "USERNAME_TAKEN" | "NAME_TAKEN" | "ALREADY_REVERSED"
  | "LINKED_REFUNDS_EXIST" | "BUDGET_EXISTS" | "OPENING_BALANCE_EXISTS" | "ACCOUNT_NOT_EMPTY"
  | "ACCOUNT_ARCHIVED" | "CATEGORY_ARCHIVED" | "TAG_ARCHIVED" | "RESOURCE_IN_USE"
  | "RESET_NOT_READY" | "RESET_EXPIRED" | "RESET_NOT_PENDING" | "RESET_ALREADY_PENDING"
  | "BUILT_IN_CATEGORY" | "CATEGORY_IN_USE" | "CATEGORY_HAS_ACTIVE_CHILDREN"
  | "CATEGORY_PARENT_ARCHIVED" | "DELETION_GRACE_ENDED" | "DELETION_STATE_CONFLICT"
  | "PURCHASE_REVERSED" | "INVALID_STATE_TRANSITION" | "IMMUTABLE_RECORD" | "RATE_EXISTS"
  | "PAYLOAD_TOO_LARGE" | "UNSUPPORTED_MEDIA_TYPE"
  | "VALIDATION_FAILED" | "DATE_OUT_OF_RANGE" | "REFUND_EXCEEDS_REMAINING"
  | "REFUND_BEFORE_PURCHASE" | "CURRENCY_MISMATCH" | "CATEGORY_KIND_MISMATCH"
  | "CATEGORY_CYCLE" | "REFUND_ORIGINAL_INVALID" | "REVERSAL_ORIGINAL_INVALID"
  | "CORRECTION_ORIGINAL_INVALID" | "CORRECTION_TYPE_MISMATCH"
  | "PROFILE_SUSPENDED" | "RATE_LIMITED" | "INTERNAL_ERROR" | "SERVICE_UNAVAILABLE";

interface Error {
  error: ErrorBody;
}

interface ErrorBody {
  code: ErrorCode;
  message: string;
  requestId: Uuid;
  fields?: FieldError[];
}

interface FieldError {
  path: string;
  code: string;
  message: string;
}

interface SignupRequest {
  username: Username;
  password: Password;
  adultConfirmed: true;
  termsVersion: string; // current version, 1-32 chars
  privacyNoticeVersion: string; // current version, 1-32 chars
  reportingCurrency?: Currency; // default LKR
  timeZone?: string; // IANA, <=64 chars, default UTC
}

interface SigninRequest {
  username: Username;
  password: string; // candidate, 1-256 chars
}

interface RecoveryRequest {
  username: Username;
  recoveryCode: RecoveryCode;
  newPassword: Password;
}

interface DeviceResetComplete {
  newPassword: Password;
}

interface DeviceReset {
  status: DeviceResetStatus;
  requestedAt: Timestamp;
  effectiveAt: Timestamp;
  expiresAt: Timestamp;
}

interface PasswordConfirm {
  password: string; // current password, 1-256 chars
}

interface PasswordChange {
  currentPassword: string;
  newPassword: Password;
}

interface User {
  id: Uuid;
  username: Username;
  reportingCurrency: Currency;
  timeZone: string;
  preferences: Preferences;
  createdAt: Timestamp;
}

interface Preferences {
  dateFormat?: "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY";
  numberFormat?: "1,234.56" | "1.234,56" | "1 234,56";
  theme?: "system" | "light" | "dark";
  defaultAccountId?: Uuid | null;
}

interface SessionView {
  user: User;
  csrfToken: string; // HMAC-SHA-256(serverKey, sessionToken), base64url
  reauthenticatedUntil: Timestamp | null;
  expiresAt: Timestamp;
  pendingDeviceReset: DeviceReset | null;
}

interface SignupResult {
  user: User;
  csrfToken: string;
  recoveryCodes: RecoveryCode[]; // exactly 10, shown once
}

interface SigninResult {
  user: User;
  csrfToken: string;
  deletionCancelled: boolean;
  recoveryCodes: RecoveryCode[] | null; // fresh set only when deletionCancelled is true
}

interface RecoveryCodes {
  recoveryCodes: RecoveryCode[]; // exactly 10, shown once
}

interface Rotated {
  csrfToken: string;
  recoveryCodes: RecoveryCode[]; // exactly 10, shown once
}

interface Reauth {
  csrfToken: string;
  reauthenticatedUntil: Timestamp;
}

interface SettingsUpdate {
  reportingCurrency?: Currency;
  timeZone?: string;
  preferences?: Preferences;
}

interface SessionItem {
  id: Uuid;
  current: boolean;
  createdAt: Timestamp;
  lastSeenAt: Timestamp;
  deviceName: string | null;
}

interface SessionList {
  items: SessionItem[];
}

interface DeviceCreate {
  name: string; // 1-64 chars
  platform: string; // 1-100 chars
}

interface Device {
  id: Uuid;
  name: string;
  platform: string;
  current: boolean;
  lastUsedAt: Timestamp;
  expiresAt: Timestamp;
}

interface DeviceList {
  items: Device[];
}

interface DeletionRequest {
  password: string; // current password
  confirm: "DELETE MY ACCOUNT";
}

interface Deletion {
  requestedAt: Timestamp;
  effectiveAt: Timestamp;
}

interface ExportRequest {
  format: ExportFormat;
}

interface LegalVersions {
  termsVersion: string;
  privacyNoticeVersion: string;
}

interface CurrencyItem {
  code: Currency;
  decimalPlaces: number; // 0-4
}

interface CurrencyList {
  items: CurrencyItem[]; // exactly the 10 supported currencies
}

interface PrivacyRequest {
  contact: string; // 1-200 chars
  message: string; // 1-4000 chars
}

interface PrivacyRequestAccepted {
  accepted: true;
}

interface Health {
  status: "ok";
}

interface OpeningBalance {
  date: Date;
  amount?: Money; // non-card only; signed; zero creates no transaction
  amountOwed?: PositiveMoney; // card only; stored as negative balance
}

interface OpeningBalanceUpdate {
  openingBalance: OpeningBalance | null; // null removes/reverses the current one
}

interface AccountCreate {
  name: string; // 1-100 chars
  type: AccountType;
  currency: Currency;
  description?: string; // <=500 chars
  openingBalance?: OpeningBalance;
  withdrawalFee?: NonNegativeMoney; // BANK only; default "0"
  creditLimit?: PositiveMoney | null; // CARD only; optional
  dueDay?: number | null; // CARD only; integer 1-31; optional
}

interface AccountUpdate {
  name?: string; // 1-100 chars
  description?: string | null; // <=500 chars
  withdrawalFee?: NonNegativeMoney; // BANK only
  creditLimit?: PositiveMoney | null; // CARD only; null clears
  dueDay?: number | null; // CARD only; null clears
}

interface Account {
  id: Uuid;
  name: string;
  type: AccountType;
  currency: Currency;
  status: AccountStatus;
  description: string | null;
  balance: Money; // signed ledger balance
  reportingValue: Valuation | null;
  withdrawalFee: NonNegativeMoney | null; // banks only
  card: CardInfo | null; // cards only
  warnings: WarningCode[];
}

interface CardInfo {
  amountOwed: Money; // negative of ledger balance
  creditLimit: PositiveMoney | null;
  availableCredit: Money | null; // limit - amountOwed, only when limit set
  dueDay: number | null; // 1-31
  nextDueDate: Date | null; // clamped to month end; null when no dueDay
}

interface Valuation {
  amount: Money;
  currency: Currency;
  rate: RateValue;
  rateDate: Date;
  source: string;
}

interface AccountList {
  items: Account[];
}

interface CategoryCreate {
  name: string; // 1-100 chars
  kind: CategoryKind;
  parentId?: Uuid | null;
}

interface CategoryUpdate {
  name?: string; // 1-100 chars
  parentId?: Uuid | null;
  kind?: CategoryKind;
}

interface Category {
  id: Uuid;
  name: string;
  kind: CategoryKind;
  parentId: Uuid | null;
  archivedAt: Timestamp | null;
  systemKey: string | null; // stable key for built-ins, null for custom
  builtIn: boolean; // true iff systemKey is non-null; immutable
}

interface CategoryList {
  items: Category[];
}

interface TagWrite {
  name: string; // trimmed NFC, 1-50 chars
}

interface Tag {
  id: Uuid;
  name: string;
  archivedAt: Timestamp | null;
  used: boolean;
}

interface TagList {
  items: Tag[];
}

interface CategoryLine {
  categoryId: Uuid;
  amount: PositiveMoney;
}

interface EntryInput {
  type: EntryType; // OPENING_BALANCE and REVERSAL rejected
  date: Date;
  accountId?: Uuid;
  amount?: PositiveMoney;
  categories?: CategoryLine[]; // min 1; unique categoryId; sums to amount
  sourceAccountId?: Uuid;
  destinationAccountId?: Uuid;
  amountSent?: PositiveMoney;
  amountReceived?: PositiveMoney;
  fee?: NonNegativeMoney;
  originalTransactionId?: Uuid; // REFUND only
  payee?: string; // <=120 chars
  notes?: string; // <=1000 chars
  tagIds?: Uuid[]; // unique
}

interface DraftInput {
  type?: EntryType;
  date?: Date;
  accountId?: Uuid;
  amount?: PositiveMoney;
  categories?: CategoryLine[];
  sourceAccountId?: Uuid;
  destinationAccountId?: Uuid;
  amountSent?: PositiveMoney;
  amountReceived?: PositiveMoney;
  fee?: NonNegativeMoney;
  originalTransactionId?: Uuid;
  payee?: string; // <=120 chars
  notes?: string; // <=1000 chars
  tagIds?: Uuid[];
}

interface Draft {
  id: Uuid;
  data: DraftInput; // <=16 KB canonical payload
  createdAt: Timestamp;
  updatedAt: Timestamp;
  expiresAt: Timestamp; // updatedAt + 90 days
}

interface DraftList {
  items: Draft[];
  nextCursor: string | null;
}

interface Posting {
  amount: Money;
  currency: Currency;
  accountId?: Uuid;
  categoryId?: Uuid;
  system?: "OPENING_EQUITY" | "FX_CLEARING";
}

interface Fx {
  rate: RateValue;
  rateDate: Date;
  source: string;
}

interface CorrectionRef {
  id: Uuid;
  role: CorrectionRole;
}

interface Transaction {
  id: Uuid;
  type: TxnType;
  date: Date;
  postedAt: Timestamp;
  postings: Posting[];
  payee: string | null;
  notes: string | null;
  tagIds: Uuid[];
  fx: Fx | null;
  originalTransactionId: Uuid | null;
  reversedById: Uuid | null;
  correction: CorrectionRef | null;
  warnings: WarningCode[];
}

interface TransactionList {
  items: Transaction[];
  nextCursor: string | null;
}

interface CorrectionRequest {
  replacement: EntryInput;
}

interface CorrectionResult {
  correctionId: Uuid;
  reversal: Transaction;
  replacement: Transaction;
}

interface BudgetCreate {
  month: Date; // first day of month
  categoryId: Uuid | null; // null = overall; else active EXPENSE category
  limit: PositiveMoney;
  currency?: Currency; // default reportingCurrency
}

interface BudgetUpdate {
  limit?: PositiveMoney;
  currency?: Currency;
}

interface Budget {
  id: Uuid;
  month: Date;
  categoryId: Uuid | null;
  limit: PositiveMoney;
  currency: Currency;
  limitConversion: Valuation | null;
  spent: Money;
  percentUsed: string; // decimal percentage, at most 2 decimals, e.g. "83.33"
  state: BudgetState;
  uncovered: UncoveredAmount[];
  ratesUsed: Rate[];
}

interface BudgetList {
  items: Budget[];
}

interface UncoveredAmount {
  currency: Currency;
  amount: Money;
}

interface RateCreate {
  base: Currency;
  quote: Currency; // base <> quote
  date: Date;
  rate: RateValue;
}

interface Rate {
  id: string; // positive integer string
  base: Currency;
  quote: Currency;
  date: Date;
  rate: RateValue;
  source: string; // "MANUAL" or provider source
}

interface RateList {
  items: Rate[];
}

interface Total {
  amount: Money | null;
  currency: Currency;
  uncovered: UncoveredAmount[];
}

interface Dashboard {
  accounts: Account[];
  netWorth: Total;
  exchangeDifference: Total;
  income: Total;
  expenses: Total;
  netCashFlow: Total;
  spendingByCategory: CategoryTotal[];
  recent: Transaction[];
  budgets: Budget[];
  ratesUsed: Rate[];
}

interface CategoryTotal {
  categoryId: Uuid;
  total: Total;
}

interface Period {
  from: Date;
  to: Date;
  income: Total;
  expenses: Total;
  netCashFlow: Total;
}

interface IncomeExpenseReport {
  periods: Period[];
  ratesUsed: Rate[];
}

interface CategoryReport {
  items: CategoryTotal[];
  ratesUsed: Rate[];
}

interface BalancePoint {
  date: Date;
  netWorth: Total;
  exchangeDifference: Total;
}

interface BalanceReport {
  points: BalancePoint[];
  ratesUsed: Rate[];
}
```

## 9. Free-tier behaviour

Sleeping free-tier hosting and infrequent scheduled jobs are accepted under **ADR-017** (which supersedes the always-on/no-sleep requirement in ADR-015 and PRD section 14). This contract tolerates those limits:

- **Cold starts.** Clients use a generous timeout and retry safe reads and writes with the **same** idempotency key. Duplicate keyed writes replay the stored response; reads are safe.
- **Infrequent jobs.** Expiry is checked when reading and writing sessions, devices, reset requests, drafts and idempotency keys. Correctness never depends on a purge having run, and expired rows are never acted on.
- **Erasure.** With daily scheduling one worker run may perform journal write, database erase and acknowledgement in order, idempotently. No public endpoint triggers a worker job.
- **Argon2.** The per-instance limit of two concurrent hashes is not a global limit on serverless hosting; 429 responses still include `Retry-After`.
- **Applied controls.** PRD section 14, Architecture sections 3, 9.5/9.6, ADR-015 (amended) and ADR-017 now record the accepted limits. Region, commercial-use terms, backup/PITR and Object Lock retention remain mandatory; accepting a limit does not change a provider's terms of use.

## 10. Accepted V0.2 changes

These changes were accepted with this contract and have been applied to the V0.2 documents and schema.

| Change | Status and affected documents/schema |
|---|---|
| Base path `/api/v1` | Applied — Architecture section 6.3, all documents and this contract |
| Required check-first idempotency on the 28 starred operations; profile deletion and credential/security routes unkeyed; 204 null body replay; expired key deleted before reuse | Applied — PRD TXN-8, Architecture section 6.3, ADR-016, database `idempotency_keys` |
| Rotate session token and CSRF hashes in place on reauth and password change, preserving `created_at` so reset cancellation works | Applied — Architecture section 7.1, ADR-006, Database Design |
| Derive CSRF token as `HMAC-SHA-256(serverKey, sessionToken)` and store its SHA-256 hash | Applied — Architecture section 7.1, ADR-006, Database Design |
| Define role boundaries: `app_auth` resolves sessions, writes credentials, rate limits, privacy submissions and seeding; `app_user` handles financial/settings/export work | Applied — Architecture section 4, ADR-010, Database Design roles/grants |
| Make card credit limit and due day nullable | Applied — Database `accounts_card_fields`, PRD CC-3, Architecture/contracts |
| Seed 10 supported currencies once in the reference table and copy 15 built-in categories per user at signup through a narrow idempotent function; stable `system_key`, built-ins immutable except erasure | Applied — schema `currencies`, `categories.system_key`, `seed_builtin_categories`, PRD CAT-1, Database Design |
| Lock referenced accounts, categories and tags when posting; archives wait | Applied — schema `guard_transaction`, `guard_account`; concurrency tests |
| Reject linked refunds dated before the purchase | Applied — PRD REF-1, schema SQLSTATE `SE077`, tests |
| Store public privacy requests in `privacy_requests` with forced RLS, 12-month retention, rate limit and audit event | Applied — schema `privacy_requests`, `privacy.request.submit`, PRD section 13/data inventory, Architecture |
| Unique stable SQLSTATE `SE001`–`SE136` for every trigger exception and deterministic API mapping | Applied — schema, this contract section 4 |
| Accept sleeping free-tier hosting, cold starts and infrequent jobs | Applied — PRD section 14, Architecture sections 3/9.6, ADR-015 amended, new ADR-017 |

## 11. OpenAPI specification

With NestJS, generate a spec from your controllers using `@nestjs/swagger` and compare it with this one in CI. Do not serve Swagger UI in production; it conflicts with the strict CSP. The per-type field rules in section 7 are enforced by the server and are not encoded in the schema. Operation extensions `x-db-role` and `x-requires-reauth` record the role boundary (see section 3) and the Session + reauth requirement; every unsafe operation declares `Origin`, and every authenticated unsafe operation declares `X-CSRF-Token`.

Save the block below as `openapi.yaml`.

```yaml
openapi: 3.1.0
info:
  title: Seer API
  version: 1.0.0
  description: 'Accepted V0.2 OpenAPI specification. Sections 1–10 of docs/planning/07-API-Contract.md are normative. Every unsafe method requires a same-origin Origin header; authenticated unsafe methods also require X-CSRF-Token. Error bodies follow the Error schema with stable codes and X-Request-Id. Operation extensions: x-db-role records the database role boundary and x-requires-reauth marks Session + reauth routes.'
servers:
  - url: /api/v1
paths:
  /health:
    get:
      tags:
        - System
      summary: Liveness check
      operationId: getHealth
      security: []
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Health'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
        default:
          $ref: '#/components/responses/Error'
  /meta/legal:
    get:
      tags:
        - System
      summary: Current terms and privacy notice versions
      operationId: getMetaLegal
      security: []
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/LegalVersions'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: app_auth
  /meta/currencies:
    get:
      tags:
        - System
      summary: Supported currencies
      operationId: getMetaCurrencies
      security: []
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/CurrencyList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: app_auth
  /privacy-requests:
    post:
      tags:
        - System
      summary: Privacy contact form
      operationId: postPrivacyRequests
      security: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/PrivacyRequest'
      responses:
        '202':
          description: Accepted
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/PrivacyRequestAccepted'
        '400':
          $ref: '#/components/responses/BadRequest'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
  /auth/signup:
    post:
      tags:
        - Authentication
      summary: Create a user and sign in
      operationId: postAuthSignup
      security: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/SignupRequest'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/SignupResult'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '400':
          $ref: '#/components/responses/BadRequest'
        '403':
          $ref: '#/components/responses/Forbidden'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      description: Creates the user, recovery codes, session and the 15 built-in categories atomically through seed_builtin_categories(user_id). Sets the session cookie and returns the derived CSRF token.
  /auth/signin:
    post:
      tags:
        - Authentication
      summary: Sign in; cancels a pending deletion
      operationId: postAuthSignin
      security: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/SigninRequest'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/SigninResult'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '423':
          $ref: '#/components/responses/ProfileSuspended'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      description: Cancels a pending device reset; during a deletion grace period cancels deletion and returns fresh recovery codes. Sets a new session cookie.
  /auth/recovery:
    post:
      tags:
        - Authentication
      summary: Reset password with a recovery code
      operationId: postAuthRecovery
      security: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/RecoveryRequest'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/RecoveryCodes'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      description: Consumes the recovery code, rotates the full code set, revokes sessions and trusted devices, cancels a pending device reset, and clears both cookies. Creates no session.
  /auth/device-reset:
    post:
      tags:
        - Authentication
      summary: Request a reset from a trusted device
      operationId: postAuthDeviceReset
      security:
        - device: []
      responses:
        '202':
          description: Accepted
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/DeviceReset'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      description: Requires the trusted-device cookie. Returns an existing PENDING request (marking it EXPIRED first if its expiry passed) or creates a PENDING request with effectiveAt = now + 48 hours and expiresAt = effectiveAt + 7 days.
    get:
      tags:
        - Authentication
      summary: Status of this device's request
      operationId: getAuthDeviceReset
      security:
        - device: []
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/DeviceReset'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: app_auth
  /auth/device-reset/complete:
    post:
      tags:
        - Authentication
      summary: Set a new password after 48 hours
      operationId: postAuthDeviceResetComplete
      security:
        - device: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/DeviceResetComplete'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/RecoveryCodes'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '423':
          $ref: '#/components/responses/ProfileSuspended'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      description: Allowed only from the requesting device between effectiveAt and expiresAt. Updates the password, marks the request COMPLETED, revokes every session and device (including the caller), revokes and reissues recovery codes and clears both cookies.
  /session:
    get:
      tags:
        - Session and security
      summary: Current user, CSRF token, reset banner
      operationId: getSession
      security:
        - session: []
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/SessionView'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: app_auth
    delete:
      tags:
        - Session and security
      summary: Sign out
      operationId: deleteSession
      security:
        - session: []
          csrf: []
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
  /session/reauth:
    post:
      tags:
        - Session and security
      summary: Re-enter password
      operationId: postSessionReauth
      security:
        - session: []
          csrf: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/PasswordConfirm'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Reauth'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      description: Verifies the current password, sets reauthenticated_at, rotates the session token and derived CSRF hashes in place on the same row (preserving created_at) and sets a fresh session cookie.
  /sessions:
    get:
      tags:
        - Session and security
      summary: List sessions
      operationId: getSessions
      security:
        - session: []
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/SessionList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: app_auth
  /sessions/{id}:
    delete:
      tags:
        - Session and security
      summary: Revoke a session
      operationId: deleteSessionsId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: app_auth
  /trusted-devices:
    get:
      tags:
        - Session and security
      summary: List trusted devices
      operationId: getTrustedDevices
      security:
        - session: []
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/DeviceList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: app_auth
    post:
      tags:
        - Session and security
      summary: Remember this device (within 15 min of password entry)
      operationId: postTrustedDevices
      security:
        - session: []
          csrf: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/DeviceCreate'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Device'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      x-requires-reauth: true
  /trusted-devices/{id}:
    delete:
      tags:
        - Session and security
      summary: Revoke a device
      operationId: deleteTrustedDevicesId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: app_auth
  /device-reset:
    delete:
      tags:
        - Session and security
      summary: Cancel a pending reset
      operationId: deleteDeviceReset
      security:
        - session: []
          csrf: []
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      x-requires-reauth: true
      description: Cancels a pending reset from a session created before the request after recent reauthentication.
  /security/password:
    post:
      tags:
        - Session and security
      summary: Change password
      operationId: postSecurityPassword
      security:
        - session: []
          csrf: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/PasswordChange'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Rotated'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      description: Verifies currentPassword, changes the password, revokes all other sessions and every trusted device, rotates the current session token/CSRF in place, revokes and reissues recovery codes, and sets a fresh session cookie.
  /security/recovery-codes:
    post:
      tags:
        - Session and security
      summary: Regenerate recovery codes
      operationId: postSecurityRecoveryCodes
      security:
        - session: []
          csrf: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/PasswordConfirm'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/RecoveryCodes'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      description: Verifies the current password (also refreshing the 15-minute password window), revokes and reissues all recovery codes.
  /settings:
    get:
      tags:
        - Profile
      summary: Read settings
      operationId: getSettings
      security:
        - session: []
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    patch:
      tags:
        - Profile
      summary: Update settings
      operationId: patchSettings
      security:
        - session: []
          csrf: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/SettingsUpdate'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: mixed
  /profile/export:
    post:
      tags:
        - Profile
      summary: Download own data (JSON file or ZIP of CSVs)
      operationId: postProfileExport
      security:
        - session: []
          csrf: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/ExportRequest'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                type: string
                format: binary
            application/zip:
              schema:
                type: string
                format: binary
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Content-Disposition:
              $ref: '#/components/headers/ContentDisposition'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: mixed
      description: 'JSON file or ZIP of CSV files; sets Content-Disposition: attachment, Cache-Control: no-store, and audits privacy.export. Contains no password, session or token hashes.'
  /profile/deletion:
    post:
      tags:
        - Profile
      summary: Schedule deletion in 30 days
      operationId: postProfileDeletion
      security:
        - session: []
          csrf: []
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/DeletionRequest'
      responses:
        '202':
          description: Accepted
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Deletion'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Set-Cookie:
              $ref: '#/components/headers/SetCookie'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      parameters:
        - $ref: '#/components/parameters/Origin'
      x-db-role: app_auth
      x-requires-reauth: true
      description: Requires recent reauthentication and confirm exactly "DELETE MY ACCOUNT". Schedules deletion at now + 30 days, revokes all sessions/devices/recovery codes, clears both cookies, and is not an idempotency-key endpoint because success revokes the caller.
  /accounts:
    get:
      tags:
        - Accounts
      summary: List accounts
      operationId: getAccounts
      security:
        - session: []
      parameters:
        - name: status
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/AccountStatus'
          description: Optional account status filter; omitted returns all accounts.
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/AccountList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    post:
      tags:
        - Accounts
      summary: Create account and opening balance
      operationId: postAccounts
      security:
        - session: []
          csrf: []
      parameters:
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/AccountCreate'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Account'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /accounts/{id}:
    get:
      tags:
        - Accounts
      summary: Get account
      operationId: getAccountsId
      security:
        - session: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Account'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    patch:
      tags:
        - Accounts
      summary: Edit account (type and currency fixed)
      operationId: patchAccountsId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/AccountUpdate'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Account'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    delete:
      tags:
        - Accounts
      summary: Delete a never-posted account
      operationId: deleteAccountsId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /accounts/{id}/archive:
    post:
      tags:
        - Accounts
      summary: Archive at zero balance
      operationId: postAccountsIdArchive
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Account'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /accounts/{id}/unarchive:
    post:
      tags:
        - Accounts
      summary: Unarchive
      operationId: postAccountsIdUnarchive
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Account'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /accounts/{id}/opening-balance:
    put:
      tags:
        - Accounts
      summary: Set, correct or remove the opening balance
      operationId: putAccountsIdOpeningBalance
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/OpeningBalanceUpdate'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Account'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /categories:
    get:
      tags:
        - Categories and tags
      summary: List categories
      operationId: getCategories
      security:
        - session: []
      parameters:
        - name: kind
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/CategoryKind'
          description: Filter by category kind.
        - name: includeArchived
          in: query
          required: false
          schema:
            type: boolean
            default: false
          description: Include archived entries (default false).
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/CategoryList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    post:
      tags:
        - Categories and tags
      summary: Create category
      operationId: postCategories
      security:
        - session: []
          csrf: []
      parameters:
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CategoryCreate'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Category'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /categories/{id}:
    patch:
      tags:
        - Categories and tags
      summary: Edit category
      operationId: patchCategoriesId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CategoryUpdate'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Category'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
      description: Built-in categories cannot be modified (409 BUILT_IN_CATEGORY). Custom categories allow name, parentId and kind changes subject to cycle, parent and in-use rules.
    delete:
      tags:
        - Categories and tags
      summary: Delete an unused category
      operationId: deleteCategoriesId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
      description: Built-in categories cannot be deleted (409 BUILT_IN_CATEGORY); only an unused custom category can be deleted (409 RESOURCE_IN_USE otherwise).
  /categories/{id}/archive:
    post:
      tags:
        - Categories and tags
      summary: Archive (children first)
      operationId: postCategoriesIdArchive
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Category'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
      description: Built-in categories cannot be archived or unarchived (409 BUILT_IN_CATEGORY); repeating the reached state returns 200 unchanged.
  /categories/{id}/unarchive:
    post:
      tags:
        - Categories and tags
      summary: Unarchive
      operationId: postCategoriesIdUnarchive
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Category'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
      description: Built-in categories cannot be archived or unarchived (409 BUILT_IN_CATEGORY); repeating the reached state returns 200 unchanged.
  /tags:
    get:
      tags:
        - Categories and tags
      summary: List tags
      operationId: getTags
      security:
        - session: []
      parameters:
        - name: includeArchived
          in: query
          required: false
          schema:
            type: boolean
            default: false
          description: Include archived entries (default false).
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/TagList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    post:
      tags:
        - Categories and tags
      summary: Create tag
      operationId: postTags
      security:
        - session: []
          csrf: []
      parameters:
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/TagWrite'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Tag'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /tags/{id}:
    patch:
      tags:
        - Categories and tags
      summary: Rename an unused tag
      operationId: patchTagsId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/TagWrite'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Tag'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    delete:
      tags:
        - Categories and tags
      summary: Delete an unused tag
      operationId: deleteTagsId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /tags/{id}/archive:
    post:
      tags:
        - Categories and tags
      summary: Archive tag
      operationId: postTagsIdArchive
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Tag'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /tags/{id}/unarchive:
    post:
      tags:
        - Categories and tags
      summary: Unarchive tag
      operationId: postTagsIdUnarchive
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Tag'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /transaction-drafts:
    get:
      tags:
        - Drafts
      summary: List drafts
      operationId: getTransactionDrafts
      security:
        - session: []
      parameters:
        - name: cursor
          in: query
          required: false
          schema:
            type: string
            pattern: ^[A-Za-z0-9_-]+$
          description: Opaque base64url cursor from nextCursor. Invalid cursors return 400 INVALID_CURSOR.
        - name: limit
          in: query
          required: false
          schema:
            type: integer
            minimum: 1
            maximum: 100
            default: 50
          description: Page size 1-100 (default 50).
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/DraftList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    post:
      tags:
        - Drafts
      summary: Save a draft
      operationId: postTransactionDrafts
      security:
        - session: []
          csrf: []
      parameters:
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/DraftInput'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Draft'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /transaction-drafts/{id}:
    get:
      tags:
        - Drafts
      summary: Get draft
      operationId: getTransactionDraftsId
      security:
        - session: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Draft'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
      description: Returns 404 NOT_FOUND when the draft is missing, foreign or past expiresAt.
    put:
      tags:
        - Drafts
      summary: Replace draft
      operationId: putTransactionDraftsId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/DraftInput'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Draft'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
      description: A draft past expiresAt is treated as absent (404 NOT_FOUND).
    delete:
      tags:
        - Drafts
      summary: Discard draft
      operationId: deleteTransactionDraftsId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
      description: A draft past expiresAt is treated as absent (404 NOT_FOUND).
  /transaction-drafts/{id}/post:
    post:
      tags:
        - Drafts
      summary: Post a draft
      operationId: postTransactionDraftsIdPost
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Transaction'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
      description: Locks the draft row FOR UPDATE, rechecks expiry, validates completeness and posts the transaction and postings atomically while removing the draft and writing audit. A racing second posting returns 404 NOT_FOUND.
  /transactions:
    get:
      tags:
        - Transactions
      summary: Search history
      operationId: getTransactions
      security:
        - session: []
      parameters:
        - name: from
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/Date'
          description: Inclusive lower bound on effective date (YYYY-MM-DD, user time zone).
        - name: to
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/Date'
          description: Inclusive upper bound on effective date; not in the future.
        - name: type
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/TxnType'
          description: Filter by transaction type.
        - name: accountId
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/Uuid'
          description: Owned account UUID; missing/foreign returns 404.
        - name: categoryId
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/Uuid'
          description: Owned category UUID (includes subcategories); missing/foreign returns 404.
        - name: tagId
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/Uuid'
          description: Owned tag UUID; missing/foreign returns 404.
        - name: currency
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/Currency'
          description: Currency for minAmount/maxAmount; required with them.
        - name: minAmount
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/NonNegativeMoney'
          description: Non-negative bound on absolute account-posting amounts; requires currency and minAmount <= maxAmount.
        - name: maxAmount
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/NonNegativeMoney'
          description: Non-negative bound on absolute account-posting amounts; requires currency and minAmount <= maxAmount.
        - name: q
          in: query
          required: false
          schema:
            type: string
            maxLength: 120
          description: Trimmed NFC, at most 120 characters; literal case-insensitive match against payee, notes, category names and tag names.
        - name: cursor
          in: query
          required: false
          schema:
            type: string
            pattern: ^[A-Za-z0-9_-]+$
          description: Opaque base64url cursor from nextCursor. Invalid cursors return 400 INVALID_CURSOR.
        - name: limit
          in: query
          required: false
          schema:
            type: integer
            minimum: 1
            maximum: 100
            default: 50
          description: Page size 1-100 (default 50).
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/TransactionList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '404':
          $ref: '#/components/responses/NotFound'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    post:
      tags:
        - Transactions
      summary: Post income, expense, transfer or refund
      operationId: postTransactions
      security:
        - session: []
          csrf: []
      parameters:
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/EntryInput'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Transaction'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /transactions/{id}:
    get:
      tags:
        - Transactions
      summary: Get transaction
      operationId: getTransactionsId
      security:
        - session: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Transaction'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /transactions/{id}/reverse:
    post:
      tags:
        - Transactions
      summary: Reverse
      operationId: postTransactionsIdReverse
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Transaction'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /transactions/{id}/correct:
    post:
      tags:
        - Transactions
      summary: Reverse and replace atomically
      operationId: postTransactionsIdCorrect
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CorrectionRequest'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/CorrectionResult'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /budgets:
    get:
      tags:
        - Budgets and rates
      summary: Budgets with progress
      operationId: getBudgets
      security:
        - session: []
      parameters:
        - name: month
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/Date'
          description: First day of a calendar month (YYYY-MM-DD); defaults to the current month in the user's time zone.
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/BudgetList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    post:
      tags:
        - Budgets and rates
      summary: Create budget
      operationId: postBudgets
      security:
        - session: []
          csrf: []
      parameters:
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/BudgetCreate'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Budget'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /budgets/{id}:
    patch:
      tags:
        - Budgets and rates
      summary: Change limit or currency
      operationId: patchBudgetsId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/BudgetUpdate'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Budget'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    delete:
      tags:
        - Budgets and rates
      summary: Delete budget
      operationId: deleteBudgetsId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
            description: Resource UUID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /rates:
    get:
      tags:
        - Budgets and rates
      summary: Rate that applies on a date
      operationId: getRates
      security:
        - session: []
      parameters:
        - name: base
          in: query
          required: true
          schema:
            $ref: '#/components/schemas/Currency'
          description: Supported base currency; must differ from quote.
        - name: quote
          in: query
          required: true
          schema:
            $ref: '#/components/schemas/Currency'
          description: Supported quote currency; must differ from base.
        - name: date
          in: query
          required: true
          schema:
            $ref: '#/components/schemas/Date'
          description: Rate date (YYYY-MM-DD), 2000-01-01..current_date + 1 day (UTC).
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Rate'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '404':
          $ref: '#/components/responses/RateNotFound'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
      description: Returns the most recent rate on or before date; a user manual rate wins a same-date tie. Returns 404 RATE_NOT_FOUND when no rate exists and never invents a conversion.
  /rates/manual:
    get:
      tags:
        - Budgets and rates
      summary: List own manual rates
      operationId: getRatesManual
      security:
        - session: []
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/RateList'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
    post:
      tags:
        - Budgets and rates
      summary: Add manual rate
      operationId: postRatesManual
      security:
        - session: []
          csrf: []
      parameters:
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/RateCreate'
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Rate'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '409':
          $ref: '#/components/responses/Conflict'
        '413':
          $ref: '#/components/responses/PayloadTooLarge'
        '415':
          $ref: '#/components/responses/UnsupportedMediaType'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /rates/manual/{id}:
    delete:
      tags:
        - Budgets and rates
      summary: Delete manual rate
      operationId: deleteRatesManualId
      security:
        - session: []
          csrf: []
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            pattern: ^[1-9][0-9]*$
            description: Positive numeric rate ID.
        - $ref: '#/components/parameters/Origin'
        - $ref: '#/components/parameters/IdempotencyKey'
      responses:
        '204':
          description: No content
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
            Idempotency-Replayed:
              $ref: '#/components/headers/IdempotencyReplayed'
        '400':
          $ref: '#/components/responses/BadRequest'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '403':
          $ref: '#/components/responses/Forbidden'
        '404':
          $ref: '#/components/responses/NotFound'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /dashboard:
    get:
      tags:
        - Reports
      summary: Dashboard for one month
      operationId: getDashboard
      security:
        - session: []
      parameters:
        - name: month
          in: query
          required: false
          schema:
            $ref: '#/components/schemas/Date'
          description: First day of a calendar month (YYYY-MM-DD); defaults to the current month in the user's time zone.
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Dashboard'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /reports/income-expense:
    get:
      tags:
        - Reports
      summary: Income against expense
      operationId: getReportsIncomeExpense
      security:
        - session: []
      parameters:
        - name: from
          in: query
          required: true
          schema:
            $ref: '#/components/schemas/Date'
          description: Inclusive start date (YYYY-MM-DD, user time zone, 2000-01-01..local today).
        - name: to
          in: query
          required: true
          schema:
            $ref: '#/components/schemas/Date'
          description: Inclusive end date (YYYY-MM-DD, user time zone, 2000-01-01..today); must be on or after from.
        - name: interval
          in: query
          required: false
          schema:
            type: string
            enum:
              - day
              - week
              - month
              - year
            default: month
          description: 'Period granularity: day, ISO week starting Monday, month or year. Defaults to month.'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/IncomeExpenseReport'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /reports/categories:
    get:
      tags:
        - Reports
      summary: Category breakdown
      operationId: getReportsCategories
      security:
        - session: []
      parameters:
        - name: from
          in: query
          required: true
          schema:
            $ref: '#/components/schemas/Date'
          description: Inclusive start date (YYYY-MM-DD, user time zone, 2000-01-01..local today).
        - name: to
          in: query
          required: true
          schema:
            $ref: '#/components/schemas/Date'
          description: Inclusive end date (YYYY-MM-DD, user time zone, 2000-01-01..today); must be on or after from.
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/CategoryReport'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
  /reports/balance-history:
    get:
      tags:
        - Reports
      summary: Net worth and exchange difference
      operationId: getReportsBalanceHistory
      security:
        - session: []
      parameters:
        - name: from
          in: query
          required: true
          schema:
            $ref: '#/components/schemas/Date'
          description: Inclusive start date (YYYY-MM-DD, user time zone, 2000-01-01..local today).
        - name: to
          in: query
          required: true
          schema:
            $ref: '#/components/schemas/Date'
          description: Inclusive end date (YYYY-MM-DD, user time zone, 2000-01-01..today); must be on or after from.
        - name: interval
          in: query
          required: false
          schema:
            type: string
            enum:
              - day
              - week
              - month
              - year
            default: month
          description: 'Period granularity: day, ISO week starting Monday, month or year. Defaults to month.'
      responses:
        '200':
          description: Success
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/BalanceReport'
          headers:
            X-Request-Id:
              $ref: '#/components/headers/XRequestId'
            Cache-Control:
              $ref: '#/components/headers/NoStore'
        '401':
          $ref: '#/components/responses/Unauthorized'
        '422':
          $ref: '#/components/responses/ValidationFailed'
        '429':
          $ref: '#/components/responses/RateLimited'
        default:
          $ref: '#/components/responses/Error'
      x-db-role: mixed
components:
  securitySchemes:
    session:
      type: apiKey
      in: cookie
      name: __Host-seer_session
    device:
      type: apiKey
      in: cookie
      name: __Host-seer_device
    csrf:
      type: apiKey
      in: header
      name: X-CSRF-Token
  parameters:
    IdempotencyKey:
      name: Idempotency-Key
      in: header
      required: true
      schema:
        type: string
        pattern: ^[A-Za-z0-9_-]{16,128}$
    Origin:
      name: Origin
      in: header
      required: true
      description: Configured application origin. Required on every unsafe method (POST, PUT, PATCH, DELETE); missing or foreign Origin returns 403 ORIGIN_REJECTED before the controller. There is no Referer fallback.
      schema:
        type: string
        format: uri
  responses:
    Error:
      description: 'Error — includes unexpected failures: 500 INTERNAL_ERROR and 503 SERVICE_UNAVAILABLE. Clients branch on error.code and never on message.'
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    BadRequest:
      description: MALFORMED_REQUEST, INVALID_CURSOR, IDEMPOTENCY_KEY_REQUIRED or INVALID_IDEMPOTENCY_KEY.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    Unauthorized:
      description: UNAUTHENTICATED (missing, revoked or expired session/device) or INVALID_CREDENTIALS.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    Forbidden:
      description: ORIGIN_REJECTED, CSRF_INVALID, REAUTH_REQUIRED, DEVICE_MISMATCH or RESET_CANCEL_DENIED.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    NotFound:
      description: NOT_FOUND — missing resource, expired draft, or a resource owned by another user.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    RateNotFound:
      description: RATE_NOT_FOUND — no rate exists on or before the requested date.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    Conflict:
      description: State, idempotency or uniqueness conflict, including USERNAME_TAKEN, NAME_TAKEN, IDEMPOTENCY_KEY_REUSED, ALREADY_REVERSED, LINKED_REFUNDS_EXIST, BUDGET_EXISTS, OPENING_BALANCE_EXISTS, ACCOUNT_NOT_EMPTY, ACCOUNT_ARCHIVED, CATEGORY_ARCHIVED, TAG_ARCHIVED, RESOURCE_IN_USE, BUILT_IN_CATEGORY, CATEGORY_IN_USE, CATEGORY_HAS_ACTIVE_CHILDREN, CATEGORY_PARENT_ARCHIVED, RESET_NOT_READY, RESET_EXPIRED, RESET_NOT_PENDING, RESET_ALREADY_PENDING, PURCHASE_REVERSED, DELETION_GRACE_ENDED, DELETION_STATE_CONFLICT, INVALID_STATE_TRANSITION, IMMUTABLE_RECORD or RATE_EXISTS.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    PayloadTooLarge:
      description: PAYLOAD_TOO_LARGE — JSON body over 32 KB or draft payload over 16 KB.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    UnsupportedMediaType:
      description: 'UNSUPPORTED_MEDIA_TYPE — JSON body without Content-Type: application/json.'
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    ValidationFailed:
      description: VALIDATION_FAILED, DATE_OUT_OF_RANGE, REFUND_EXCEEDS_REMAINING, REFUND_BEFORE_PURCHASE, CURRENCY_MISMATCH, CATEGORY_KIND_MISMATCH, CATEGORY_CYCLE, REFUND_ORIGINAL_INVALID, REVERSAL_ORIGINAL_INVALID, CORRECTION_ORIGINAL_INVALID or CORRECTION_TYPE_MISMATCH. fields lists field paths when applicable.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    ProfileSuspended:
      description: PROFILE_SUSPENDED — the deletion grace period has ended.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
    RateLimited:
      description: RATE_LIMITED — rate limit exceeded; Retry-After is the remaining wait in whole seconds.
      headers:
        X-Request-Id:
          $ref: '#/components/headers/XRequestId'
        Retry-After:
          $ref: '#/components/headers/RetryAfter'
        Cache-Control:
          $ref: '#/components/headers/NoStore'
        Idempotency-Replayed:
          $ref: '#/components/headers/IdempotencyReplayed'
      content:
        application/json:
          schema:
            $ref: '#/components/schemas/Error'
  schemas:
    Uuid:
      type: string
      format: uuid
      description: UUID string.
    Date:
      type: string
      format: date
      description: YYYY-MM-DD calendar date. Transaction, opening-balance and report dates use the user's time zone and range 2000-01-01..local today; budget/dashboard month is the first day of its month; rate dates range 2000-01-01..current_date + 1 day (UTC).
    Timestamp:
      type: string
      format: date-time
      description: UTC ISO 8601 timestamp.
    Money:
      type: string
      pattern: ^-?(0|[1-9][0-9]{0,14})(\.[0-9]+)?$
      description: Signed decimal string, never a JSON number. No more decimal places than the currency allows; |amount| < 1e15. Excess decimals are rejected, not rounded.
    Currency:
      type: string
      enum:
        - LKR
        - USD
        - EUR
        - GBP
        - INR
        - AUD
        - JPY
        - SGD
        - AED
        - CAD
      description: One of the ten supported currencies seeded once in the reference table.
    Username:
      type: string
      pattern: ^[A-Za-z][A-Za-z0-9_-]{2,31}$
      description: Username; not a reserved name. Case-insensitive uniqueness.
    Password:
      type: string
      description: 15-64 Unicode code points after NFC; never trimmed; rejected with 422 VALIDATION_FAILED when it contains the username case-insensitively or equals a small built-in obvious-password list entry.
      minLength: 15
      maxLength: 64
    AccountType:
      type: string
      enum:
        - CASH
        - BANK
        - EWALLET
        - CARD
    AccountStatus:
      type: string
      enum:
        - ACTIVE
        - ARCHIVED
    CategoryKind:
      type: string
      enum:
        - INCOME
        - EXPENSE
    TxnType:
      type: string
      enum:
        - OPENING_BALANCE
        - INCOME
        - EXPENSE
        - TRANSFER
        - REFUND
        - REVERSAL
    BudgetState:
      type: string
      enum:
        - OK
        - NEAR
        - OVER
    Error:
      type: object
      properties:
        error:
          $ref: '#/components/schemas/ErrorBody'
      required:
        - error
    ErrorBody:
      type: object
      properties:
        code:
          $ref: '#/components/schemas/ErrorCode'
        message:
          type: string
        requestId:
          $ref: '#/components/schemas/Uuid'
        fields:
          type: array
          items:
            $ref: '#/components/schemas/FieldError'
      required:
        - code
        - message
        - requestId
    FieldError:
      type: object
      properties:
        path:
          type: string
          description: Field path (or "request" for non-field errors).
        code:
          type: string
        message:
          type: string
      required:
        - path
        - code
        - message
    SignupRequest:
      type: object
      properties:
        username:
          $ref: '#/components/schemas/Username'
        password:
          $ref: '#/components/schemas/Password'
        adultConfirmed:
          type: boolean
          const: true
        termsVersion:
          type: string
          minLength: 1
          maxLength: 32
          description: Current terms version from GET /meta/legal.
        privacyNoticeVersion:
          type: string
          minLength: 1
          maxLength: 32
          description: Current privacy notice version from GET /meta/legal.
        reportingCurrency:
          $ref: '#/components/schemas/Currency'
          description: Defaults to LKR.
        timeZone:
          type: string
          maxLength: 64
          description: Valid IANA time zone identifier. Defaults to UTC.
      required:
        - username
        - password
        - adultConfirmed
        - termsVersion
        - privacyNoticeVersion
      additionalProperties: false
    SigninRequest:
      type: object
      properties:
        username:
          $ref: '#/components/schemas/Username'
        password:
          type: string
          minLength: 1
          maxLength: 256
          description: Candidate password; length/composition checked against the stored credential policy.
      required:
        - username
        - password
      additionalProperties: false
    RecoveryRequest:
      type: object
      properties:
        username:
          $ref: '#/components/schemas/Username'
        recoveryCode:
          $ref: '#/components/schemas/RecoveryCode'
        newPassword:
          $ref: '#/components/schemas/Password'
      required:
        - username
        - recoveryCode
        - newPassword
      additionalProperties: false
    DeviceResetComplete:
      type: object
      properties:
        newPassword:
          $ref: '#/components/schemas/Password'
      required:
        - newPassword
      additionalProperties: false
    DeviceReset:
      type: object
      properties:
        status:
          $ref: '#/components/schemas/DeviceResetStatus'
        requestedAt:
          $ref: '#/components/schemas/Timestamp'
        effectiveAt:
          $ref: '#/components/schemas/Timestamp'
        expiresAt:
          $ref: '#/components/schemas/Timestamp'
      required:
        - status
        - requestedAt
        - effectiveAt
        - expiresAt
    PasswordConfirm:
      type: object
      properties:
        password:
          type: string
          minLength: 1
          maxLength: 256
          description: Current password.
      required:
        - password
      additionalProperties: false
    PasswordChange:
      type: object
      properties:
        currentPassword:
          type: string
          minLength: 1
          maxLength: 256
        newPassword:
          $ref: '#/components/schemas/Password'
      required:
        - currentPassword
        - newPassword
      additionalProperties: false
    User:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        username:
          $ref: '#/components/schemas/Username'
        reportingCurrency:
          $ref: '#/components/schemas/Currency'
        timeZone:
          type: string
        preferences:
          $ref: '#/components/schemas/Preferences'
        createdAt:
          $ref: '#/components/schemas/Timestamp'
      required:
        - id
        - username
        - reportingCurrency
        - timeZone
        - preferences
        - createdAt
    Preferences:
      type: object
      properties:
        dateFormat:
          type: string
          enum:
            - YYYY-MM-DD
            - DD/MM/YYYY
            - MM/DD/YYYY
        numberFormat:
          type: string
          enum:
            - 1,234.56
            - 1.234,56
            - 1 234,56
        theme:
          type: string
          enum:
            - system
            - light
            - dark
        defaultAccountId:
          anyOf:
            - $ref: '#/components/schemas/Uuid'
            - type: 'null'
      additionalProperties: false
    SessionView:
      type: object
      properties:
        user:
          $ref: '#/components/schemas/User'
        csrfToken:
          type: string
          description: HMAC-SHA-256(serverKey, sessionToken), base64url encoded.
        reauthenticatedUntil:
          anyOf:
            - $ref: '#/components/schemas/Timestamp'
            - type: 'null'
        expiresAt:
          $ref: '#/components/schemas/Timestamp'
        pendingDeviceReset:
          anyOf:
            - $ref: '#/components/schemas/DeviceReset'
            - type: 'null'
      required:
        - user
        - csrfToken
        - reauthenticatedUntil
        - expiresAt
        - pendingDeviceReset
    SignupResult:
      type: object
      properties:
        user:
          $ref: '#/components/schemas/User'
        csrfToken:
          type: string
        recoveryCodes:
          type: array
          items:
            $ref: '#/components/schemas/RecoveryCode'
          minItems: 10
          maxItems: 10
          description: Exactly 10, shown once.
      required:
        - user
        - csrfToken
        - recoveryCodes
    SigninResult:
      type: object
      properties:
        user:
          $ref: '#/components/schemas/User'
        csrfToken:
          type: string
        deletionCancelled:
          type: boolean
        recoveryCodes:
          anyOf:
            - type: array
              items:
                $ref: '#/components/schemas/RecoveryCode'
              minItems: 10
              maxItems: 10
            - type: 'null'
          description: Fresh set only when deletionCancelled is true.
      required:
        - user
        - csrfToken
        - deletionCancelled
        - recoveryCodes
    RecoveryCodes:
      type: object
      properties:
        recoveryCodes:
          type: array
          items:
            $ref: '#/components/schemas/RecoveryCode'
          minItems: 10
          maxItems: 10
          description: Exactly 10, shown once.
      required:
        - recoveryCodes
    Rotated:
      type: object
      properties:
        csrfToken:
          type: string
        recoveryCodes:
          type: array
          items:
            $ref: '#/components/schemas/RecoveryCode'
          minItems: 10
          maxItems: 10
          description: Exactly 10, shown once.
      required:
        - csrfToken
        - recoveryCodes
    Reauth:
      type: object
      properties:
        csrfToken:
          type: string
        reauthenticatedUntil:
          $ref: '#/components/schemas/Timestamp'
      required:
        - csrfToken
        - reauthenticatedUntil
    SettingsUpdate:
      type: object
      properties:
        reportingCurrency:
          $ref: '#/components/schemas/Currency'
        timeZone:
          type: string
          maxLength: 64
          description: Valid IANA time zone identifier.
        preferences:
          $ref: '#/components/schemas/Preferences'
      minProperties: 1
      additionalProperties: false
    SessionItem:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        current:
          type: boolean
        createdAt:
          $ref: '#/components/schemas/Timestamp'
        lastSeenAt:
          $ref: '#/components/schemas/Timestamp'
        deviceName:
          anyOf:
            - type: string
            - type: 'null'
      required:
        - id
        - current
        - createdAt
        - lastSeenAt
        - deviceName
    SessionList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/SessionItem'
      required:
        - items
    DeviceCreate:
      type: object
      properties:
        name:
          type: string
          minLength: 1
          maxLength: 64
        platform:
          type: string
          minLength: 1
          maxLength: 100
      required:
        - name
        - platform
      additionalProperties: false
    Device:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        name:
          type: string
        platform:
          type: string
        current:
          type: boolean
        lastUsedAt:
          $ref: '#/components/schemas/Timestamp'
        expiresAt:
          $ref: '#/components/schemas/Timestamp'
      required:
        - id
        - name
        - platform
        - current
        - lastUsedAt
        - expiresAt
    DeviceList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/Device'
      required:
        - items
    DeletionRequest:
      type: object
      properties:
        password:
          type: string
          minLength: 1
          maxLength: 256
          description: Current password.
        confirm:
          type: string
          const: DELETE MY ACCOUNT
      required:
        - password
        - confirm
      additionalProperties: false
    Deletion:
      type: object
      properties:
        requestedAt:
          $ref: '#/components/schemas/Timestamp'
        effectiveAt:
          $ref: '#/components/schemas/Timestamp'
      required:
        - requestedAt
        - effectiveAt
    ExportRequest:
      type: object
      properties:
        format:
          $ref: '#/components/schemas/ExportFormat'
      required:
        - format
      additionalProperties: false
    LegalVersions:
      type: object
      properties:
        termsVersion:
          type: string
          minLength: 1
          maxLength: 32
        privacyNoticeVersion:
          type: string
          minLength: 1
          maxLength: 32
      required:
        - termsVersion
        - privacyNoticeVersion
    CurrencyItem:
      type: object
      properties:
        code:
          $ref: '#/components/schemas/Currency'
        decimalPlaces:
          type: integer
          minimum: 0
          maximum: 4
      required:
        - code
        - decimalPlaces
    CurrencyList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/CurrencyItem'
          minItems: 10
          maxItems: 10
          description: Exactly the ten supported currencies.
      required:
        - items
    PrivacyRequest:
      type: object
      properties:
        contact:
          type: string
          minLength: 1
          maxLength: 200
        message:
          type: string
          minLength: 1
          maxLength: 4000
      required:
        - contact
        - message
      additionalProperties: false
    Health:
      type: object
      properties:
        status:
          type: string
          const: ok
      required:
        - status
    OpeningBalance:
      type: object
      properties:
        date:
          $ref: '#/components/schemas/Date'
        amount:
          $ref: '#/components/schemas/Money'
          description: 'Non-card only: signed opening balance; zero creates no transaction.'
        amountOwed:
          $ref: '#/components/schemas/PositiveMoney'
          description: 'Card only: positive amount owed, stored as a negative ledger balance.'
      required:
        - date
      additionalProperties: false
    OpeningBalanceUpdate:
      type: object
      properties:
        openingBalance:
          anyOf:
            - $ref: '#/components/schemas/OpeningBalance'
            - type: 'null'
          description: Null removes (reverses) the current opening balance.
      required:
        - openingBalance
      additionalProperties: false
    AccountCreate:
      type: object
      properties:
        name:
          type: string
          minLength: 1
          maxLength: 100
        type:
          $ref: '#/components/schemas/AccountType'
        currency:
          $ref: '#/components/schemas/Currency'
        description:
          type: string
          maxLength: 500
        openingBalance:
          $ref: '#/components/schemas/OpeningBalance'
        withdrawalFee:
          $ref: '#/components/schemas/NonNegativeMoney'
          description: BANK only; defaults to "0".
        creditLimit:
          anyOf:
            - $ref: '#/components/schemas/PositiveMoney'
            - type: 'null'
          description: CARD only; optional.
        dueDay:
          anyOf:
            - type: integer
              minimum: 1
              maximum: 31
            - type: 'null'
          description: CARD only; optional billing day 1-31.
      required:
        - name
        - type
        - currency
      additionalProperties: false
    AccountUpdate:
      type: object
      properties:
        name:
          type: string
          minLength: 1
          maxLength: 100
        description:
          anyOf:
            - type: string
              maxLength: 500
            - type: 'null'
        withdrawalFee:
          $ref: '#/components/schemas/NonNegativeMoney'
          description: BANK only; optional.
        creditLimit:
          anyOf:
            - $ref: '#/components/schemas/PositiveMoney'
            - type: 'null'
          description: CARD only; null clears.
        dueDay:
          anyOf:
            - type: integer
              minimum: 1
              maximum: 31
            - type: 'null'
          description: CARD only; null clears.
      minProperties: 1
      additionalProperties: false
    Account:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        name:
          type: string
        type:
          $ref: '#/components/schemas/AccountType'
        currency:
          $ref: '#/components/schemas/Currency'
        status:
          $ref: '#/components/schemas/AccountStatus'
        description:
          anyOf:
            - type: string
            - type: 'null'
        balance:
          $ref: '#/components/schemas/Money'
        reportingValue:
          anyOf:
            - $ref: '#/components/schemas/Valuation'
            - type: 'null'
        withdrawalFee:
          anyOf:
            - $ref: '#/components/schemas/NonNegativeMoney'
            - type: 'null'
        card:
          anyOf:
            - $ref: '#/components/schemas/CardInfo'
            - type: 'null'
        warnings:
          type: array
          items:
            $ref: '#/components/schemas/WarningCode'
      required:
        - id
        - name
        - type
        - currency
        - status
        - description
        - balance
        - reportingValue
        - withdrawalFee
        - card
        - warnings
    CardInfo:
      type: object
      properties:
        amountOwed:
          $ref: '#/components/schemas/Money'
          description: Negative of ledger balance.
        creditLimit:
          anyOf:
            - $ref: '#/components/schemas/PositiveMoney'
            - type: 'null'
        availableCredit:
          anyOf:
            - $ref: '#/components/schemas/Money'
            - type: 'null'
          description: creditLimit - amountOwed when a limit is set, otherwise null.
        dueDay:
          anyOf:
            - type: integer
              minimum: 1
              maximum: 31
            - type: 'null'
        nextDueDate:
          anyOf:
            - $ref: '#/components/schemas/Date'
            - type: 'null'
          description: Clamps dueDay to the month end; null when no dueDay.
      required:
        - amountOwed
        - creditLimit
        - availableCredit
        - dueDay
        - nextDueDate
    Valuation:
      type: object
      properties:
        amount:
          $ref: '#/components/schemas/Money'
        currency:
          $ref: '#/components/schemas/Currency'
        rate:
          $ref: '#/components/schemas/RateValue'
        rateDate:
          $ref: '#/components/schemas/Date'
        source:
          type: string
      required:
        - amount
        - currency
        - rate
        - rateDate
        - source
    AccountList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/Account'
      required:
        - items
    CategoryCreate:
      type: object
      properties:
        name:
          type: string
          minLength: 1
          maxLength: 100
        kind:
          $ref: '#/components/schemas/CategoryKind'
        parentId:
          anyOf:
            - $ref: '#/components/schemas/Uuid'
            - type: 'null'
      required:
        - name
        - kind
      additionalProperties: false
    CategoryUpdate:
      type: object
      properties:
        name:
          type: string
          minLength: 1
          maxLength: 100
        parentId:
          anyOf:
            - $ref: '#/components/schemas/Uuid'
            - type: 'null'
        kind:
          $ref: '#/components/schemas/CategoryKind'
      minProperties: 1
      additionalProperties: false
    Category:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        name:
          type: string
        kind:
          $ref: '#/components/schemas/CategoryKind'
        parentId:
          anyOf:
            - $ref: '#/components/schemas/Uuid'
            - type: 'null'
        archivedAt:
          anyOf:
            - $ref: '#/components/schemas/Timestamp'
            - type: 'null'
        systemKey:
          anyOf:
            - type: string
            - type: 'null'
          description: Stable key for built-ins; null for custom categories. Read-only.
        builtIn:
          type: boolean
          description: True iff systemKey is non-null. Built-ins are immutable and cannot be deleted by app users.
      required:
        - id
        - name
        - kind
        - parentId
        - archivedAt
        - systemKey
        - builtIn
    CategoryList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/Category'
      required:
        - items
    TagWrite:
      type: object
      properties:
        name:
          type: string
          minLength: 1
          maxLength: 50
          description: Trimmed NFC; unique per user.
      required:
        - name
      additionalProperties: false
    Tag:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        name:
          type: string
        archivedAt:
          anyOf:
            - $ref: '#/components/schemas/Timestamp'
            - type: 'null'
        used:
          type: boolean
      required:
        - id
        - name
        - archivedAt
        - used
    TagList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/Tag'
      required:
        - items
    CategoryLine:
      type: object
      properties:
        categoryId:
          $ref: '#/components/schemas/Uuid'
        amount:
          $ref: '#/components/schemas/PositiveMoney'
      required:
        - categoryId
        - amount
      additionalProperties: false
    EntryInput:
      type: object
      properties:
        type:
          $ref: '#/components/schemas/EntryType'
        date:
          $ref: '#/components/schemas/Date'
        accountId:
          $ref: '#/components/schemas/Uuid'
        amount:
          $ref: '#/components/schemas/PositiveMoney'
        categories:
          type: array
          items:
            $ref: '#/components/schemas/CategoryLine'
          minItems: 1
          description: Unique categoryIds; positive amounts summing exactly to amount.
        sourceAccountId:
          $ref: '#/components/schemas/Uuid'
        destinationAccountId:
          $ref: '#/components/schemas/Uuid'
        amountSent:
          $ref: '#/components/schemas/PositiveMoney'
        amountReceived:
          $ref: '#/components/schemas/PositiveMoney'
        fee:
          $ref: '#/components/schemas/NonNegativeMoney'
        originalTransactionId:
          $ref: '#/components/schemas/Uuid'
        payee:
          type: string
          maxLength: 120
        notes:
          type: string
          maxLength: 1000
        tagIds:
          type: array
          items:
            $ref: '#/components/schemas/Uuid'
          uniqueItems: true
      required:
        - type
        - date
      additionalProperties: false
      description: INCOME/EXPENSE require date, accountId, amount and categories. TRANSFER requires date and source/destination IDs and amount (same currency) or amountSent/amountReceived (cross currency); fee is optional and non-negative. REFUND requires date, accountId, amount and categories, with optional originalTransactionId. Fields not valid for the chosen type are rejected; OPENING_BALANCE and REVERSAL are rejected.
    DraftInput:
      type: object
      properties:
        type:
          $ref: '#/components/schemas/EntryType'
        date:
          $ref: '#/components/schemas/Date'
        accountId:
          $ref: '#/components/schemas/Uuid'
        amount:
          $ref: '#/components/schemas/PositiveMoney'
        categories:
          type: array
          items:
            $ref: '#/components/schemas/CategoryLine'
          minItems: 1
          description: Unique categoryIds; positive amounts summing exactly to amount.
        sourceAccountId:
          $ref: '#/components/schemas/Uuid'
        destinationAccountId:
          $ref: '#/components/schemas/Uuid'
        amountSent:
          $ref: '#/components/schemas/PositiveMoney'
        amountReceived:
          $ref: '#/components/schemas/PositiveMoney'
        fee:
          $ref: '#/components/schemas/NonNegativeMoney'
        originalTransactionId:
          $ref: '#/components/schemas/Uuid'
        payee:
          type: string
          maxLength: 120
        notes:
          type: string
          maxLength: 1000
        tagIds:
          type: array
          items:
            $ref: '#/components/schemas/Uuid'
          uniqueItems: true
      additionalProperties: false
      description: Incomplete EntryInput. The same field constraints apply to present fields; unknown fields and invalid formats are rejected immediately. Payload must be at most 16 KB.
    Draft:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        data:
          $ref: '#/components/schemas/DraftInput'
          description: Canonical payload, at most 16 KB.
        createdAt:
          $ref: '#/components/schemas/Timestamp'
        updatedAt:
          $ref: '#/components/schemas/Timestamp'
        expiresAt:
          $ref: '#/components/schemas/Timestamp'
          description: updatedAt + 90 days. Expired drafts are absent on every read/write and never listed.
      required:
        - id
        - data
        - createdAt
        - updatedAt
        - expiresAt
    DraftList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/Draft'
        nextCursor:
          anyOf:
            - type: string
            - type: 'null'
          description: Opaque cursor for (updated_at DESC, id DESC); null at the end.
      required:
        - items
        - nextCursor
    Posting:
      type: object
      properties:
        amount:
          $ref: '#/components/schemas/Money'
        currency:
          $ref: '#/components/schemas/Currency'
        accountId:
          $ref: '#/components/schemas/Uuid'
        categoryId:
          $ref: '#/components/schemas/Uuid'
        system:
          type: string
          enum:
            - OPENING_EQUITY
            - FX_CLEARING
      required:
        - amount
        - currency
    Fx:
      type: object
      properties:
        rate:
          $ref: '#/components/schemas/RateValue'
        rateDate:
          $ref: '#/components/schemas/Date'
        source:
          type: string
      required:
        - rate
        - rateDate
        - source
    CorrectionRef:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        role:
          $ref: '#/components/schemas/CorrectionRole'
      required:
        - id
        - role
    Transaction:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        type:
          $ref: '#/components/schemas/TxnType'
        date:
          $ref: '#/components/schemas/Date'
        postedAt:
          $ref: '#/components/schemas/Timestamp'
        postings:
          type: array
          items:
            $ref: '#/components/schemas/Posting'
        payee:
          anyOf:
            - type: string
            - type: 'null'
        notes:
          anyOf:
            - type: string
            - type: 'null'
        tagIds:
          type: array
          items:
            $ref: '#/components/schemas/Uuid'
        fx:
          anyOf:
            - $ref: '#/components/schemas/Fx'
            - type: 'null'
        originalTransactionId:
          anyOf:
            - $ref: '#/components/schemas/Uuid'
            - type: 'null'
        reversedById:
          anyOf:
            - $ref: '#/components/schemas/Uuid'
            - type: 'null'
        correction:
          anyOf:
            - $ref: '#/components/schemas/CorrectionRef'
            - type: 'null'
        warnings:
          type: array
          items:
            $ref: '#/components/schemas/WarningCode'
      required:
        - id
        - type
        - date
        - postedAt
        - postings
        - payee
        - notes
        - tagIds
        - fx
        - originalTransactionId
        - reversedById
        - correction
        - warnings
    TransactionList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/Transaction'
        nextCursor:
          anyOf:
            - type: string
            - type: 'null'
      required:
        - items
        - nextCursor
    CorrectionRequest:
      type: object
      properties:
        replacement:
          $ref: '#/components/schemas/EntryInput'
      required:
        - replacement
      additionalProperties: false
    CorrectionResult:
      type: object
      properties:
        correctionId:
          $ref: '#/components/schemas/Uuid'
        reversal:
          $ref: '#/components/schemas/Transaction'
        replacement:
          $ref: '#/components/schemas/Transaction'
      required:
        - correctionId
        - reversal
        - replacement
    BudgetCreate:
      type: object
      properties:
        month:
          $ref: '#/components/schemas/Date'
        categoryId:
          anyOf:
            - $ref: '#/components/schemas/Uuid'
            - type: 'null'
        limit:
          $ref: '#/components/schemas/PositiveMoney'
        currency:
          $ref: '#/components/schemas/Currency'
      required:
        - month
        - categoryId
        - limit
      additionalProperties: false
    BudgetUpdate:
      type: object
      properties:
        limit:
          $ref: '#/components/schemas/PositiveMoney'
        currency:
          $ref: '#/components/schemas/Currency'
      additionalProperties: false
    Budget:
      type: object
      properties:
        id:
          $ref: '#/components/schemas/Uuid'
        month:
          $ref: '#/components/schemas/Date'
        categoryId:
          anyOf:
            - $ref: '#/components/schemas/Uuid'
            - type: 'null'
        limit:
          $ref: '#/components/schemas/PositiveMoney'
        currency:
          $ref: '#/components/schemas/Currency'
        limitConversion:
          anyOf:
            - $ref: '#/components/schemas/Valuation'
            - type: 'null'
        spent:
          $ref: '#/components/schemas/Money'
        percentUsed:
          type: string
          pattern: ^[0-9]+(\.[0-9]{1,2})?$
          description: Decimal percentage rounded half-up to at most 2 decimal places, e.g. "83.33".
        state:
          $ref: '#/components/schemas/BudgetState'
        uncovered:
          type: array
          items:
            $ref: '#/components/schemas/UncoveredAmount'
        ratesUsed:
          type: array
          items:
            $ref: '#/components/schemas/Rate'
      required:
        - id
        - month
        - categoryId
        - limit
        - currency
        - limitConversion
        - spent
        - percentUsed
        - state
        - uncovered
        - ratesUsed
    BudgetList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/Budget'
      required:
        - items
    UncoveredAmount:
      type: object
      properties:
        currency:
          $ref: '#/components/schemas/Currency'
        amount:
          $ref: '#/components/schemas/Money'
      required:
        - currency
        - amount
    RateCreate:
      type: object
      properties:
        base:
          $ref: '#/components/schemas/Currency'
        quote:
          $ref: '#/components/schemas/Currency'
        date:
          $ref: '#/components/schemas/Date'
        rate:
          $ref: '#/components/schemas/RateValue'
      required:
        - base
        - quote
        - date
        - rate
      additionalProperties: false
    Rate:
      type: object
      properties:
        id:
          type: string
          pattern: ^[1-9][0-9]*$
          description: Positive numeric string.
        base:
          $ref: '#/components/schemas/Currency'
        quote:
          $ref: '#/components/schemas/Currency'
        date:
          $ref: '#/components/schemas/Date'
        rate:
          $ref: '#/components/schemas/RateValue'
        source:
          type: string
          description: '"MANUAL" or provider source.'
      required:
        - id
        - base
        - quote
        - date
        - rate
        - source
    RateList:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/Rate'
      required:
        - items
    Total:
      type: object
      properties:
        amount:
          anyOf:
            - $ref: '#/components/schemas/Money'
            - type: 'null'
        currency:
          $ref: '#/components/schemas/Currency'
        uncovered:
          type: array
          items:
            $ref: '#/components/schemas/UncoveredAmount'
      required:
        - amount
        - currency
        - uncovered
    Dashboard:
      type: object
      properties:
        accounts:
          type: array
          items:
            $ref: '#/components/schemas/Account'
        netWorth:
          $ref: '#/components/schemas/Total'
        exchangeDifference:
          $ref: '#/components/schemas/Total'
        income:
          $ref: '#/components/schemas/Total'
        expenses:
          $ref: '#/components/schemas/Total'
        netCashFlow:
          $ref: '#/components/schemas/Total'
        spendingByCategory:
          type: array
          items:
            $ref: '#/components/schemas/CategoryTotal'
        recent:
          type: array
          items:
            $ref: '#/components/schemas/Transaction'
        budgets:
          type: array
          items:
            $ref: '#/components/schemas/Budget'
        ratesUsed:
          type: array
          items:
            $ref: '#/components/schemas/Rate'
      required:
        - accounts
        - netWorth
        - exchangeDifference
        - income
        - expenses
        - netCashFlow
        - spendingByCategory
        - recent
        - budgets
        - ratesUsed
    CategoryTotal:
      type: object
      properties:
        categoryId:
          $ref: '#/components/schemas/Uuid'
        total:
          $ref: '#/components/schemas/Total'
      required:
        - categoryId
        - total
    Period:
      type: object
      properties:
        from:
          $ref: '#/components/schemas/Date'
        to:
          $ref: '#/components/schemas/Date'
        income:
          $ref: '#/components/schemas/Total'
        expenses:
          $ref: '#/components/schemas/Total'
        netCashFlow:
          $ref: '#/components/schemas/Total'
      required:
        - from
        - to
        - income
        - expenses
        - netCashFlow
    IncomeExpenseReport:
      type: object
      properties:
        periods:
          type: array
          items:
            $ref: '#/components/schemas/Period'
        ratesUsed:
          type: array
          items:
            $ref: '#/components/schemas/Rate'
      required:
        - periods
        - ratesUsed
    CategoryReport:
      type: object
      properties:
        items:
          type: array
          items:
            $ref: '#/components/schemas/CategoryTotal'
        ratesUsed:
          type: array
          items:
            $ref: '#/components/schemas/Rate'
      required:
        - items
        - ratesUsed
    BalancePoint:
      type: object
      properties:
        date:
          $ref: '#/components/schemas/Date'
        netWorth:
          $ref: '#/components/schemas/Total'
        exchangeDifference:
          $ref: '#/components/schemas/Total'
      required:
        - date
        - netWorth
        - exchangeDifference
    BalanceReport:
      type: object
      properties:
        points:
          type: array
          items:
            $ref: '#/components/schemas/BalancePoint'
        ratesUsed:
          type: array
          items:
            $ref: '#/components/schemas/Rate'
      required:
        - points
        - ratesUsed
    PositiveMoney:
      type: string
      pattern: ^(?!(?:0+(?:\.0+)?)$)(?:0|[1-9][0-9]{0,14})(?:\.[0-9]+)?$
      description: Positive decimal money string; same currency-scale and bound rules as Money.
    NonNegativeMoney:
      type: string
      pattern: ^(?:0|[1-9][0-9]{0,14})(?:\.[0-9]+)?$
      description: Zero or positive decimal money string; same currency-scale and bound rules as Money.
    RateValue:
      type: string
      pattern: ^(?!(?:0+(?:\.0+)?)$)(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,10})?$
      description: Positive exchange rate with at most 10 fractional digits and the same integer bound as Money.
    EntryType:
      type: string
      enum:
        - INCOME
        - EXPENSE
        - TRANSFER
        - REFUND
    DeviceResetStatus:
      type: string
      enum:
        - PENDING
        - COMPLETED
        - CANCELLED
        - EXPIRED
    CorrectionRole:
      type: string
      enum:
        - REVERSAL
        - REPLACEMENT
    ExportFormat:
      type: string
      enum:
        - json
        - csv
    WarningCode:
      type: string
      enum:
        - NEGATIVE_BALANCE
        - CARD_OVERPAID
        - OVER_CREDIT_LIMIT
    ErrorCode:
      type: string
      enum:
        - MALFORMED_REQUEST
        - INVALID_CURSOR
        - IDEMPOTENCY_KEY_REQUIRED
        - INVALID_IDEMPOTENCY_KEY
        - UNAUTHENTICATED
        - INVALID_CREDENTIALS
        - ORIGIN_REJECTED
        - CSRF_INVALID
        - REAUTH_REQUIRED
        - RESET_CANCEL_DENIED
        - DEVICE_MISMATCH
        - NOT_FOUND
        - RATE_NOT_FOUND
        - IDEMPOTENCY_KEY_REUSED
        - USERNAME_TAKEN
        - NAME_TAKEN
        - ALREADY_REVERSED
        - LINKED_REFUNDS_EXIST
        - BUDGET_EXISTS
        - OPENING_BALANCE_EXISTS
        - ACCOUNT_NOT_EMPTY
        - ACCOUNT_ARCHIVED
        - CATEGORY_ARCHIVED
        - TAG_ARCHIVED
        - RESOURCE_IN_USE
        - RESET_NOT_READY
        - RESET_EXPIRED
        - RESET_NOT_PENDING
        - RESET_ALREADY_PENDING
        - BUILT_IN_CATEGORY
        - CATEGORY_IN_USE
        - CATEGORY_HAS_ACTIVE_CHILDREN
        - CATEGORY_PARENT_ARCHIVED
        - DELETION_GRACE_ENDED
        - DELETION_STATE_CONFLICT
        - PURCHASE_REVERSED
        - INVALID_STATE_TRANSITION
        - IMMUTABLE_RECORD
        - RATE_EXISTS
        - PAYLOAD_TOO_LARGE
        - UNSUPPORTED_MEDIA_TYPE
        - VALIDATION_FAILED
        - DATE_OUT_OF_RANGE
        - REFUND_EXCEEDS_REMAINING
        - REFUND_BEFORE_PURCHASE
        - CURRENCY_MISMATCH
        - CATEGORY_KIND_MISMATCH
        - CATEGORY_CYCLE
        - REFUND_ORIGINAL_INVALID
        - REVERSAL_ORIGINAL_INVALID
        - CORRECTION_ORIGINAL_INVALID
        - CORRECTION_TYPE_MISMATCH
        - PROFILE_SUSPENDED
        - RATE_LIMITED
        - INTERNAL_ERROR
        - SERVICE_UNAVAILABLE
    RecoveryCode:
      type: string
      pattern: ^[A-Za-z2-7]{26}$
      description: 26-character case-insensitive Base32 recovery code.
    PrivacyRequestAccepted:
      type: object
      properties:
        accepted:
          type: boolean
          const: true
      required:
        - accepted
  headers:
    XRequestId:
      description: UUID request identifier; matches error.requestId when an error body is returned.
      schema:
        type: string
        format: uuid
    NoStore:
      description: Private API responses are never cached.
      schema:
        type: string
        enum:
          - no-store
    IdempotencyReplayed:
      description: Present with value "true" when a stored 2xx or business 4xx response is replayed for a repeated Idempotency-Key.
      schema:
        type: string
        enum:
          - 'true'
    RetryAfter:
      description: Remaining wait in whole seconds.
      schema:
        type: integer
        minimum: 0
    SetCookie:
      description: Sets or clears a __Host-seer_session or __Host-seer_device cookie (Secure; HttpOnly; SameSite=Lax; Path=/). Clearing sends an expired cookie. Multiple cookies may be sent as separate Set-Cookie headers.
      schema:
        type: string
    ContentDisposition:
      description: Attachment for the user data export.
      schema:
        type: string
      example: attachment; filename="seer-export.json"
```
