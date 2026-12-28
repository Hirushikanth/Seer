# Seer — Data Protection Management Programme (DPMP) Baseline Records (M0)

**Owner:** Hirushikanth Vidyanandan (Product Owner) · **Status:** Draft for owner-led legal review — not legal advice · **Version:** 0.1 · **Date:** 28 December 2026

> **Draft for owner-led legal review — not legal advice.** These are baseline DPMP records for owner and legal review, kept in line with the V0.2 design and the Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025). Statutory references and DPA sources were checked on 28 December 2026 and are recorded in `docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md` §7. Where an operational role, date, contact or procedure is not yet decided it is marked **[OWNER/LEGAL INPUT]** or **TBD — owner decision**; nothing here is invented as fact.

## 1. Purpose, controller and governance roles

**Purpose of the DPMP (Act s.12):** internal controls and procedures that (a) establish and maintain duly catalogued records demonstrating how the obligations in ss.5–11 are carried out; (b) are designed for the structure, scale, volume and sensitivity of processing; (c) provide safeguards based on DPIAs under s.24; (d) are integrated into governance; (e) establish internal oversight; (f) provide a mechanism to receive complaints, conduct inquiries and identify breaches; (g) are updated on periodic monitoring; and (h) facilitate data-subject rights. (Verified from Act s.12 as amended: the former s.12(2) was repealed by Act No. 22 of 2025; the Authority may issue guidelines under new s.51A.)

| Role | Person / assignment | Responsibilities in this baseline | Status |
|---|---|---|---|
| **Controller** | Hirushikanth Vidyanandan, product owner (established in Sri Lanka per `PRD` §16) | Overall accountability; approves DPMP, notice, processor/transfer decisions; breach decisions; DPO assessment sign-off; annual review | Assigned by role; legal identity/address **[OWNER/LEGAL INPUT]** |
| **Privacy contact / DPMP operator** | **[OWNER/LEGAL INPUT — name/contact]** | Monitors privacy contact channel; handles data-subject and privacy requests; maintains ROPA/complaints/breach registers; drafts notice updates | **Not yet assigned** — open decision |
| **Technical operator / break-glass** | Controller/operator (break-glass only, MFA, time-limited, logged, no ledger edits per `Arch` §7.5, §9.5) | Contains security incidents; executes break-glass access; maintains retention jobs, backups, WORM bucket; provides evidence to controller | Process to be documented (see doc 09 TM-13) |
| **DPO (statutory)** | Not appointed on current assessment (see §8) | If appointed: s.20 duties; publish contact details and communicate to Authority (s.20(4)) | **Assessment: not mandatory now; owner decision required** |
| **Legal reviewer** | Project owner arranges external legal review before launch (`PRD` §13; `06` open gate 4) | Reviews notice, processor agreements, s.26 instrument/TRA, DPMP records, breach positions | **[OWNER/LEGAL INPUT — identity/date]** |
| **Incident lead** | Controller (single-person project); deputy **[TBD]** | Runs breach identification/notification runbook (§6) | Assigned by role; deputy not yet assigned |

**Accountability note:** this is currently a one-person project. There is no separate DPO, privacy team or IT department. Internal oversight therefore relies on documented self-review, external legal review before launch, annual review and the audit/alert controls in the design. Legal review should confirm whether any additional independence or resourcing is expected for an organisation of this size.

## 2. DPMP framework — section 12 mapping

| s.12(1) duty | Seer baseline record / control | Evidence or draft location | Status at 28 Dec 2026 |
|---|---|---|---|
| (a) Duly catalogued records demonstrating compliance with ss.5–11 | Data map and retention schedule; ROPA; privacy notice; security controls/ADR-009 | `10`, this document §3, `12`, `03`/`04`/`08` | Drafts only |
| (b) Designed for structure, scale, volume, sensitivity | Small single-operator service; target 1,000 registered users, 50 concurrent; financial data; no email/phone; adult-only; risk-based controls in `08` | `PRD` §14; `06`; `08` | Baseline drafted |
| (c) Safeguards based on DPIAs (s.24) | DPIA screening assessment: no systematic/extensive profiling or systematic monitoring of publicly accessible areas/telecom networks; no prescribed high-risk activity identified; cross-border transfer risk assessments in `13` | this document §9; `13` §6 | **Screening only — legal confirm**; revisit on new features |
| (d) Integrated into governance | Controller ownership; ADR-009 accepted; change-trigger reviews (new processor/region/field/feature); annual review | `ADR-009`, `ADR-015`; this document §7 | Draft calendar |
| (e) Internal oversight mechanisms | Audit alerts (break-glass, job failures, 5xx, auth spikes); controller review; annual DPMP review; external legal review before launch | `Arch` §9.4; this document §7 | Alerting/runbooks planned M6/M7 |
| (f) Complaints, inquiries and breach identification | Public privacy contact channel; complaints procedure; breach runbook; registers | this document §5, §6 | Procedure/runbook drafted; tooling TBD |
| (g) Periodic monitoring and updates | Annual review + event-driven reviews; Gazette/PDPA rechecks; provider/subprocessor reviews | this document §7; `13` §7 | Calendar drafted |
| (h) Facilitation of rights | Export, correction flow, deletion/erasure, privacy contact form/address; response timeline tracked | `10` §6; `12`; `07` | Features planned M5/M6; contact-handling path gap in `10` §8 |

