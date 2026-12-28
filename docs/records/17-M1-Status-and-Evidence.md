# Seer — M1 Status and Evidence Register

**Date:** 28 December 2026 · **Baseline:** V0.2 · **Status:** **M1 complete and signed off** — engineering evidence is local (actual runs on this machine) and **automated**: CI run `52323967449` on `origin/main` at `5dc9fe8` passed all six jobs, including the first real run of the `api-integration` job, with every fact verified from the run logs. Deferrals in §5 remain visible and do not gate sign-off.

This record maps each M1 item in `docs/planning/06-Implementation-Plan.md` to its state and evidence. M1 was built by parallel agent lanes (platform prep → crypto library ∥ platform kernel → identity endpoints → independent verification → fix), each lane committed separately on `main` with SSH-signed, unattributed commits. An independent verification pass audited every checklist row against the code and test bodies, found one blocking defect (fixed and re-verified), and ruled on all grey-zone decisions; those rulings are recorded in §4–§5.

## 1. Commits on `main` (local, ahead of `origin/main` at `2764083`)

| Commit | Purpose | Signature |
|---|---|---|
| `c0ab8fa` | M1 runtime dependencies (`@node-rs/argon2@2.2.2`, `pg@8.23.1`) and typed config | SSH signed — verified |
| `fdcebff` | Disposable PostgreSQL 16 integration harness + `api-integration` CI job | SSH signed — verified |
| `485702e` | Argon2id service, password/username policy, recovery-code and token crypto | SSH signed — verified |
| `8684124` | Role-scoped database access and audit writer (rebased from lane branch `m1-kernel`) | SSH signed — verified |
| `c277f55` | Error envelope, origin guard, security headers and body limits (rebased) | SSH signed — verified |
| `00b49a9` | Auth rate-limit counters and sign-in attempt buckets (rebased) | SSH signed — verified |
| `27da60a` | Identity API, legal-version config and platform kernel wiring | SSH signed — verified |
| `70642cd` | Unit tests for identity validation, services and guards | SSH signed — verified |
| `6a95fe1` | M1 identity integration suite | SSH signed — verified |
| `f7de998` | Fix: verify credentials before suspended-profile 423 on sign-in (verification-found defect) | SSH signed — verified |
| `16cb491` | Tests: suspended sign-in ordering + endpoint-level sign-in address limit | SSH signed — verified |
| `d6d0ef7` | Docs: CSP report-only and legal-version env vars in `.env.example` | SSH signed — verified |

All 12 commits verified `Good "git"` signature (ED25519) by an independent pass; linear history, no merge commits.

## 2. M1 evidence register

