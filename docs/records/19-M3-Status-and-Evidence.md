# Seer — M3 Status and Evidence Register

**Date:** 29 December 2026 · **Baseline:** V0.2 · **Status:** **M3 complete and signed off** — engineering evidence is local (actual runs on this machine) and **automated**: CI run `52350788914` on `origin/main` at `975ca2d` passed all six jobs, after a first run (`52349594634`) failed the `scans` job on a fake test fixture that gitleaks correctly flagged (investigated, classified, fixed and re-verified — § CI evidence). Deferrals in §5 remain visible and do not gate sign-off.

M3 "Daily use" was scoped by the owner to include the auth screens (sign-up/sign-in/recovery with one-time recovery-code display) even though the plan text omits them; UI/E2E testing was satisfied with jsdom + axe-core component/a11y tests (real-browser Playwright E2E deferred to M7, owner decision); new web dependencies allowed only when justified (outcome: `axe-core` dev-only, nothing else).

Build sequence: Phase 1A (API: settings endpoints, pool consolidation + §9.2 timeouts, tag cap, five test hardenings — serial-capable but run in parallel with 1B on disjoint trees) ∥ Phase 1B (web foundation: CSP-configured Vite, CSRF-aware API client with idempotent helpers, session, hash router, format helpers, accessible primitives, app shell, auth screens, placeholders) → merge → four parallel screen lanes (accounts ∥ categories/tags ∥ entry+drafts ∥ history/settings, disjoint screen trees in worktrees) → merge → Phase 3 integration (foundation consolidations the lanes reported: `apiPatchIdempotent`, idempotency-key recovery on `ApiError`, shared `ledger-types.ts`, session `updateUser`; workaround migration; app-level flow tests) → independent verification (fresh skeptic, read-only, 30 decision rulings).

**Orchestration anomaly (resolved):** a machine restart mid-milestone interrupted two workers (W1 accounts, W3 entry/drafts). Both resumed after the restart and self-reconciled with the replacement workers I had dispatched: W1 landed its final test commit concurrently with its confirmation worker (which verified the branch state independently); W3's original and continuation workers converged on the same final tree, each separately verified. The merge worker's preconditions (dirty-tree checks, tip verification, lockfile-unchanged checks) caught nothing amiss; history is linear, all commits signed.

## 1. Commits on `main` (local, ahead of `origin/main` at `2596b88`)

25 commits = the unpushed M2 CI-evidence docs commit + 24 M3 commits. All verified `Good` ED25519 signatures; linear, no merge commits; lane branches rebased then deleted after merge; worktrees removed.

| Commit | Purpose | Phase |
|---|---|---|
| `bcbcea2` | M2 CI evidence and sign-off close (M2 record; intentionally held for this push) | M2 |
| `1f5f8ef` | Database pool consolidation with §9.2 timeouts (refcounted process-wide sharing, 10/4/2 pools, statement 5s/lock 1s/idle-in-tx 10s, transaction-local re-application) | 1A |
| `bfac8eb` | Entry tag cap (20, `TOO_MANY_ITEMS`) keeping idempotent responses under 16 KB | 1A |
| `66e4365` | Profile settings endpoints (GET/PATCH /settings, column-limited grant, suspended 423) | 1A |
| `8fd23ef` | Test hardenings: replay-doesn't-consume-usage, ledger-route CSRF 403, burst>0, real-route cross-user checks, M1 sign-in flake timeout fix | 1A |
| `fb50dda` | Web CSP headers, formatting helpers, validation rules | 1B |
| `9f67c1e`→`ef856ee` | Web API client, session provider, hash router; accessible form primitives, dialog | 1B |
| `2faf0e5` | Web app shell, auth flows, daily-use route placeholders | 1B |
| `5363c11`,`83bc4cf`,`83cce0d` | Accounts screen: list/warnings/card UX, forms, lifecycle dialogs, opening balance; tests | W1 |
| `1204f1a`→`b6e5160` (rebased `6ab5509`) | Categories screen (hierarchy, lifecycle) + tags screen (used-state guards); tests | W2 |
| `3810cf5`→`54a6989` (rebased `af414c4`) | Entry payload/validation/decimal helpers; entry screen (all types + correction mode); drafts screen; tests | W3 |
| `6a17137`,`3aeff8c` (rebased `bfbddc5`) | History search screen (filters, cursor pagination, reversal actions) + settings screen; tests | W4 |
| `8fd2b59` | Foundation consolidation: shared `ledger-types.ts`, `apiPatchIdempotent`, ApiError key attachment, `updateUser`; lane migration; reportingValue dedupe; copy fixes | 3 |
| `a57584f` | App route smoke tests with mocked API data | 3 |
| `93750eb` | Cross-screen app flow tests (history→correct/refund, draft→post, theme) | 3 |

