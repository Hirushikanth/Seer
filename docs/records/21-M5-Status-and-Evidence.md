# Seer — M5 Status and Evidence Register

**Date:** 29 December 2026 · **Baseline:** V0.2 · **Status:** **M5 complete and signed off** — engineering evidence is local and **automated**: CI run `52366804428` on `origin/main` at `9e4f84c` passed all seven jobs in one push-triggered run, verified from the run logs. Deferrals in §6 remain visible and do not gate sign-off.

M5 "Insight and rights" was executed as three parallel lanes over disjoint trees (A: dashboard/reports API + the owner-approved contract amendment ∥ B: export + privacy contact form ∥ C: the web screens + accessibility pass), merged, then independently verified. Verification returned **BLOCKED** with two user-visible defects (D1: the web sent `interval` to `/reports/categories`, which the API rejects with 422 — every suite green while the Category breakdown tab was broken in the real app; D2: `/settings/security` had no link anywhere in the UI, making the entire "rights" half of the milestone unreachable). A fix lane closed both with regression guards; all suites re-ran green. M5 is the **first milestone since M0 with zero schema changes** — the frozen schema, migrations, verify/parity expectations and CI workflow are untouched.

## 1. Commits on `main` (local, ahead of `origin/main` at `9db9686`)

12 commits = the unpushed M4 CI-evidence docs commit (`374958c`) + 11 M5 commits. All verified `Good` ED25519; linear (lane branches rebased then deleted; worktrees removed).