| M1 item (`docs/planning/06-Implementation-Plan.md`) | Status | Evidence kind | Evidence |
|---|---|---|---|
| Users/settings behaviour at signup (unique lowercase username, 18+ affirmation timestamp, stored terms/privacy versions, no email/phone, LKR/UTC defaults, 15 built-in categories in the same transaction) | **Done** | local | `apps/api/src/auth/auth.service.ts` single `app_auth` transaction: user insert + `seed_builtin_categories` + 10 recovery codes + session + audit; duplicate username → 409 `USERNAME_TAKEN` via `users_username_lower_key` mapper. Integration: `identity-auth.integration.spec.ts` (signup happy path, DB columns, 15 categories, defaults, case-insensitive duplicate) |
| NFC usernames/passwords; username pattern; 15–64 code points; D1 built-in common-password list; username containment; 422; never logged/echoed | **Done** | local | `src/crypto/password-policy.ts` (67-entry built-in list, exact match only), `username-policy.ts` (pattern + 16 reserved words from the schema CHECK — recorded decision), NFC on hash+verify. Unit + integration coverage incl. astral code points, NFD inputs, no-echo assertions |
| Argon2id v0x13, 64 MiB/3/1 defaults, concurrency cap 2, 100 ms permit wait → 429 + `Retry-After` | **Done (host benchmark deferred — §5)** | local | `src/crypto/argon2.ts` + `semaphore.ts`; `HashPermitExceededError` → 429 `RATE_LIMITED` `Retry-After: 1`; contention integration test (one 200, one 429). Local data point: **99.4 ms** per hash at 64 MiB/3/1 on this Mac (dev machine, not the target host). Test suites run reduced params 8192/2/1 |
| `sign_in_attempt_buckets`: shared known/unknown, HMAC keys, delay `min(2^(n-4), 900)` s ±20% jitter, reset on success/30 min, no increment during delay, 429 + `Retry-After` | **Done** | local | `src/ratelimit/sign-in-buckets.ts`; jitter deterministic via domain-separated HMAC (recorded decision). Unit + integration: 5th failure 1.6–2.4 s, cap 900±20%, case-shared bucket, reset semantics, `auth.signin.delayed` audit |
| Address limits: sign-up 5/h + 20/day; sign-in 30/min + 300/h; blocked requests do not increment | **Done (300/h endpoint exhaustion + trusted-proxy normalization deferred — §5)** | local | `src/ratelimit/rate-limits.ts` + counter service; endpoint-level test: 30 attempts → 401, 31st/32nd → 429 with integer `Retry-After`, minute count stays 30, 0 audit rows for blocked requests. 300/h covered at service level (endpoint exhaustion impractical: the 30/min block outlives the window) |
| Sessions: 32-byte token, SHA-256 only, 7-day idle + 30-day absolute, new session on sign-in, in-place rotation preserving `created_at`, `__Host-` cookies, `csrf_token_hash`, `reauthenticated_at` | **Done (cookie Max-Age decision — §4)** | local | `src/crypto/session-tokens.ts`, `src/common/cookies.ts`, `src/auth/session.service.ts`; idle slides as `LEAST(now + 7d, absolute_expires_at)` on each resolution; lazy expiry on read for revoked/idle/absolute (SQL-fixtured tests); rotation in place asserted by same row id + `created_at` |
| CSRF: HMAC-SHA-256(serverKey, sessionToken) derived, SHA-256 of derived stored, `GET /session` returns it, constant-time `X-CSRF-Token`, Origin on all unsafe requests incl. pre-auth | **Done** | local | `src/crypto/session-tokens.ts` (`timingSafeEqual`), `src/common/middleware.ts` Origin guard before controllers, no Referer fallback; integration: missing/wrong CSRF → 403, foreign/missing Origin → 403 with no side effects on public and authenticated routes |
| Role boundaries: identity routes under `app_auth`; user ID never from the request | **Done** | local | All identity paths via `withAuthTx` (`app_auth`); `withUserTx` unused in M1 (financial routes arrive in M2+); user ID only from the session row or insert `RETURNING`. M0-lane role/RLS isolation integration tests re-run green |
| Browser headers: exact CSP, HSTS, nosniff, no-referrer, Permissions-Policy, COOP/CORP, report-only first | **Done (report-only default — §4; web HTML host + `report-uri` with M3)** | local | `src/common/security-headers.ts`: exact checklist CSP string, `Permissions-Policy` per architecture §7.2, `Cache-Control: no-store`, `X-Request-Id` on every response incl. errors; `CSP_REPORT_ONLY=true` default (env-documented) |
| Recovery codes: 10 × 16 random bytes, 26 Base32 chars shown once, peppered HMAC stored, immediate password reset on use, full rotation after use/password change, 30 failures/address/24 h + 1 h block, no per-username block, keyed failure hashes, dummy verification, generic responses | **Done** | local | `src/crypto/recovery-codes.ts`, `src/auth/auth.service.ts`, `src/ratelimit/recovery-attempts.ts`; unknown username → constant-work dummy verification, identical body/timing (median delta 0.08 ms); reuse → 401; block test proves 30 attempts/30 audits; D2 (no username block) proven cross-address. Malformed code → 422 before lookup for all usernames (recorded decision) |
| Reauth / password change / recovery-code regeneration: limits 5/session/15 min + 20/address/h; rotate session, revoke other sessions + devices, revoke+reissue codes, audit | **Done (regen scope follows the contract — §4)** | local | `src/auth/session.service.ts` wiring per endpoint; password change refreshes the reauth window (contract §3 "successful password confirmation"); rotation + revocation scope + code reissue + audit asserted in integration |
| List and revoke sessions and trusted devices (creation in M6) | **Done** | local | `GET/DELETE /sessions`, `GET/DELETE /trusted-devices`: owned-only, foreign → 404, cookie cleared when current, `auth.session.revoke` / `auth.trusted_device.revoke` audits; empty device list for a new account |
| Audit events for all Identity actions in the coverage matrix: outcome, request ID, keyed address hash, allow-listed metadata; success commits with the change; failed auth best-effort | **Done** | local | All §7.6 identity actions emitted; metadata allow-list enforced in code **and** by DB trigger; rollback proof (audit failure rolls the change back); best-effort proven by `REVOKE INSERT` during a live 401 flow. No row for reauth success or suspended sign-in — no catalogue key exists (recorded decision) |
| Tests: timing/response equivalence known vs unknown; 429 + `Retry-After`; header/cookie/CSRF; cross-user; no secret in logs | **Done (browser-level E2E deferred — §5)** | local | Sign-in equivalence: byte-identical bodies, median timing delta **0.18 ms**; recovery **0.08 ms** (3–4 samples — smoke-grade, hardening recorded §5). Log-capture test across signup/signin/reauth/password-change/recovery asserts no password/code/token/CSRF in stdout/stderr |