Diff scope vs `origin/main`: `apps/api/**` (44 files), `apps/web/**` (113), root `package-lock.json` (axe-core dev-dep), the M2 docs commit. Schema, migrations, CI workflow, worker untouched.

## 2. M3 evidence register (plan rows; all graded by independent verification from code + test bodies)

| M3 item | Status | Evidence highlights |
|---|---|---|
| Accounts UI/API (create/edit/list/archive-at-zero/unarchive/delete-never-posted; negative warnings; card UX: amount owed, optional credit limit, available credit only with limit, due-day reminder only when set, over-limit + clamped due day, positive-card warning) | **Done** | `screens/accounts/**` + `ledger-accounts.integration.spec.ts`; web tests assert card facts, warning alerts, exact payloads, 409 refusals, `?id=` detail, reportingValue same-currency dedupe |
| Categories UI/API (15 built-ins read-only with `systemKey`; custom + subcategories same-kind parent; cycle prevention; archive children first; archived read-only for budgets/new entries, usable for linked refunds/reversals) | **Done** | `screens/categories/**`; tests: built-ins actionless, kind-change 409 reachable, descendant exclusion, children-first 409, unarchive-under-archived-parent 409 |
| Tags UI/API (create, rename unused, archive, delete unused; archived cannot attach) | **Done** | `screens/tags/**`; used-state disables rename/delete with accessible explanations; archived tags filtered from entry pickers but retained-with-label when prefilled |
| Entry screens (income, expense splits, transfer with auto-filled editable fee "affects new transactions only", refund linked/unlinked, correction changing date/account/category/amount/payee/notes/tags) | **Done** | `screens/entry/**`; exact deep-equal payloads per type; fee default from source bank's `withdrawalFee` with explicit `"0"` waiver; cross-currency derived rate (BigInt string math); refund caps; correction banner/prefill/success panel; `?correct=` / `?type=refund&original=` params |
| Drafts (save/restore every field, edit/discard, post atomically, quick post, 90-day expiry from updatedAt shown, expired treated as gone) | **Done** | `screens/drafts/**`; round-trip test restores every field incl. cross-currency transfers and linked refunds; expiry badge; 404 = gone; stale-draft 4xx keeps the draft |
| History screen (all filters, cursor pagination newest-first, both effective and posting dates for reversals) | **Done** | `screens/history/**`; all 10 contract filters AND-combined; cursor stack with `INVALID_CURSOR` reset; reversal rows show both dates; row actions link to correction/linked-refund modes and reverse with confirm dialog |
| Settings (reporting currency, time zone, date/number formats, theme, default account; suspended 423) | **Done** | API `settings/**` + `screens/settings/**`; diff-based partial PATCH; theme applies immediately with persisted-revert on unmount; suspended 423 before controller (API) + read-only/screen-level (app renders suspended notice); column-limited grant proven (42501 on other columns) |
| Free-text safety cues (payee/notes/tags; not a password manager/document store) | **Done** | Entry form cue, tags cue, settings info block, account description hint, README standards |
| Integration/E2E tests + keyboard/screen-reader baseline | **Done (real-browser E2E deferred to M7 per owner decision)** | `App.flows.test.tsx` cross-screen flows; axe genuinely runs (only color-contrast disabled for jsdom); focus traps, tab order, skip link; plan-item clause→test coverage map independently re-verified with 12 spot-checks, all asserting real behavior |
| *Owner-scoped:* auth screens (sign-up 18+/terms, sign-in with 423/429 messaging, recovery reset, one-time codes with acknowledgement gate) | **Done** | `screens/auth/**`; codes never persisted (zero storage-API/console usage in web src) |

**M3 gate** ("Accounts, categories, tags, drafts, entries, corrections and history search work end to end from the UI"): **TRUE on component/app-level evidence under the owner-approved jsdom+axe scope**, with the API itself integration-tested on PG16. Real-browser UI↔API E2E is M7 by design.

## 3. Local verification runs (29 December 2026, independent verifier's own runs)

- `npm run lint`, `npm run typecheck`, `npm run build`: green (all workspaces; web dist inspected — no inline scripts/styles, no eval, no third-party assets).
- `npm test`: API 39 suites / **311**; web 24 files / **326**; worker 2; db 2 — all green.
- `npm run test:integration --workspace @seer/api`: **18 suites / 161 tests** green on a fresh disposable PG16 (incl. the new settings and database-pools suites from 1A).
- `bash schema/tests/run-pg16-docker.sh all`: schema **187/187**, concurrency **16/16** (schema untouched by M3 — confirmed from diff scope).
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities.
- Pool/timeout proof: `SHOW` values 5s/1s/10s on raw connections and after `DISCARD ALL`; 50 ms configured statement timeout kills `pg_sleep` with SQLSTATE 57014 and the connection remains usable.