| Commit | Purpose | Lane |
|---|---|---|
| `374958c` | M4 CI evidence + sign-off close (held from M4, rides with this push) | M4 |
| `af2dd3c` | **Contract amendment** (owner-approved): `Dashboard.ratesUsed`, `Budget.ratesUsed`, `Budget.limitConversion` — DTOs + OpenAPI + prose, nothing else | A |
| `8a2c2d4` | Budget DTO rate labels in the API (limitConversion + ratesUsed; M4's exact key-set test updated honestly) | A |
| `65d60db` | Dashboard + reporting endpoints (FX-aware Totals, uncovered, ratesUsed, interval bucketing, period-end stocks, exchange difference) | A |
| `05e8c66` | Dashboard/reports tests: PRD §10 worked examples at report level, missing-rate matrix, reversal reattribution, budget labels, key sets | A |
| `28011c1`,`88645a8` | Export (JSON + hand-rolled ZIP of CSVs, neutralization, dual rate limits, `privacy.export` audit) + privacy contact form (public, 5/address/hour, `app_auth` insert, null-actor audit) + tests | B (rebased) |
| `c7b5a39` | Web: dashboard, reports, public privacy pages (draft notice + placeholders), security settings, export UI, accessibility pass | C (rebased) |
| `c4c81ac`,`9cb772d` | **D1/D2 fixes**: categories query contract-correct + exact-key-set regression guard; Settings → Security link + navigation test | fix |
| `62dc4f9` | Cross-tenant isolation tests for dashboard/reports/export (verification coverage gap) | fix |
| `5c61bc3` | `.env.example`: the three M5 rate-limit env overrides documented | fix |

Diff scope vs `origin/main`: `apps/api/**`, `apps/web/**`, `docs/planning/07-API-Contract.md` (the amendment only), `.env.example`. **No schema/, db/, .github/, apps/worker/ changes.**

## 2. M5 evidence register (plan rows; graded by independent verification)

| M5 item | Status | Evidence highlights |
|---|---|---|
| Dashboard (per-account balances + reporting valuation, income, net expenses, net cash flow, exchange difference, spending by category, recent transactions, budget progress + warning labels) | **Done** | `GET /dashboard` composes existing services in `app_user` transactions; default month in the user's time zone; worked example 1 exact: `netWorth 31000.00`, `exchangeDifference -1000.00`, rate row USD/LKR 310 FRANKFURTER; missing-rate matrix (partial uncovered, all-null separate-currency, never an invented total); recent = 10 newest effective-date; per-account `reportingValue` with rate/date/source; budget cards with conversion label + warning states |
| Reports (day/week/month/year/custom; income vs expense; category breakdown; balance history; exchange difference; effective-date flows + period-end stocks; rate date and source labels; reversal posting dates shown) | **Done after D1 fix** | API strong from the start: ISO-Monday clipped chronological buckets; `DATE_OUT_OF_RANGE` vs `VALIDATION_FAILED`; exact decimal strings; ratesUsed = rows applied to nonzero amounts only, same-currency consumes no row; manual-wins-ties; reversal reattribution by original effective date (example 2 recalculation, ledger unchanged); **D1**: web sent `interval` to `/reports/categories` (API rejects unknown fields; contract allows only from/to) — fixed to `{from,to}` with an exact-key-set regression guard on every reports query builder; reversal posting dates surface via History rows and Dashboard recent (aggregate report payloads carry none — ruling 3) |
| CSV export (UTF-8; neutralise `=`,`+`,`-`,`@`, tab, CR; JSON includes the user's data + the rate rows used) | **Done** | Free-text cells always prefixed `'`; typed server-generated cells (incl. negative money like `-12.00`) never — ruling 1; hand-rolled stored-ZIP writer (no new dependency — orchestrator ruling), verified with real `/usr/bin/unzip -t/-l/-p` in unit and integration; 10 fixed CSVs; export JSON has exact key sets and **no credential material anywhere** (column lists inspected + recursive assertions) |
| Self-service export endpoint + UI (3/user + 10/address/hour, `privacy.export` audit) | **Done** | Both buckets consumed atomically (`consumeAll`) **before** validation/data work; 429 + `Retry-After` (remaining window); blocked never increments (unit-proven: address denial leaves user count 0); audit metadata via the already-registered `scope` key (`format` is not a registered key); no idempotency key (not a starred operation — verified §5); UI export section + `apiPostDownload` (Content-Disposition parsing, 429 handling, honest jsdom download limitation) |
| Privacy pages (versioned notice, retention, controller contact, form + address, accepted versions; `POST /privacy-requests` public 5/address/hour, 12-month immutable storage, `privacy.request.submit`, no account) | **Done (deferral: per-user accepted-versions display)** | Notice drafted from PRD §13 with four clearly-marked placeholders (controller name/contact/address, privacy contact address — owner fills before launch); public route signed-out and signed-in; form validation 1–200/1–4000 code points; Origin enforced by the existing global kernel middleware **before** rate-limit/storage (missing/foreign/trailing-slash → 403, zero limiter rows); `app_auth` insert (BYPASSRLS, INSERT-only grant, no RETURNING); null-actor audit; immutability triggers SE132/SE133 proven; **no read/edit/delete endpoint exists** (GET/DELETE/PATCH all 404); 12-month expiry constraint asserted |
| Security settings (change password, recovery codes, sessions/devices, export, close-profile entry point) | **Done after D2 fix** | Wires the existing M1 endpoints (no reimplementation); one-time recovery codes via the existing panel with acknowledgement; CSRF rotation after password change; current-session revoke signs out; trusted devices honest empty state (M6); close-profile inert explanation, no fake button (M6 completion item); **D2**: no link to `/settings/security` existed anywhere — fixed with a Security card on the Settings screen (same pattern as the Legal section) + navigation test; the privacy notice's "export from the security settings" direction is now truthful |
| Accessibility pass (signup, entry, corrections, deletion, warnings vs WCAG 2.2 AA aims) | **Done (deferrals → M7)** | Real fixes verified in code: entry form type/tags/original-purchase/notes errors wired via `aria-describedby`; correction/refund links given unique `aria-label`s (WCAG 2.4.4); control-boundary contrast raised slate-400→slate-500 (WCAG 1.4.11) across Button/Checkbox/field-utils/entry/history/reports/dashboard; axe assertions on every new screen + extended on signup/entry/corrections/history; reports tablist full keyboard support; privacy skip link. Deferrals: jsdom cannot compute contrast (axe rule disabled) and no focus-move-on-error — real-browser audit at M7; deletion screen is M6 |

**M4-carried items (from record 20 §6):** Budget DTO rate/date/source labels (`ratesUsed` + `limitConversion`) **Done** (same-currency null, no-rate null, latest-rate Valuation with manual-wins-ties, PATCH recompute, exact 11-key Budget shape); FX-clearing surface (exchange difference) **Done**; net-worth + exchange-difference line **Done** (separate cards with honest copy; balance-history points carry both).

**M5 gate** ("Dashboard, reports, exports, privacy pages and self-service data rights work with safety checks"): **TRUE** on the fresh runs, after the D1/D2 fixes.

## 3. The contract amendment (owner-approved — recorded in full)

The frozen contract under-specified PRD FX-7/FX-8 (rate/date/source retained for display and export). The owner approved exactly three fields, mirroring existing `Valuation`/`Rate`/`ratesUsed` patterns: `Dashboard.ratesUsed: Rate[]` (rows used for the aggregate Totals), `Budget.ratesUsed: Rate[]` (rows used converting that budget's spending), `Budget.limitConversion: Valuation | null` (FX-8: latest-rate conversion of the limit with date and source; null on same currency or no rate). Applied as `af2dd3c` (DTOs + OpenAPI + prose); the independent verifier confirmed the contract diff is exactly this and nothing else. This is the DTO-level sibling of M4's schema amendment, recorded here as the second owner-approved frozen-document change.

## 4. Local verification runs (29 December 2026 — independent verifier's own runs, then fix-lane re-runs)

- lint / typecheck / build: green (root + api + web; Vite >500 kB chunk warning pre-existing).
- `npm test`: API **49 suites / 391**; web **31 files / 399** (after fixes); worker 4/24; db 2.
- `npm run test:integration --workspace @seer/api`: **22 suites / 191** on disposable PG16 (includes cross-tenant isolation, worked examples, export/privacy rate-limit matrices, immutability triggers).
- `npm run test:integration --workspace @seer/worker`: 1 file / 11 (unchanged).
- `bash schema/tests/run-pg16-docker.sh all`: schema **190/190**, concurrency **16/16** — proof M5 changed nothing at the schema level.
- `npm run db:check-pg16`: 5 migrations, 22 policies, `SCHEMA VERIFY OK`, `SCHEMA PARITY OK`.
- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities.

**CI has not run on these commits** (12 ahead of `origin/main`). No CI wiring change is needed this milestone: all M5 suites run inside the existing 7 jobs.

## 5. Recorded decisions (verification rulings + lane rulings)

1. **CSV typed-vs-free-text neutralization**: free-text cells always prefixed on `= + - @` tab/CR; typed server-generated cells (UUIDs, dates, decimal-string money) exempt — prefixing negative money like `-12.00` would corrupt amounts, and typed shapes cannot begin a formula. Interprets the PRD's literal prefix list; recorded as the M5 ruling on the wording gap.
2. **Hand-rolled ZIP writer** (orchestrator, in lane B's brief): no new dependency — stored method 0, CRC-32, verified with a real `unzip` in tests; the project's dependency discipline held (zero new packages in M5).
3. **Reversal posting dates in Reports**: reports are aggregate-only by contract; posting dates surface on History rows and Dashboard recent, with explanatory copy on the Reports screen. If per-transaction posting dates are ever required *inside* report payloads, that needs a contract change (owner, optional).
4. **Accepted notice versions**: current versions from `/meta/legal` shown (privacy page + settings legal section) with honest copy that the profile records the signup-accepted versions (present in the export; not in the `User` DTO — no field invented).
5. **Export `ratesUsed` selection**: all global fetched rows whose base and quote are both in the user's derived currency set — deliberately generous, deterministic, documented in code.
6. **Rate limits consumed before body validation** (both new endpoints): matches the signup/M4 precedent; malformed requests consume quota; blocked requests never increment.
7. **Module-private rate-limit scopes** (`profile.export.user.hour`, `profile.export.address.hour`, `privacy.contact.address.hour` reuse): follows the M4 module-owned-scope pattern; env overrides documented in `.env.example` with contract defaults (3/10/5).
8. **Dashboard snapshot**: composed in four `app_user` transactions — a concurrent write could transiently mix sections; accepted for a read-only dashboard (noted, not a defect).
9. **Same-currency valuation** reuses M4's synthetic `rate: '1'`, `source: 'SAME_CURRENCY'` `reportingValue` — pre-existing DTO behaviour, now surfaced with labels.
10. **Reports semantics rulings** (lane A): category report = EXPENSE categories only (PRD §12 "spending by category"); recent = 10; items ordered by categoryId; empty activity gives `"0.00"`, `amount: null` only when nothing converts; uncovered net per source currency, nonzero only.
11. **D2 ruled a defect, not a design choice**: hiding security from the primary nav is fine; having no in-page entry point is not.
12. **Audit format via `scope` metadata**: the contract's `format` is not a registered metadata key, so the already-registered `scope` key records it (`profile.export.json`/`profile.export.csv`).

## 6. Deferrals and follow-ups

| Item | Owner | Target |
|---|---|---|
| Real-browser contrast verification (axe `color-contrast` disabled in jsdom), focus-move-on-error, real export download verification, browser E2E | Frontend | M7 (plan) |
| Accessibility of the deletion flow (screen not built; inert close-profile copy only) | Plan | M6 |
| Per-user display of accepted notice versions (stored + exported; not in `User` DTO) | Product/legal + engineering | M7 legal review / next settings pass |
| Controller name/contact/address + privacy contact address placeholders; legal review of the notice | Owner + legal review | Before launch (M7) |
| Reversal posting dates inside report payloads (optional; requires contract change) | Owner | Optional |
| Web↔API request-shape guards beyond the reports regression guard (the D1 class: mock-level web tests can assert a broken query) | Engineering backlog | Next test pass |
| Dashboard non-atomic composition under concurrent writes | Engineering backlog | Low priority |
| M1–M4 carried deferrals (Argon2 benchmark, trusted proxy, browser E2E, lifecycle purges, MoneyInput 4dp cap, shared ConfirmDialog/MutationErrorAlert promotion, worker range-mode per-pair error, success-path zero-audit assertion) | Prior records | Hosting / M6 / M7 |

## 7. Sign-off

1. ~~Push and verify CI green~~ — **done**: push `9db9686..9e4f84c` (13 commits) on 29 December 2026; CI run `52366804428` green on **all seven jobs**, verified from logs: static (API 49/391, web 31/399, worker 4/24, db 2), schema-suite `RESULT passed=190 failed=0`, concurrency 16/16, migrations (5 migrations, 22 policies, `SCHEMA VERIFY OK`, `SCHEMA PARITY OK`, roles, P3005 negative), scans clean (gitleaks 90 commits no leaks, Semgrep 0 findings on 425 files), api-integration 22 suites/191, worker-integration 11/11. One run per push event; conservation held; no new anomalies.
2. The D1/D2 incident is the third instance of the "green suites hide a cross-cutting defect" class (M3 gitleaks fixture, M4 CI grep, M5 mock-level query assertions) — this time caught by independent verification's request-shape audit, before the push. Recorded lesson: independent verification should always include a cross-layer request-shape pass; the exact-key-set regression guard added in `c4c81ac` is the structural mitigation for the reports surface.
3. No other blockers; §6 deferrals do not gate M5. **M5 is complete; M6 (Trusted-device recovery, deletion and lifecycle) may begin.**
4. This register's CI-evidence update is committed locally and intentionally left unpushed so it rides with the first M6 push (a docs-only push would trigger a full CI run — conserved per the owner's CI rule).