## 3. Records of Processing Activities (ROPA)

This ROPA is a baseline summary keyed to `docs/compliance/10-Data-Map-and-Retention.md`. Lawful bases are the PRD §13 planning labels; mapping to Schedule I items needs legal confirmation (**[LEGAL CONFIRM]**). Controller: Hirushikanth Vidyanandan (details **[OWNER/LEGAL INPUT]**). DPO contact: not appointed; privacy contact **[OWNER/LEGAL INPUT]**. No EU representative is relevant (not an EU-law ROPA).

| ID | Processing activity | Purpose | Data subjects | Categories of personal data | Lawful basis (PRD §13 planning label) | Recipients / processors | Cross-border transfer | Retention | Reference |
|---|---|---|---|---|---|---|---|---|---|
| PA-01 | Account registration, sign-in, settings and terms/privacy acceptance | Provide and secure account; record 18+ affirmation and accepted terms/privacy versions | Registered users | Username, password hash, settings/preferences, 18+ affirmation time, terms/privacy version strings, timestamps; deletion fields | Contract; legal compliance | Hosting, database, backup/PITR, logs providers (all not yet selected; Singapore target) | Yes — Singapore (agreement + TRA required) | Until erasure; deletion fields during 30-day grace | `10` §2 row 1; `PRD` AUTH-1, §13 |
| PA-02 | Expense tracking and double-entry ledger; budgets; reports; manual exchange rates | Provide tracker, balances, reports, exports | Registered users | Accounts, transactions, postings, payees/notes/tags, categories, budgets, manual rates, FX fields, timestamps | Contract | Hosting, database, backup/PITR, WORM (for erasure), logs providers; rate provider receives pair/date only (no user identifier) | Yes — Singapore | Until erasure (used records immutable until then; drafts 90 days idle) | `10` §2 rows 2–3; `PRD` §5–§12 |
| PA-03 | Authentication security, recovery, abuse prevention and rate limiting | Keep accounts secure; prevent abuse; enable recovery without email/phone | Users and visitors (including unknown usernames/addresses) | Session/CSRF/device token hashes, recovery-code hashes, device name/platform, reset request records, keyed username/address HMAC hashes, failure counts, rate-limit counters | Legitimate interests | Hosting, database, backup/PITR, logs providers | Yes — Singapore | Sessions/devices/reset requests: active + ≤30 days after expiry/closure; attempts/buckets/rate limits: 30 days (buckets also 30 min idle); recovery codes active until used/revoked (revoked/used row retention to confirm) | `10` §2 rows 4–6; `PRD` AUTH-2–6; `Arch` §7.3 |
| PA-04 | Idempotency and replay protection | Prevent duplicate financial entries on retry; replay first response | Registered users | Idempotency scope/key, request hash, response status/body (may include financial data), resource ID, timestamps | Contract | Database, backup/PITR providers | Yes — Singapore | 7 days | `10` §2 row 7; `PRD` TXN-8 |
| PA-05 | Audit logging and security investigations | Accountability, security investigations, incident response | Users; operators; visitors (failed auth events) | Actor/target IDs (scrubbed at erasure), action/target type, outcome, request ID, hashed network address, allow-listed metadata, time | Legitimate interests | Database, backup/PITR, logs providers; break-glass operator read only | Yes — Singapore | 12 months; identity scrubbed at erasure | `10` §2 row 9; `Arch` §7.6 |
| PA-06 | Privacy contact requests and complaints | Respond to data-subject and privacy enquiries without an account; complaints mechanism | Any person (no account required) | Contact string (1–200 chars; may include email/phone/address), message (1–4000 chars), timestamps | Legal obligation; legitimate interests | Database, backup/PITR, logs providers | Yes — Singapore | 12 months after receipt | `10` §2 row 8; `PRD` §13; `07` privacy contact notes |
| PA-07 | Profile deletion, erasure, retention purges and restore reconciliation | Honour erasure; prove journal/erase/acknowledgement; prevent erased profiles returning | Users who request deletion; erased users | User UUID (journal/job), state/timestamps, journal version, attempts, last error; audit IDs scrubbed | Legal obligation; legitimate interests | Database, WORM object storage, backup/PITR, hosting/worker | Yes — Singapore | Job and journal: 35 days after acknowledgement/retention; backups 30 days; PITR 7 days | `10` §2 row 10, §3; `Arch` §8 |
| PA-08 | Backups, point-in-time recovery and restore drills | Recovery from failure; restore assurance | All users (copies) | Full database copy (all categories above) | Legitimate interests | Backup/PITR, database, hosting providers | Yes — Singapore (same region) | Daily 30 days; PITR 7 days | `10` §3; `Arch` §9.3 |
| PA-09 | Operational logging, monitoring and error tracking | Operate, monitor, alert and diagnose incidents | Users and visitors (redacted operational data) | Request ID, route pattern, status, latency, job name, count, outcome; hashed addresses only in rate-limit/audit stores; scrubbed error context | Legitimate interests | Observability/error-tracking provider (same region target) | Yes — Singapore target; any egress must be listed first | Raw provider access logs ≤7 days; aggregate metrics ≤90 days; error-tracking retention TBD | `10` §3; `Arch` §9.4 |
| PA-10 | Rate lookup (Frankfurter v2 / CBSL source) | Estimate conversions for reports/budgets | None intended (no user identifier; currency pair and date only) | Currency pair, date (not personal data of users); server-to-server request metadata TBD | Not applicable / legitimate interests for service operation — **[LEGAL CONFIRM]** | Frankfurter / CBSL source (classification TBD) | External service location TBD | Fetched rates stored as global reference rows; no user link | `10` §4; `PRD` §10, §13; `ADR-008` |
| PA-11 | Break-glass operator access | Exceptional production support/investigation with MFA, time limit, logging; no financial edits | Users whose data is viewed | Whatever is necessary for the incident (potentially ledger data, audit events, identity data) | Legitimate interests; legal obligation (security/accountability) — **[LEGAL CONFIRM]** | Controller/operator only; provider support if any | Operator may access from outside Singapore — transfer analysis required | Logged as `ops.break_glass.access`; audit 12 months; no routine access | `Arch` §7.5, §9.4–9.5; doc 09 TM-13 |