**Defect found and fixed during verification (recorded for honesty):** the first implementation returned 423 `PROFILE_SUSPENDED` before credential verification on suspended profiles — an account-existence oracle and timing-path split. Found by the independent verification pass, fixed in `f7de998` (verify first; 423 only after valid credentials; bucket success on valid credentials), tests corrected in `16cb491`, re-verified independently.

## 3. Local verification runs (28 December 2026, actual runs)

- `npm run lint`, `npm run typecheck`, `npm run build`: green (root + api/web/worker/db).
- `npm test`: API 21 suites / **208** tests; web 2; worker 2; db 2 — all green.
- `npm run test:integration --workspace @seer/api`: **6 suites / 51 tests** green on a disposable `postgres:16` container (migrations + 5 runtime roles provisioned per run; container removed on exit, failure path included).
- `bash schema/tests/run-pg16-docker.sh all`: schema suite **187/187**, concurrency **16/16** (M0 lane unaffected).
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities.
- Enumeration timing (reduced Argon2 test params): sign-in known vs unknown median delta 0.18 ms; recovery 0.08 ms.

## CI evidence (automated, `origin/main`)

Push `2764083..5dc9fe8` (13 commits, one push event) triggered exactly **one** CI run — `52323967449` (<https://github.com/Hirushikanth/Seer/actions/runs/52323967449>, push, `main`, headSha `5dc9fe8…`, 58 s, conclusion `success`). Per-job conclusions verified from the run logs:

| Job | Conclusion | Key log evidence |
|---|---|---|
| `static` (34s) | success | lint/typecheck/build green; API Jest `21 passed, 21 total` / `208 passed, 208 total`; web 2; worker 2; db node:test 2 pass / 0 fail |
| `schema-suite` (26s) | success | `RESULT passed=187 failed=0` |
| `concurrency-suite` (31s) | success | `RESULT passed=16 failed=0` |
| `migrations` (47s) | success | 4 migrations applied; `SCHEMA VERIFY OK` (27 tables, 24 forced RLS, 21 policies, 17 triggers, 20 functions, 5 roles); `SCHEMA PARITY OK`; 5 login roles provisioned, own-`SET ROLE` only; negative migrate `P3005` |
| `scans` (47s) | success | `found 0 vulnerabilities` (production, root + schema); full audit gate exit 0 (18 moderate dev-only, known); OSV-Scanner `No issues found` (899 + 15 packages); gitleaks `no leaks found` (19 commits + tree); Semgrep `0 findings` on 104 targets |
| `api-integration` (51s, **first real CI run**) | success | fresh `postgres:16` service (pinned digest); 4 migrations applied; 5 roles provisioned; `Test Suites: 6 passed, 6 total` / `Tests: 51 passed, 51 total` |

CI conservation: one run per push event (not per commit); no `workflow_dispatch`, re-runs or job reruns. Non-blocking log observations: benign setup-node cache-save races between parallel jobs; the known dev-only `glob`/`minimatch` moderates (expiry 2027-03-31, unchanged from M0); `osv-scanner.toml` `ignoreUntil` deprecation warning (rename to `effectiveUntil` at next touch); Prisma 8.0.1 availability notice (stay pinned).

## 4. Recorded decisions (implementation-level, within the accepted V0.2 planning baseline; no ADR required)

1. **Reserved usernames** (16 words) taken from the schema CHECK so the API returns 422 before a DB failure; the planning docs did not enumerate the list.
2. **Recovery codes: exactly 10** (contract DTOs override the plan's "about 10"). Malformed codes → 422 before username lookup (no oracle); well-formed wrong codes → generic 401.
3. **Rate-limit counters are consumed before body validation** (malformed requests burn quota). Compliant with §6 ("a blocked request does not increment its counter" — these are not blocked); anti-abuse choice. Not stated in the contract.
4. **Session cookie `Max-Age` fixed at 7 days** (not refreshed on sliding activity); server-side idle slides to at most the 30-day absolute. Rotation endpoints re-issue the cookie. Practical effect: browsers re-authenticate weekly; acceptable for M1, revisit with the web app (M3).
5. **Sign-in delay jitter is deterministic** — derived from a domain-separated HMAC of the bucket key + attempt count, so re-derivation is stable and within ±20%.
6. **No audit row for successful reauth or suspended sign-in** — the seeded catalogue has no such actions (verified against `audit_event_types` and the §7.6 matrix); the composite FK would reject unregistered pairs.
7. **Valid credentials on a suspended profile reset the failure bucket** before the 423 — the bucket tracks credential failures, and the 423 already reveals credential validity per the contract.
8. **Password change refreshes the reauth window** (a successful password confirmation); the contract states the pattern for recovery-code regeneration and does not forbid it here.
9. **Recovery-code regeneration does not rotate the session or revoke devices** — the plan's M1 bullet reads broader than the accepted contract §7, which prescribes rotation only for reauth and password change; the code follows the contract. Plan wording discrepancy noted for the next baseline revision.
10. **Legal versions served from API config** (`TERMS_VERSION` / `PRIVACY_NOTICE_VERSION`, default `0.1-draft`): there is no DB table for current versions; users store the accepted versions at signup and must match exactly (422 otherwise).
11. **CSP ships report-only first** (`CSP_REPORT_ONLY=true` default) per the M1 plan; enforcement before launch. `report-uri` arrives with the web app (M3).
12. **`src/db/database-config.ts` vs `src/config` split** — disjoint env-var sets, both fail-fast; structural duplication only, accepted for M1.

## 5. Deferrals (visible, with owner and target)

| Deferral | Owner | Target |
|---|---|---|
| Argon2id benchmark on the target host (open gate #5 in the plan; 64 MiB/3/1 is the starting point; local Mac data point 99.4 ms) | Owner (hosting deferred until the MVP works, per owner decision 28 Dec 2026) | When hosting is provisioned (pre-M7) |
| Trusted-proxy client-IP normalization for address rate limits (contract §6; currently `socket.remoteAddress` — correct for direct/local use only) | Orchestrator/owner | Deployment preparation (M7), before any proxy/TLS termination |
| Published terms and privacy-notice versions replacing `0.1-draft` placeholders | Owner + legal review (M0 open gate #4) | Before launch (M7) |
| Browser-level E2E for headers/cookies/CSRF (owner decision this session; API-level coverage exists) | Owner decision recorded 28 Dec 2026 | M7 security review |
| Test hardening: higher-sample timing-equivalence assertions; 300/hour endpoint exhaustion | Engineering backlog | M2+ test passes |
| CSP `report-uri` and web HTML host headers | — | M3 (web app) |

## 6. Anomalies / deviations to remember

- Lane merge used a detached-HEAD rebase because the `m1-kernel` branch was checked out in a (since removed) worktree; the original lane branch was deleted after its rebased commits landed on `main`. History is linear; every commit re-verified signed.
- The verification pass initially returned NOT READY on the suspended-signin ordering defect (§2); the fix and its re-verification are part of this milestone, not a follow-up.
- Two deliberate `SeerExceptionFilter` ERROR log lines appear in unit output from error-path specs; they log only `requestId`/class/SQLSTATE.
- Integration speed (~3 s) relies on reduced Argon2 params in the test app; production defaults are asserted separately.
- `db/migrations`, `schema/`, `.github` triggers, `apps/web`, `apps/worker` untouched by M1; diff vs `origin/main` is `apps/api/**`, `.env.example`, `.github/workflows/ci.yml` (new job only) and lockfile entries for the three new dependencies.
- Effort note for re-estimation: M1 was estimated 9–12 focused dev-days; it was executed on 28 December 2026 in one session using parallel agent lanes. Calendar/effort re-estimation stays scheduled for after M2 per the plan.

## 7. Sign-off

1. ~~Push `main` to `origin` and verify CI green~~ — **done**: push `2764083..5dc9fe8` on 28 December 2026 (owner-approved gate); CI run `52323967449` green on all six jobs, verified from logs (§ CI evidence).
2. No other blockers; §5 deferrals do not gate M1. **M1 is complete; M2 (Ledger core) may begin.**
3. This register's CI-evidence update is committed locally and intentionally left unpushed so it rides with the first M2 push (a docs-only push would trigger a full CI run — conserved per the owner's CI rule).