**CI evidence (automated, `origin/main`) — first run FAILED on a test fixture; fix pending re-run.** Push `2596b88..798af12` (26 commits, one push event) triggered exactly one CI run — `52349594634` (<https://github.com/Hirushikanth/Seer/actions/runs/52349594634>, push, `main`, headSha `798af12…`, 74s, conclusion **failure**). Five of six jobs green from their logs: `static` (API 39 suites/311 tests; **web 24 files/326 tests — the first full web suite in CI**; worker 2; db 2), `schema-suite` 187/187, `concurrency-suite` 16/16, `migrations` (verify + parity + roles + P3005), `api-integration` (18 suites/161 tests incl. the new settings and database-pools suites on the pinned postgres:16). **`scans` failed**: gitleaks v8.30.1 history scan found **4 leaks** (identical tool/config passed at the previous tip, so the cause was in the 26 new commits); the working-tree scan and Semgrep did not run.

**Investigation and fix (local, verified):** all four findings were rule `generic-api-key` on the SAME fake test fixture — the literal `test-idempotency-key-0001` returned by mocked idempotent API helpers in `apps/web/src/screens/categories/categories.test.tsx` (2) and `apps/web/src/screens/tags/tags.test.tsx` (2), introduced in commit `6ab5509`. Classification: TEST FIXTURE (never a real credential; no match in `.env` or history). Fix in `49317dc`: (1) current fixtures rewritten to `test-idempotency-key` (no assertions changed); (2) a narrow `.gitleaks.toml` allowlist entry for the historical literal only — `condition = "AND"`, exact `^test-idempotency-key-0001$` on the secret, scoped to the two spec paths, with justification comment — because the literal persists in already-pushed history and history rewrite is owner-gated. Verified locally with the same pinned gitleaks binary: `detect` clean (65 commits) and `dir` clean on a tracked checkout; full local suites green (39/311, 24/326, 18/161, audit 0). No real credential was found; the only local-only `dir` findings are the untracked gitignored `.env` developer keys CI never sees, deliberately untouched.

Sign-off therefore requires the fix commit `49317dc` pushed and a green re-run recorded here.

**Green re-run (automated):** push `798af12..975ca2d` (2 commits: the fix + this record's failure documentation) triggered exactly one run — `52350788914` (<https://github.com/Hirushikanth/Seer/actions/runs/52350788914>, push, `main`, headSha `975ca2d…`, 1m 21s, conclusion `success`). All six jobs green from their logs: `scans` — gitleaks history `66 commits scanned … no leaks found` AND working-tree `no leaks found` AND Semgrep `Ran 4 rules on 323 files: 0 findings` (all three steps ran this time), npm audit production 0, OSV no issues; `static` — API 39 suites/311, web 24 files/326, worker 2, db 2; `schema-suite` 187/187; `concurrency-suite` 16/16; `migrations` verify/parity/roles/P3005; `api-integration` 18 suites/161 tests on the pinned postgres:16. CI conservation held throughout: one run per push event across both pushes, no re-runs or dispatches.

## 4. Recorded decisions (30 rulings from independent verification; all CONSISTENT unless noted)

**Phase 1A:** (1) Settings PATCH writes no audit row (no catalogue pair exists; composite FK forbids inventing). (2) `defaultAccountId` foreign/missing → 404 inside the `app_user` transaction (atomic rollback of the same request's other changes). (3) Tag cap 20 (`TOO_MANY_ITEMS`); proven to bound stored responses ≤16 KB — contract-doc sync item; residual: split-category lines remain unbounded (non-blocking follow-up, carries M2 decision 7). (4) `{}` → 422 but `{"preferences":{}}` → 200 (minProperties satisfied; merge no-op). (5) PATCH /settings consumes no usage counter (not a financial write). (6) Refcounted process-wide pool sharing: AuthModule's read-only `DatabaseConnection` and the new global `DatabaseModule` resolve to the same per-role pools (10/4/2).

**Phase 1B:** (7) Hash router; deep links preserved through sign-in (minor test gap noted — logic verified by reading, no dedicated end-to-end test). (8) CSP report-only default in dev/preview (Vite's inline React-refresh preamble); `WEB_CSP_REPORT_ONLY=false` enforces. (9) **No `report-uri` — QUESTIONABLE, explicitly amending M1 decision 11**: M1's record promised "report-uri arrives with the web app (M3)", but the accepted contract defines no report endpoint and none may be invented; reporting is console-only under report-only default. **Amendment recorded: enforce CSP before launch (M7); report endpoint remains not-invented pending a contract change.** (10) Text `DateInput` (deterministic keyboard/locale behavior). (11) Fresh idempotency key per submission, reuse on retry (24-byte base64url). (12) Client password checks advisory; obvious-password list stays server-side. (13) Skip link via JS focus (avoids hash-route collision).

**Screen lanes:** (14) Archive enabled at non-zero balance (server 409 authoritative; confirm explains the rule and shows the balance). (15) Asymmetric `withdrawalFee` (create blank→omitted; edit prefilled+required). (16) `includeArchived=true` always fetched; archived in separate labelled sections. (17) Kind editable in the category dialog so `CATEGORY_IN_USE` 409 is reachable. (18) Refund remaining-cap display is advisory — fetch bound **5 pages × 100 = ≤500 refunds** (corrected from the lane's "≤100" claim); server recomputes authoritatively. (19) Query precedence: `?correct=` > `?original=` (implies linked refund) > `?type=` alone (unlinked refund); unknown types default expense. (20) Archived prefilled values stay selectable with `(archived)` labels so server 409s remain reachable. (21) Cursor-stack pagination with `INVALID_CURSOR` reset. (22) Settings diff-based partial PATCH (`defaultAccountId: null` explicit). (23) Theme preview applies immediately, reverts to persisted on unmount (no dedicated unmount-revert test — minor gap). (24) Settings suspended read-only branch is defensive/unreachable through `App` (which renders the suspended notice); server enforces 423 regardless.

**Phase 3:** (25) `ApiError` carries `idempotencyKey` on failure (new instance, all fields preserved; enables retry-with-same-key). (26) `ledger-types.ts` extraction is typing-only. (27) `updateUser` replaces only the user (csrf/device-reset/expiry untouched). (28) Hardcoded `'LKR'`/format fallbacks accepted (reachable only when session is absent). (29) W3's pre-generated explicit-key pattern left as-is (stale comment noting ApiError lacks the key — cleanup note only).

**Scheduling (this session):** the plan's post-M2 effort re-estimation pass was performed and the owner ruled: **keep the plan's original 33–44-week calendar projection; M1/M2 session-cadence actuals are anecdote only; any change requires a deliberate plan-doc edit.**

**Orchestration:** (30) Mid-milestone machine restart reconciled as described in the header; verified only as coherent linear signed history + green suites (record-accepted).

## 5. Deferrals (visible, with owner and target)

| Deferral | Owner | Target |
|---|---|---|
| Real-browser E2E, computed colour contrast, browser-level header/cookie checks | Owner-approved scope decision | M7 security review |
| **CSP enforcement switch-on** (`WEB_CSP_REPORT_ONLY=false` in production) and the report-endpoint question | Engineering + owner | Before launch (M7); report endpoint only if the contract ever defines one |
| Split-category line count unbounded (residual 16 KB response risk beyond tag cap) | Engineering backlog | M4+ entry-validation pass |
| Minor test/doc notes: unmount theme-revert test, deep-link-through-sign-in test, stale `idempotency.ts` comment | Engineering backlog | Next test pass |
| Lifecycle purges (idempotency keys, drafts) | Per plan | M6 (worker) |
| Argon2 host benchmark, trusted-proxy IP, published legal versions | Carried from M1/M2 records | Hosting / M7 |

## 6. Anomalies / deviations to remember

- The restart reconciliation (header) — two workers resumed and converged with their replacements; the merge worker's guards verified final state.
- The web test count at the Phase-2 merge was 316 vs the ~297 expected: the original W3 worker's report undercounted its new tests (54 claimed, 73 actual); arithmetic reconciles exactly; all tests green.
- Lanes worked around four foundation gaps locally (`apiPatchIdempotent`, key recovery, shared DTO types, `updateUser`) exactly as the lane-isolation design intends — reported, then consolidated serially in Phase 3 with no weakened assertions (verified).
- The verifier found zero skipped/todo tests repo-wide, zero storage/console usage in web src, and the built bundle clean of inline scripts/styles/eval/third-party assets.
- Effort note: M3 estimated 10–13 dev-days; executed 28–29 December 2026 across two orchestrated sessions (including the restart recovery), with no verification-phase blockers.

## 7. Sign-off

1. ~~Push `main` to `origin` and verify CI green~~ — **done**: push `2596b88..798af12` (26 commits) on 28 December 2026; CI run `52349594634` failed `scans` on 4 gitleaks findings (one fake test fixture — § CI evidence). Fix `49317dc` pushed with the failure documentation `975ca2d`; CI run `52350788914` green on all six jobs, verified from logs.
2. No other blockers; §5 deferrals do not gate M3. **M3 is complete; M4 (Money features) may begin.**
3. This register's CI-evidence update is committed locally and intentionally left unpushed so it rides with the first M4 push (a docs-only push would trigger a full CI run — conserved per the owner's CI rule).