**ROPA gaps:** assignment of privacy contact; exact lawful-basis mapping; error-tracking and `job_runs` retention; export retention; complaint/breach register retention; whether the rate provider is a processor/recipient; provider identities/regions/subprocessors once selected.

## 4. Data-protection by design and default (working notes)

- **Minimisation:** no email/phone/real name/DOB/bank credentials; network addresses only as keyed hashes; rate provider receives no user identifier (`PRD` §13).
- **Purpose limitation:** data used for account, tracker, security/recovery, audit, privacy requests, erasure/retention and backup only; post-MVP features need a data-map/notice update (`ADR-009`, `ADR-015`).
- **Storage limitation:** retention schedule in `10`; lazy expiry plus purge jobs; erasure protocol.
- **Integrity/confidentiality:** Argon2id, hashed tokens, HTTPS/HSTS, strict CSP, CSRF/Origin, RLS/roles, audit allow-list, redacted logs, break-glass MFA/logging (`PRD` §14; `Arch` §7; `08`).
- **Accountability:** this DPMP; DPMP document register (below).
- **Privacy by default:** no public profile, no sharing, no analytics/advertising, no third-party scripts; sign-in banners for pending device reset (`PRD` §4; `Arch` §7.2).

**DPMP document register:**

| Ref | Record | Location | Status / next review |
|---|---|---|---|
| DPMP-00 | DPMP baseline records (this file) | `docs/compliance/11-DPMP-Records.md` | Draft 28 Dec 2026; annual/event review |
| DPMP-01 | Data map and retention schedule | `docs/compliance/10-Data-Map-and-Retention.md` | Draft; resolve gaps §8 |
| DPMP-02 | ROPA | this file §3 | Draft; assign owner and review |
| DPMP-03 | Privacy notice (versioned) | `docs/compliance/12-Privacy-Notice-Draft-v0.1.md` | Draft v0.1; publish after legal review |
| DPMP-04 | Processor register, agreement checklist, TRA, Gazette verification | `docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md` | Draft; providers not selected |
| DPMP-05 | Threat model | `docs/compliance/09-Threat-Model.md` | Draft; review on design change |
| DPMP-06 | Breach runbook and register | this file §6 | Draft; test before release; register template below |
| DPMP-07 | Complaints procedure and register | this file §5 | Draft; procedure TBD |
| DPMP-08 | Annual review calendar and log | this file §7 | Draft; owner to set dates |
| DPMP-09 | Section 20 DPO assessment | this file §8 | Draft; owner decision required |
| DPMP-10 | DPA/Gazette verification record | `docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md` §7 | Verified 28 Dec 2026; recheck before launch |
| DPMP-11 | Retention/job run evidence | not yet created; `job_runs`/alerts | To build M6/M7 |
| DPMP-12 | Notice/terms acceptance evidence | `users.terms_version`, `users.privacy_notice_version`, `GET /meta/legal` | Planned M1/M5 |

## 5. Complaints channel and procedure

### 5.1 Channels (planned / proposed)

- **Web form:** public `POST /api/v1/privacy-requests` (no account required; same-origin `Origin`; rate-limited 5 per address per hour; `contact` 1–200 chars, `message` 1–4000 chars; returns 202; stored in immutable `privacy_requests` for 12 months; no API to read/edit/delete; `app_auth` insert only; `privacy.request.submit` audited) (`07` privacy contact notes; `DB` §5.12; `PRD` §13).
- **Published address:** a privacy contact address (email and/or postal) for people who cannot or do not use the form. **[OWNER/LEGAL INPUT — actual email alias/address; it must be monitored and secured]**. The V0.2 docs require a published privacy contact channel "(web form and address)" separate from user accounts (`PRD` §13).
- **Notice/legal pages:** privacy notice in settings and at signup; `GET /api/v1/meta/legal` returns current terms/privacy versions (`07`).
- **No user account required, and the form must not reveal or require one.**

### 5.2 Procedure (proposed; operational details require owner decision)

1. **Receive and log:** record date of receipt, channel, request type (access/export, rectification, erasure, objection, complaint, other), requester contact, and handler in a complaints/privacy request register. **[Tool/location TBD — do not put additional copies in an unsecured mailbox/spreadsheet]**.
2. **Acknowledge:** aim to acknowledge within **[proposed 5 working days — owner decision]** without waiting for the statutory response period. Statutory clock runs from receipt (one month; extension allowed — see 5.3).
3. **Verify identity proportionately:** avoid excessive identity demands (DPA FAQ I.11). For self-service account rights, use the authenticated session and current-password/recent-reauthentication controls (export/deletion). For non-account privacy requests, use the contact string provided and proportionate checks; never ask for passwords or recovery codes.
4. **Route:** account access/export/erasure/rectification of settings → direct user to self-service features where appropriate; posted financial corrections → correction flow; privacy enquiries/complaints → assigned handler; security incidents → breach runbook (§6); legal questions → legal reviewer.
5. **Investigate and respond in writing** (electronic form acceptable) without undue delay and within the legal timeline; explain outcome, reasons for refusal unless prohibited by law, and the right of appeal to the Authority (s.17 as amended).
6. **Escalate:** if the complainant remains dissatisfied, inform them of the right to complain to the Data Protection Authority of Sri Lanka (contact below) and record the escalation. A data subject also has a right to complain to the Authority about the controller's processing (Act; Schedule V item (k); `PRD` §13 notice duties).
7. **Record outcome and closure:** keep complaint record, response, date and any remediation. **Retention period for complaint-handling records is not stated in the V0.2 docs — [OWNER/LEGAL DECISION]**. The original `privacy_requests` row remains immutable for 12 months and is purged by `lifecycle_worker`.
8. **Review:** complaints trend/root cause feeds the annual DPMP review and breach identification.

### 5.3 Response timing and legal status

- Verified from Act s.17 as amended by Act No. 22 of 2025: controller must inform the data subject in writing **without undue delay and within one month** of receipt of a request under ss.13, 14, 15, 16 or 18; extension for a further period of **two months** (not exceeding three months from receipt) on assigned reasons, with the data subject informed **before expiry of the one-month period** (s.17(1A), (1B)); response must inform of the right of appeal to the Authority on refusal (s.17(1C)); request handling is **free of charge** (s.17(6)), subject to Authority rules on fees.
- **Status caveat:** as at 28 December 2026 the DPA's public pages state that Part II (data-subject rights) is **not yet in force**; Part I and Part III commence 1 January 2027 (see `13` §7). Seer plans to provide the rights/channel now and updates the notice when Parts commence. Procedures in this section are therefore proposed good practice until confirmed by legal review.

### 5.4 Operational gap to close before launch

`privacy_requests` is reachable only by `app_auth` (INSERT) and `lifecycle_worker` (SELECT/purge after expiry); request roles and `eraser` are denied and there is no admin endpoint (`DB` §4.3, §5.12). The V0.2 docs do not define how the controller will read a request, assign it, or keep response records within one month. **Owner decision required:** define a logged, least-privilege, audited handling path (for example a break-glass query under MFA and logging, or a documented workflow using the `lifecycle_worker`/operator process) before launch. Do not add an unauthenticated or broad read path.

### 5.5 Authority contact (published by DPA, retrieved 28 December 2026)

- Data Protection Authority of Sri Lanka, First Floor, Block 5, Bandaranaike Memorial International Conference Hall (BMICH), Bauddhaloka Mawatha, Colombo 07, Sri Lanka.
- Email: info@dpa.gov.lk · Phone: +94 (0)112697241 · Website: www.dpa.gov.lk
- Source: https://dpa.gov.lk/privacy-notice and contact details in DPA site footer, retrieved 28 December 2026. Confirm the preferred complaints route/form before publishing in the notice.

## 6. Personal-data breach identification and notification runbook

> **Status:** draft runbook for owner-led legal review. The PDPA s.23 duty for a controller to notify the Authority of a personal data breach commences with Part III on 1 January 2027 (verified, see `13` §7). The **form, manner and time period** are to be set by rules under the Act; as at 28 December 2026 the DPA website lists only **Draft** Personal Data Breach Notification Rules (Draft 1.0, 1 October 2024) for public consultation. The draft proposes a 72-hour Authority notification and concurrent high-risk data-subject notification (see §6.4). Those timings are **proposed, not final law** — legal confirmation is required before launch and the final rules must be checked.

### 6.1 Roles

| Role | Assigned to | Duties |
|---|---|---|
| Incident lead / decision-maker | Controller (deputy **[TBD]**) | Declares incident severity; decides containment; approves notifications; owns register and post-incident review |
| Technical investigator/operator | Controller/operator (break-glass MFA, logged, no ledger edits) | Contains, preserves evidence, inspects logs/database/provider status; executes credential rotations/session revocations |
| Privacy contact / DPO contact | Privacy contact **[OWNER/LEGAL INPUT]**; statutory DPO not appointed (see §8) | Prepares notification content; liaison with Authority; manages data-subject communications |
| Legal adviser | **[OWNER/LEGAL INPUT — identity/firm]** | Advises on reportability, deadlines, content, privilege, regulatory communication |
| Provider contact | Each selected processor (TBD) | Notifies controller of processor-side breaches without undue delay per agreement; provides investigation details; performs provider remediation |
| Communications | Controller | Publishes in-app/public notice if required; avoids revealing exploitable detail |

### 6.2 What counts as a personal-data breach (PDPA definition; DPA FAQ)

Any accidental or unlawful access, disclosure, loss, alteration, destruction or damage of personal data — e.g., database compromise, credential/session/token theft, misdirected export or privacy-request response, backup/snapshot exposure, lost device with credentials, provider breach, data exfiltration through an injection flaw, accidental publication. Low-risk incidents are still recorded and assessed. Incidents affecting **only** non-personal data (e.g., truly anonymised metrics) are not personal-data breaches, but err on the side of assessment.

### 6.3 Detection sources

- Application/provider alerts in `Arch` §9.4: backup/PITR failure, erasure stuck states/retry spike, two consecutive job failures, 5xx >1% for 5 minutes or p95 >2 s, auth failures or 429 spikes, break-glass access notifications.
- Security scans/tests (SEC-12 log canary checks, dependency/secret scans), code review, user reports via privacy contact channel, provider breach notices, monitoring anomalies, law-enforcement/regulator contact.
- Audit events (`audit_events`) and `job_runs`/alerts; note failed-auth audit is best-effort.

### 6.4 Step-by-step runbook (relative times are proposed unless marked verified)

| Step | When (proposed) | Actions | Output / evidence |
|---|---|---|---|
| 0. Readiness | Before launch | Contact list and deputy; provider breach contacts in agreements; final breach rules checked; DPA notification route confirmed; register template; this runbook exercised (tabletop); backup/restore readiness | Tested runbook; current contacts; agreements with breach clauses |
| 1. Detect and record | Immediately on suspicion | Incident lead opens incident record: date/time discovered, how, source, systems/data/users potentially affected; preserve logs/evidence (do not delete or overwrite); do **not** delay containment to preserve evidence | Incident log with timestamps |
| 2. Triage: is it a personal-data breach? | Within hours; aim <24 h | Determine personal data (ledger, identity, credentials, drafts, audit, privacy requests, backups, journal); confidentiality/integrity/availability; number/categories of users; special-category/financial/credential sensitivity; whether data is encrypted/accessible; what remains exposed; initial severity | Preliminary assessment note |
| 3. Contain and remediate | Immediately in parallel with triage | Revoke sessions (`auth.session.revoke`/session table), revoke trusted devices/recovery codes, rotate affected keys/secrets/DB credentials (per runbook), force password change, suspend affected route/feature, rotate API/provider credentials, isolate exposed backup/bucket, restore from clean state if needed; follow provider incident contact; log all actions | Containment log; audit events; no destruction of needed evidence |
| 4. Assess reportability and risk | Aim <24 h; before any deadline | Decide: breach occurred or reasonably likely; risk/low threshold; high risk to rights/freedoms; whether Authority and/or data-subject notification required under s.23 and final rules; legal adviser reviews; document reasoning | Risk assessment and decision record (reportable Y/N, recipients, reasons) |
| 5. Notify the Authority | Verified: duty under s.23 from 1 Jan 2027; draft rules propose **within 72 hours** after awareness (or reasonably determined awareness), with reasons if not feasible | Submit by the form/manner required by final rules (confirm DPA route/portal — **[OWNER/LEGAL INPUT]**); include information available at the time; draft rule 6 content: nature/timing, categories of data/subjects, approximate number affected, DPO/contact details, likely consequences, risk assessment summary, manner of data-subject notification, measures taken/proposed, certification/truth statement; if follow-up info materially changes it, promptly submit amendment; if info not known with confidence, say so and continue investigating | Submitted notification + acknowledgement; copy in breach register |
| 6. Notify affected data subjects | Draft rules rule 4/9: where breach likely results in **high risk** to rights/freedoms, notify affected subjects **at the same time** as the Authority | Because Seer holds no email/phone, direct individual notice is not normally possible. Use the **in-app notice route** for users who can sign in, and **public website/notice** where direct notification is not feasible (draft rules 11–14 allow public notification in specified cases); content per draft rule 10: nature/timing, categories/number affected, DPO/contact, likely consequences, measures taken/proposed, steps users should take (e.g., change password, watch account activity, check for phishing), further-information URL; keep plain language; update promptly for material new information | Published notice, in-app message text, dates, channels; legal confirmation that the selected method is acceptable with no email/phone |
| 7. Record | Ongoing; at closure | Keep written record of every breach (confirmed and suspected): facts, causes, risk assessment, decisions, actions, notifications (Authority and users), remediation, evidence references. Draft rules require records of breaches and processors' obligations (rule 19). **Retention period TBD — [OWNER/LEGAL DECISION]** | Breach register entry + evidence pack |
| 8. Post-incident review | Within a reasonable period after closure (proposed ≤30 days) | Root cause, control gaps, test/runbook updates, ROPA/notice updates, supplier actions, DPMP annual review input, retraining/awareness for controller | Post-incident report; updated DPMP/threat model |

**Processor breach:** each processor agreement must require the processor to notify the controller without undue delay (contractual deadline to set — **[OWNER/LEGAL DECISION, e.g. 24–48 hours]**) and to assist with investigation and notification; processors must not notify the Authority or data subjects on the controller's behalf without instruction, except where law requires. Draft rule 2 treats a breach occurring with a processor or sub-processor as a breach for the controller.

**Do not:** wait for full certainty if a deadline is near (use preliminary notification and amend); publicly attribute blame; include affected users' personal data in a public notice; delete logs needed for investigation; contact the attacker; or promise remedies without legal advice.

### 6.5 Breach register template (fields)

Breach ID · Date/time discovered · Reported by · Systems/data affected · Categories and approximate number of data subjects (or range) · Data categories (ledger, identity, credentials, privacy requests, backups/journals, audit) · Facts/timeline · Containment/remediation actions · Risk assessment and rationale · Reportable to Authority (Y/N, date notified, reference, copy location) · Data-subject notification decision/method/date · Processor involvement · Root cause · Corrective actions and owner · Closure date · Retention review date.

## 7. Annual review calendar and change triggers

| Timing | Review / action | Records to update | Owner |
|---|---|---|---|
| **Before playbook/launch (M0/M7)** | Recheck Gazette 2498/16 and any later commencement Gazette/Directives; complete owner-led legal review of notice, processor agreements, s.26 instrument/TRA; confirm providers/regions/subprocessors; run first restore and erasure drill; tabletop breach exercise | `13` §7; notice; agreements; TRA; DPMP register; `08` evidence | Controller + legal reviewer |
| **1 January 2027** (verified commencement of ss.2–3, Part I, Part III) | Confirm compliance baseline live: notice published, privacy contact live, processor agreements signed, DPO assessment recorded, DPMP records approved, breach procedure ready | DPMP approval/version; notice effective date | Controller |
| **Annual (proposed every 1 December, or launch anniversary — [OWNER DECISION])** | Full DPMP review: ROPA, data map/retention, processor/TRA register, notices/versions, complaints/breach registers, DPMP effectiveness, security incidents, DPO assessment, retention/purge evidence, policy & training/awareness | DPMP-00 to DPMP-12; signed review record | Controller (+ legal reviewer) |
| **Quarterly (proposed — [OWNER DECISION])** | Check DPA Gazettes/directives/guidelines/rules; provider/subprocessor/region changes; alert/break-glass/job-failure review; complaint and privacy-request log; notice/version currency | `13` §7 record; registers; alert review note | Privacy contact |
| **Event-driven** | New provider, region, subprocessor or rate source; new field/feature or post-MVP item (e.g., AI insights); change to auth/recovery/trusted devices; new transfer; DPA guideline/rule or Gazette; breach or near miss; complaint/regulator inquiry; scale/volume change; provider terms/plan change; new notice or terms version; new legal advice | Data map, ROPA, notice, agreements/TRA, DPIA/risk assessment, threat model | Controller |
| **On each new notice/terms version** | Define effective date, update version string, record acceptance/re-acceptance (mechanism TBD — see `10` §8) | `users.privacy_notice_version`; `GET /meta/legal`; notice page | Controller |

**Annual review log template:** review date · reviewers · scope · Gazettes/directives checked (source, retrieval date) · changes found · ROPA/retention updates · processor/subprocessor/TRA updates · notice version/effective date · DPO assessment outcome · complaints/breach trends · training/awareness actions · open actions with owners/dates · approval/sign-off.

## 8. Section 20 Data Protection Officer (DPO) assessment

### 8.1 Legal test (verified from Act s.20 as amended by Act No. 22 of 2025; source URLs in doc 13 §7)

Every controller and processor must designate or appoint a DPO where:

- (a) processing is carried out by a **Ministry or government department** (the amendment removed public corporations from (a)); or
- (b) the **core activities** of the controller or processor consist of:
  - (i) operations requiring **regular and systematic monitoring** of data subjects on a scale and magnitude as may be prescribed; or
  - (ii) processing of **special categories** of personal data on a scale and magnitude as may be prescribed; or
  - (iii) categories of processing which result in a **risk of harm** to data-subject rights based on nature and impact, **as determined by the Authority by way of guidelines**.

If appointed: DPO duties/qualifications (s.20(2), (5)); publish contact details and communicate them to the Authority (s.20(4)). **Preliminary note:** the DPA lists Draft Regulations on the scale/magnitude and qualifications of DPOs (Draft 1.0, 3 October 2024) for consultation; they are not shown as final on the DPA site on 28 December 2026. The draft suggests thresholds incl. **25,000 or more data subjects** and **processing by 20 or more persons** for regular/systematic monitoring/special categories (draft regs paras 2(a)–(b)). No Authority guidelines determining s.20(1)(b)(iii) categories were found in the sources reviewed. **[LEGAL CONFIRM current status.]**

### 8.2 Application to Seer (current MVP design)

| Criterion | Seer facts (V0.2) | Assessment |
|---|---|---|
| (a) Ministry/government department | Private product owned/operated by the product owner; not a public authority | **Does not apply** |
| (b)(i) regular and systematic monitoring of data subjects | Core activity is a user-initiated expense tracker; no behavioural monitoring, tracking, profiling, CCTV, geo-location or marketing analytics; no third-party analytics; logs are redacted operational data; no automated decisions/profiling | **Does not apply** — but monitor if monitoring features added |
| (b)(ii) special-category processing on prescribed scale | No special-category fields are requested; users are warned not to enter others' sensitive/special-category data; free text could incidentally contain such data, but it is not a core activity and not at prescribed scale (target 1,000 registered users vs draft 25,000 threshold) | **Does not apply on current facts** — legal confirm treatment of incidental free-text data |
| (b)(iii) risk-of-harm processing as determined by Authority guidelines | No such guidelines identified as at 28 Dec 2026; financial data is sensitive but no systematic monitoring/profiling; mitigations in `08`/`09`; final Authority guidelines to be checked | **No determination found — legal confirm/monitor** |
| Processor obligations (Directive 8(b)(i) references s.20 for processors/sub-processors) | Providers are not yet selected; they must be assessed for DPO duties as processors in the processor checklist (doc 13) | **To assess per provider** |
| Scale/capacity of controller | Single-person project, ~1,000 registered users/50 concurrent target (`PRD` §14), not 20+ processing persons | Below draft thresholds; monitor |

### 8.3 Assessment conclusion and recommendation

**Assessment (draft):** On the current V0.2 design and facts, a statutory DPO is **not mandatory** under s.20: Seer is not a public authority, its core activity is not regular and systematic monitoring or large-scale special-category processing, and no Authority guideline under s.20(1)(b)(iii) has been identified that would require appointment. This conclusion is **preliminary**, depends on the final DPO Regulations/guidelines and actual scale, and requires **owner/legal confirmation**.

**Recommendation:**

1. Record this assessment and the owner's decision in the DPMP (this section, signed/dated).
2. Designate a **named privacy contact / responsible person** (may be the owner) with contact details published in the notice and used for privacy requests/complaints — distinct from a statutory DPO. **[OWNER INPUT: name/contact]**.
3. Re-assess at each annual review and immediately if: user scale approaches/ exceeds any prescribed threshold (currently draft 25,000 data subjects or 20 processing persons); monitoring/profiling/automated decision features or special-category processing are added; the Authority issues s.20 guidelines; the business becomes a public authority or is acquired; final DPO regulations commence.
4. If the owner chooses to appoint a voluntary DPO, publish the contact details and communicate them to the Authority (s.20(4)), and document duties/independence.

### 8.4 Owner decision (to complete)

- [ ] Accept assessment — no statutory DPO now; designate privacy contact: **[name/contact]**; review date: **[date]**
- [ ] Appoint a voluntary DPO: **[name/contact]**; notify Authority per s.20(4)
- [ ] Further legal advice required before deciding
- **Owner signature:** ______________________ **Date:** ____________

## 9. DPIA screening note (for completeness)

Act s.24 (as amended) requires a DPIA before processing involving (a) systematic and extensive evaluation of personal data or special-category data incl. profiling; (b) systematic monitoring of publicly accessible areas or telecommunication networks; or (c) processing activities determined by rules considering scope and risks. The amendment (Act 22/2025) repealed the previous mandatory submission of every DPIA to the Authority; a DPIA must now be submitted **on written request** (s.24(5) as amended), and the DPO's assistance is required where appointed (s.24(3) as amended).

**Screening:** Seer does not currently carry out (a), (b) or (c): no profiling/automated decisions, no public-area/telecom monitoring, no prescribed high-risk activity identified. This screening is **not legal advice** and should be revisited when post-MVP features (e.g., AI insights, email/phone notifications, bank connections, shared accounts, special-category fields) or new data/transfers are designed. Cross-border transfer risk assessments are separately in `13` §6 and are required to support the selected s.26 instrument.

## 10. Open questions for owner/legal reviewer

1. Assign privacy contact, legal reviewer, breach deputy and register tooling/locations; set retention for complaint/breach registers and response records.
2. Confirm controller’s legal identity/address/contact details for the notice and ROPA.
3. Define how `privacy_requests` are read/responded to under least privilege (§5.4).
4. Confirm the DPO assessment and record the owner decision (§8.4); check final DPO Regulations and any s.20 guidelines before launch.
5. Confirm breach notification rules final status, DPA reporting route, data-subject notification method without email/phone, and processor breach deadline (§6).
6. Confirm annual/quarterly review dates and approval/sign-off (§7).
7. Confirm whether the rate provider is a processor/recipient and whether any personal data is sent (§3 PA-10; `10` §8).
8. Confirm DPIA screening and whether a voluntary DPIA/risk assessment is prudent for financial data processed in Singapore (§9).
9. Resolve data-map gaps (`10` §8), especially the 35-day journal/job retention vs 37-day backup maximum.

*End of draft — 28 December 2026. This document does not constitute legal advice.*
