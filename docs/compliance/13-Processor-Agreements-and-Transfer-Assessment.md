# Seer — Processor Agreements, Cross-Border Transfer Assessment and Gazette Verification (M0)

**Owner:** Hirushikanth Vidyanandan (Product Owner) · **Status:** Draft for owner-led legal review — not legal advice · **Version:** 0.1 · **Date:** 28 December 2026

> **Draft for owner-led legal review — not legal advice.** This document is a preparation checklist and provisional risk assessment, not a contract and not legal advice. No hosting, database, backup or WORM provider has been selected yet (`06` open gate 2). No production personal data may be sent to any overseas recipient until its agreement is signed and the legal review confirms that the selected section 26 instrument applies (`PRD` §13). Legal citations below were checked on 28 December 2026 against the sources listed in §7; items that could not be verified are labelled as such.

## 1. Purpose and scope

This document covers:

1. the recipient/processor register and status (provider selection is an M0 open gate);
2. statutory and Directive requirements for processor agreements (checklist only — not contract text);
3. the selected section 26 cross-border transfer instrument and related obligations;
4. provisional transfer risk assessments for the Singapore hosting/processor setup;
5. verification of Gazette Extraordinary No. 2498/16 and related PDPA commencement status as at 28 December 2026.

Related records: `docs/compliance/10-Data-Map-and-Retention.md` (data categories, regions, retention), `docs/compliance/11-DPMP-Records.md` (ROPA, breach runbook, DPO assessment), `docs/compliance/12-Privacy-Notice-Draft-v0.1.md` (notice wording and contact channel), `docs/compliance/09-Threat-Model.md` (threats TM-13, TM-14, TM-15, TM-17, TM-24).

## 2. Recipient and processor register (status at 28 December 2026)

**Controller:** Hirushikanth Vidyanandan (product owner), established in Sri Lanka (`PRD` §3, §13, §16). Legal name/address **[OWNER/LEGAL INPUT]**.

| Ref | Service / role | Provider (state) | Target location | Personal data categories | Purpose | Agreement / TRA status |
|---|---|---|---|---|---|---|
| R-01 | Web/API compute hosting (e.g., `sin1` or equivalent; docs example only: Vercel Functions — **not selected**) | **Not selected** | Singapore | All request data in memory/transit; operational logs | Run app/API | No agreement; TRA-01 provisional |
| R-02 | PostgreSQL 16 database hosting (e.g., `ap-southeast-1` or equivalent; docs example only: Neon — **not selected**) | **Not selected** | Singapore | All primary database data (identity, financial, security, audit, privacy requests, erasure jobs) | Store primary data | No agreement; TRA-02 provisional |
| R-03 | Backup and PITR storage (may be part of R-02; confirm) | **Not selected** | Singapore (same region) | Full database copies (daily 30 days; PITR 7 days) | Recovery from failure | No agreement; TRA-03 provisional |
| R-04 | WORM erasure journal storage (Object Lock bucket) | **Not selected** | Singapore (same region) | Erasure journal object: opaque user ID, erased time, version (35-day retention) | Survive restores; stop resurrection | No agreement; TRA-04 provisional |
| R-05 | Logs/metrics and redacted error tracking | **Not selected** | Singapore target; any error-tracking egress must be confirmed and listed first | Redacted operational logs/metrics; scrubbed error context | Monitoring/alerts/diagnosis | No agreement; TRA-05 provisional |
| R-06 | Currency-rate data provider (Frankfurter v2 / CBSL source where published) | External service (not selected/contracted by Seer; docs name Frankfurter v2 + CBSL) | External (location TBD) | Currency pair and date only; **no user identifier** (`PRD` §13; `Arch` §2; `ADR-008`) | Exchange rates | Classification/agreement TBD — **legal confirm**; TRA-06 provisional |
| R-07 | Operator / controller break-glass access and any provider support access | Controller/operator; provider support TBD | Operator may access from outside Singapore; provider support location TBD | Incident-dependent (may include ledger, audit, identity data) | Exceptional support/investigation; break-glass MFA, time-limited, logged, no financial edits | Internal procedure TBD; TRA-07 provisional; provider support must be in agreement/subprocessor list |
| R-08 | CI pipeline | Owner-operated CI (not yet set up) | No production data; deploy credential only (`Security` §2.2) | None if rule holds | Build/test/deploy | Not a production processor if no production data; verify at M0/M7 |

**Register gaps:** provider identity, subprocessor list, actual regions, support-access locations, backup provider relationship (same as database or separate), and retention configuration are unknown until providers are selected and terms confirmed at M0 (`06` open gate 2/3). Update the data map and notice before any new recipient, region or subprocessor is used (`PRD` §13, §16; `ADR-015`).

## 3. Verified legal requirements for processor agreements

Verified from the PDPA No. 9 of 2022 and the Amendment Act No. 22 of 2025 (source links and retrieval date in §7):

- **s.21(1) controller duties:** use only processors that ensure appropriate technical and organisational measures to give effect to the Act and protect data-subject rights; ensure the processor is bound by a **contract or written law** setting out the **subject-matter and duration of the processing, nature and purpose, type of personal data, categories of data subjects, and the obligations of the controller**. (s.21(2) joint controllers not applicable on current facts.)
- **s.22(1) processor duties:** process only on the controller's **written instructions**; ensure personnel are bound by contractual obligations of confidentiality and secrecy with appropriate technical/organisational measures; **facilitate controller compliance audits, including inspections on written request**, taking into account the nature of processing and information available; on written instructions, **erase or return all personal data after completion of services**.
- **s.22(2):** a processor that fails to comply with s.22(1)(a) or determines purposes/means itself is **deemed a controller** for that processing.
- **s.22(3)–(4):** a sub-processor is subject to the same s.22 provisions; the processor remains **liable to the controller** for a sub-processor's performance. ("personnel" includes employees, consultants, agents, affiliates or contracted persons — s.22(5).)
- **s.10:** controller must ensure integrity and confidentiality by appropriate technical and organisational measures including encryption, pseudonymisation, anonymisation or access controls, or prescribed measures, to prevent unauthorised/unlawful processing or loss, destruction or damage.
- **s.23:** controller must notify the Authority of a personal data breach in the form, manner and within the period determined by rules; the Authority's rules determine notification circumstances, affected-data-subject notification and content. (Final rules not issued as at 28 Dec 2026; see §7.)
- **s.26 (replaced by Act No. 22 of 2025):** see §5.
- **Directives No. 1 of 2026 (dated 18 December 2026):** see §5; additional obligations include the enforceable data-subject rights condition in Directive 4(1)(c), the Directive 7 annual board report and the Directive 9 copy-to-Authority requirement.

These provisions commence on 1 January 2027 together with Part III (verified; §7). The owner has committed to readiness before that date (`PRD` §13, §14).

## 4. Processor agreement checklist (not contract text)

**Status key:** ☐ = not started/not evidenced; N/A = not applicable on current facts. All items are ☐ today because no provider is selected. Legal reviewer to confirm final clauses and governing law; this checklist is not a substitute for drafting.

| # | Requirement / clause | Basis | Status |
|---|---|---|---|
| 1 | Identify parties, controller instruction authority, term/duration, scope | s.21(1)(b); Directive 4(1)(b) | ☐ |
| 2 | Subject-matter, nature and purpose of processing; type of personal data; categories of data subjects | s.21(1)(b) | ☐ |
| 3 | Controller's obligations stated; processor acts only on documented written instructions (including transfer/security instructions) | s.21(1)(b); s.22(1)(a) | ☐ |
| 4 | Processor must not determine purposes/means or become a controller; no sale, marketing, profiling or secondary use | s.22(2); data minimisation (`PRD` §13) | ☐ |
| 5 | Confidentiality and secrecy obligations for all personnel, with appropriate technical/organisational measures | s.22(1)(b); s.22(5) | ☐ |
| 6 | Security measures: encryption at rest/in transit, access controls, least privilege, MFA for administrative access, logging/monitoring, secure development, physical security; confirm applicable certifications/audits without relying on marketing claims | s.10; s.22(1)(b) | ☐ |
| 7 | **Written, binding and enforceable** processor processing obligations under Directive 4(1)(b) | Directive 4(1)(b) | ☐ |
| 8 | **Expressly confer enforceable rights on data subjects** regarding the controller's/processor's processing obligations | Directive 4(1)(c) | ☐ — critical: standard provider DPAs may not include this |
| 9 | Compliance audits/inspections on written request; audit reports/evidence; regulator cooperation; assistance with TRA/DPIA/prior consultations | s.22(1)(c); s.24–25 | ☐ |
| 10 | Breach notification to controller **without undue delay**; proposed contractual deadline [OWNER/LEGAL: e.g., 24–48 hours]; support investigation, containment and notifications; no notifying Authority/data subjects without instruction unless legally required; draft rules treat processor breaches as controller breaches | s.23; `Arch` §9.4; draft breach rules rule 2 (proposal only) | ☐ |
| 11 | Assistance with data-subject rights requests and complaints within controller timelines | s.22; DPMP | ☐ |
| 12 | Sub-processors: prior written authorisation/notice, list, flow-down of equivalent obligations (security, confidentiality, audit, breach, rights, deletion, transfer), processor liability for sub-processor acts/omissions, right to object | s.22(3)–(4) | ☐ |
| 13 | Locations/region commitments: Singapore for production data, backups/PITR/backups in same region, no support access/remote access from another country without prior notice and controller approval; subprocessor locations listed | s.26; `ADR-015`; `PRD` §13, §16 | ☐ |
| 14 | Cross-border transfer instrument: agreement meeting Directive 4 conditions; no onward transfer without controller instruction/approved instrument; assist with Directive 7 annual report and Directive 9 copy to Authority | s.26(2); Directives 4, 7, 9 | ☐ |
| 15 | Return or erase personal data on written instruction at end of services; deletion of backups/replicas within stated period or confirmation of expiry; certificate of deletion; WORM/Object Lock retention for journal | s.22(1)(d); `PRD` §13 | ☐ |
| 16 | Data-breach/incident cooperation, forensics, evidence preservation; notification of government/law-enforcement requests unless prohibited | s.22; s.23; good practice | ☐ |
| 17 | Records of processing and retention; no unauthorised retention; retention limited to documented periods | s.12; s.9; s.22 | ☐ |
| 18 | Encryption key custody/management responsibilities; who can access keys/plaintext; logging of staff access | s.10; TRA | ☐ |
| 19 | DPO requirement applicable to processor/sub-processor where s.20 applies; provide DPO contact | s.20; Directive 8(b)(i) | ☐ |
| 20 | Cooperation with restore/erasure protocol (restore drills, journal read-back, no deletion of journal objects by backup account) | `Arch` §8–9; `ADR-011` | ☐ |
| 21 | Term, termination, suspension, survival of confidentiality/security/deletion obligations; liability/indemnity; insurance if available | Good practice / legal review | ☐ |
| 22 | Governing law and jurisdiction (Sri Lankan law preferred), third-party rights, notices; signed by authorised signatory | Legal review | ☐ |
| 23 | Evidence file: signed agreement, order form/DPA, subprocessor list, security documentation, certifications, TRA, legal review sign-off, renewal/review date | s.12; DPMP | ☐ |

**Controller-side checklist before sending production data:** provider selected and terms confirmed (M0 open gate 2); processor agreement signed containing items 1–20; subprocessor list reviewed; TRA approved; notice/data map updated with provider name/region; legal review confirms the Directive 4 agreement is adequate for that recipient; backup/PITR and Object Lock retention validated; breach contacts recorded; `PRD` §13 requirements satisfied.

**Provider due-diligence questions:** Where is data stored and processed, including backups, logs, error tracking, support and subprocessors? Is the region guaranteed/contracted? Can the provider's staff access plaintext/keys? What are encryption/key-management and MFA controls? What are breach-notification timelines? Does the provider offer a DPA with s.21/22 and Directive 4(1)(c) terms, or can it negotiate them? Does the provider's standard DPA permit Seer to conduct audits/inspections? What certification/audit reports exist (verify independently; do not repeat vendor claims in this draft)? What happens to data on plan/terms change or termination? Does the free tier permit commercial use, and does it have PITR/Object Lock and required retention? (from `Arch` §3, §9.5; `PRD` §14.)

## 5. Cross-border instrument selection and related obligations

### 5.1 Statutory position (verified from Act No. 9 of 2022 as replaced by Act No. 22 of 2025, s.26)

- **s.26(1):** a controller or processor may engage in cross-border data flows only where it ensures compliance with Part I, Part II and ss.20–25, as applicable.
- **s.26(2):** for that purpose the controller/processor must adopt such **instruments as may be specified by a directive issued by the Authority under s.33(c)** to ensure **binding and enforceable commitments of the recipient in the third country** to ensure appropriate safeguards to the rights of data subjects and remedies available under the Act.
- **s.26(3) derogations:** notwithstanding (1), cross-border flow may occur if: (a) data subject explicitly consented after being informed of possible risks; (b) necessary for performance of a contract with the data subject or pre-contractual measures at the data subject's request; (c) necessary for legal claims; (d) public interest as defined in Schedule I(g); (e) emergency threatening life/health/safety; (f) transit through Sri Lanka; or (g) other prescribed conditions.
- **s.26(4)–(5):** public authorities are restricted from cross-border flows of prescribed categories (not applicable to Seer).
- The 2025 amendment **removed the predecessor adequacy-decision route**; the operative section is now the instrument-based route above.

### 5.2 Selected instrument and Directives No. 1 of 2026 (issued 18 December 2026)

The project documents already select a **written data-transfer agreement with each overseas recipient**, supported by a documented transfer risk assessment (`PRD` §13; `ADR-009`; `06` M0 line 45). That maps to the **agreement** instrument in Directive 2(b), read with Directive 3(a)(ii) and Directive 4, of the Personal Data Protection (Instruments for Cross-Border Data Flows) Directives No. 1 of 2026.

Verified Directive content (source in §7):

- **Directive 2:** instruments for s.26(2) are (a) binding corporate rules (Directive 4); (b) **an agreement (Directive 4)**; (c) code of conduct (Directive 4); (d) binding certification scheme (Directive 4); (e) cross-border processing impact assessment (Directive 5).
- **Directive 3:** a controller/processor/sub-processor may transfer to a third-country recipient where the transferor and recipient are subject to BCRs or have entered into an agreement (3(a)); recipient complies with code of conduct or certification (3(b)); or transferor has carried out a cross-border processing impact assessment (3(c)), subject to s.26(3)–(5).
- **Directive 4(1):** BCRs, agreement, code of conduct or certification qualify only if they include **written, binding and enforceable controller's or processor's processing obligations** applicable to the recipient (4(1)(a)–(b)) **and expressly confer enforceable rights on data subjects** with regard to those obligations (4(1)(c)). Directive 4(2): certification schemes are those in the Schedule (e.g., Global CBPR, Europrivacy, certain GDPR-accredited schemes).
- **Directive 5:** a cross-border processing impact assessment must assess (a) relevant written law and enforcement mechanisms in the third country and (b) the recipient's binding/enforceable commitments, and reasonably conclude that the combination ensures appropriate safeguards and remedies. (This is a distinct instrument option; the "transfer risk assessment" in the PRD is supporting analysis that should cover the same factors.)
- **Directive 6:** direct processing in a third country must comply with controller/processor processing obligations.
- **Directive 7:** where personal data is transferred for further processing to a recipient in a third country to which the Act may not apply under s.2(1), the **board of directors or equivalent authority** of the controller/processor must ensure compliance with controller/processor obligations and applicable further-processing provisions, and be given an **annual report** on the steps taken. **This is a new obligation for the owner to operationalise** (who is the "board or equivalent authority" for a sole-owner controller — legal confirmation).
- **Directive 8:** "controller's processing obligations" include Part I/II and ss.20–25 obligations and the obligation to enter a **written, binding and enforceable agreement** for cross-border processing; "processor's processing obligations" include DPO designation under s.20 where applicable, s.22 compliance and a written binding enforceable agreement.
- **Directive 9:** a controller/processor/sub-processor engaged in a cross-border flow must provide the Authority a copy of the **instrument relied on** (where applicable) and any Directive 7 annual report, **if requested in writing** by the Authority.
- **Directive 10–11:** no limitation of obligations; definitions.

**Fallback rule (already in PRD §13):** if a recipient cannot use the selected agreement instrument, use another listed instrument **before** sending data (e.g., a valid code/certification under the Schedule, or a cross-border processing impact assessment under Directive 5 if legally confirmed), or do not use that recipient. Do not send production personal data until the signed agreement and legal confirmation are in place.

### 5.3 Open legal questions on the instrument

1. Confirm the selected transfer agreement satisfies every Directive 4(1)(b)/(c) condition, especially **expressly enforceable rights for data subjects** (third-party beneficiary or equivalent). If a provider's standard DPA lacks this, negotiate or use another instrument/recipient.
2. Confirm whether the Directives are effective/commenced as issued (dated 18 December 2026; the PDF text reviewed does not state a separate commencement provision) and whether any gazette/registration is required. **[NEEDS LEGAL CONFIRMATION]**
3. Confirm the derogations in s.26(3) are not relied on for routine hosting; relying on contract necessity (s.26(3)(b)) for routine hosting, security logging or backups is uncertain and inconsistent with the selected instrument route. **[NEEDS LEGAL CONFIRMATION]**
4. Confirm whether the "controller's processing obligations" reference to Part II (rights not yet commenced) affects the agreement scope before Part II commencement.
5. Establish how the controller documents the **Directive 7 annual report** to the board/equivalent authority and **Directive 9** response process (owner, template, date).
6. Confirm data-subject enforceable rights and third-party beneficiary / governing-law terms do not conflict with provider standard terms (e.g., US governing law).
7. Confirm no adequacy decision is available/needed under the amended s.26 (none identified; route removed).

## 6. Provisional transfer risk assessments (TRAs)

> **Status:** provisional planning assessments only. Every recipient/provider is unselected, so no TRA is final or approved. Each TRA must be completed with the actual provider's terms, subprocessors, locations and security evidence before production data. Sensitivity is high for financial data and credentials. "Risk" ratings are preliminary working judgements, not a formal legal opinion.

### 6.1 Cross-cutting assessments

- **Third-country law and enforcement (Singapore):** a formal assessment of Singapore law, enforcement mechanisms and remedies in light of Directive 5 criteria (if a cross-border processing impact assessment is used as the instrument) or to support the agreement TRA is **not performed here**. Legal reviewer to assess; no claims are made in this draft about the adequacy of Singapore law.
- **Onward transfers/subprocessors:** providers may use subprocessors or support staff outside Singapore; these must be disclosed, assessed and listed before data is sent. Risk: medium–high until provider subprocessor lists are reviewed.
- **Government/regulator access requests:** provider terms should require notification where lawful and challenge of overbroad requests; legal review required.
- **Key custody and encryption:** confirm encryption in transit/at rest and who controls keys for each provider; risk: high if provider can access plaintext or keys.
- **Free-tier and provider change risk:** provider may change region/terms or lack required PITR/Object Lock; mandatory controls are not waived by ADR-017 (`Arch` §3, §9.5); risk: medium–high until confirmed at M0.
- **Remote break-glass and support access:** controller/operator access from outside Singapore and any provider support access need logging, minimization and transfer review.

### 6.2 TRA-01 — Web/API compute hosting (Singapore)

| Field | Assessment (provisional) |
|---|---|
| Recipient / location | **[Not selected]**; target `sin1` or equivalent, Singapore |
| Data / subjects | All users; requests may contain ledger data, username, password (transient plaintext during auth), tokens in cookies/headers, drafts, privacy requests; logs redacted |
| Purpose / mechanism | Run API and serve web app; data in memory/transit; selected instrument: written agreement under Directives No. 1 of 2026 |
| Sensitivity / volume | High sensitivity; up to 1,000 registered users/50 concurrent design load |
| Key risks | Provider staff access to runtime/env secrets; request bodies/query strings in logs or error tracking; subprocessors/support outside Singapore; cold-start/timeout retry errors; provider breach exposing secrets or tokens |
| Required safeguards | Processor agreement with Directive 4(1)(c) rights; region commitment; no request-body logging; redaction/error-tracking config; MFA/least privilege for provider staff; secret management; breach notice; subprocessor list; no data transfer to other regions; secure cold-start/deploy |
| Residual risk (provisional) | **High until provider selected and controls verified**; medium after agreement/technical verification and M7 review |
| Approval status | **Not approved — provider not selected** |

### 6.3 TRA-02 — PostgreSQL database hosting (Singapore)

| Field | Assessment (provisional) |
|---|---|
| Recipient / location | **[Not selected]**; target `ap-southeast-1` or equivalent, Singapore |
| Data / subjects | All registered users; full database: identity, password hashes, financial ledger, drafts, security/rate-limit hashes, audit, privacy requests, erasure jobs |
| Purpose / mechanism | Store and query primary database; selected instrument: written agreement under Directives No. 1 of 2026 |
| Sensitivity / volume | Very high — complete financial histories + credential hashes; 1,000 users target |
| Key risks | Provider admin/DBA access to plaintext or backups; encryption/key custody; RLS/role misconfiguration at deployment; connection strings/credentials leak; subprocessors; region/backup location mismatch; government access requests; provider bug |
| Required safeguards | Agreement + Directive 4 rights; region/plan commitment; encryption at rest/in transit and key custody confirmation; provider access logging/MFA; least-privilege DB login roles (not provider admin by app); logical/role separation retained; no direct public DB access; backups encrypted and in-region; breach notification; subprocessor list; audit/security reports; trail/incident support |
| Residual risk (provisional) | **High until provider selected and controls verified**; medium after agreement/region/encryption/role review and M7 review |
| Approval status | **Not approved — provider not selected**; also depends on backup/PITR review (TRA-03) |

### 6.4 TRA-03 — Backup and PITR storage (Singapore)

| Field | Assessment (provisional) |
|---|---|
| Recipient / location | **[Not selected]** (may be the database provider or separate); Singapore same region |
| Data / subjects | All users; full database copies including deleted/erased profiles until backup expiry |
| Purpose / mechanism | Daily encrypted backups (30 days) and PITR (7 days; RPO ≤15 min; RTO ≤4 h incl. reconciliation); instrument: written agreement |
| Sensitivity / volume | Very high — copies of all data persist after erasure until expiry |
| Key risks | Unauthorised snapshot/backup access or public exposure; backup credential compromise; inability to delete/expire copies; restore resurrecting erased profiles (doc 09 TM-15); retention arithmetic (35 vs 37 days — `10` §8); cross-region replicas/subprocessors; restore without journal reconciliation |
| Required safeguards | Encryption; separate backup credential from app; backup account cannot delete WORM objects; region commitment; access control/logging; retention configured to 30d/7d and verified; restore drill + journal reconciliation before traffic; agreement/Directive 4 rights; breach notification; deletion/expiry confirmation |
| Residual risk (provisional) | **High until provider, retention and restore drill verified**; medium after |
| Approval status | **Not approved — provider not selected**; restore drill is M0/M6/M7 gate |

### 6.5 TRA-04 — WORM erasure journal storage (Singapore)

| Field | Assessment (provisional) |
|---|---|
| Recipient / location | **[Not selected]**; Singapore Object Lock bucket, outside primary DB/backups |
| Data / subjects | Erased users only; `{userId, erasedAt, version}` (or `journalVersion`) — pseudonymous identifier + erasure metadata |
| Purpose / mechanism | Durable journal to stop erased profiles returning after restore; Object Lock retention 35 days; read-back acknowledgement; written agreement |
| Sensitivity / volume | Lower than ledger but still personal/pseudonymous data; one object per erased user |
| Key risks | Object Lock not available/misconfigured on free tier; bucket not in Singapore; provider lifecycle deletes early/late; write succeeds but receipt lost; read-back unavailable; bucket credential compromise; retention shorter than backup/PITR window (`10` §8) |
| Required safeguards | Confirm Object Lock/versioning/35-day retention and region with provider terms; deterministic key; conditional create/idempotent retry; separate provider/credential from backups; no delete by backup account; read-back reconciler; lifecycle rule; agreement/Directive 4 rights; breach notice; alerting; M0/M6 drill proof |
| Residual risk (provisional) | **Medium–High until Object Lock semantics and retention verified**; low–medium after drills |
| Approval status | **Not approved — provider not selected** (`06` open gate 3) |

### 6.6 TRA-05 — Logs, metrics and redacted error tracking

| Field | Assessment (provisional) |
|---|---|
| Recipient / location | **[Not selected]**; logs/metrics targeted at Singapore; error-tracking and support locations must be confirmed |
| Data / subjects | Users/visitors; redacted operational data (request ID, route, status, latency, job name, count, outcome), hashed addresses in rate-limit/audit stores; error context scrubbed |
| Purpose / mechanism | Monitoring, alerting and diagnosis; selected instrument: written agreement |
| Sensitivity / volume | Medium if redaction holds; high if a misconfiguration leaks payees/notes/tokens/body/IPs |
| Key risks | Scrubbing failure; error-tracking provider sending data outside Singapore; provider subprocessors/support; raw access logs with IPs retained beyond 7 days; metrics beyond 90 days; correlation/re-identification; account compromise |
| Required safeguards | Configure scrubbers before enabling; DPA/agreement with Directive 4 rights; region commitment and subprocessor list; retention limits (raw logs ≤7 days, metrics ≤90 days; error-tracking retention TBD); access controls/MFA; no body logging; canary tests SEC-12; incident alerting |
| Residual risk (provisional) | **Medium** pending provider/regional configuration and SEC-12 test |
| Approval status | **Not approved — provider not selected** |

### 6.7 TRA-06 — Currency-rate provider (Frankfurter v2 / CBSL)

| Field | Assessment (provisional) |
|---|---|
| Recipient / location | Frankfurter v2 (and CBSL source where published); external location TBD |
| Data / subjects | Intended: no user personal data; currency pair and date only; no user identifier (`PRD` §13; `Arch` §2; `ADR-008`). Server-to-server request metadata (provider IP) likely not a data subject's personal data |
| Purpose / mechanism | Fetch exchange rates; classification as processor/recipient or non-personal-data transfer needs legal confirmation |
| Sensitivity / volume | Low if no identifiers are sent; high if future change adds identifiers or per-user requests |
| Key risks | Accidental inclusion of user identifiers in query/headers; provider terms change; manipulated/incorrect rates affecting estimates; outage/stale rates; rate-limit/abuse; legal uncertainty over classification |
| Required safeguards | Keep requests to pair/date; no user IDs/headers; validate responses; pinned CBSL source; stale/missing-rate presentation; provider interface replaceable; confirm terms/recipient classification; update data map/notice if any personal data is sent |
| Residual risk (provisional) | **Low–Medium** (classification uncertainty and provider dependency) |
| Approval status | **Not approved as a personal-data recipient; legal confirm whether agreement needed** (PRD §13 mentions processor agreements with rate providers — see `10` §8) |

### 6.8 TRA-07 — Remote operator break-glass and provider support access

| Field | Assessment (provisional) |
|---|---|
| Recipient / location | Controller/operator (Sri Lanka) accessing Singapore systems from outside Singapore; provider support staff location TBD |
| Data / subjects | Incident-dependent; potentially all users' ledger, audit, identity or configuration data |
| Purpose / mechanism | Exceptional support/investigation; MFA, time-limited, logged, no financial edits; provider support under agreement |
| Sensitivity / volume | High — privileged access to production data |
| Key risks | Excess scope/duration; credential compromise; unlogged access; support staff outside approved countries; absence of approval workflow; break-glass used for routine support |
| Required safeguards | Documented break-glass procedure and approval; MFA; least privilege/read-only; time limit; `ops.break_glass.access` audit and alert to controller; review after use; provider support access controlled/logged and listed; agreement clauses; legal review of cross-border access classification; no routine access |
| Residual risk (provisional) | **Medium–High until procedure defined and tested** |
| Approval status | **Not approved — procedure TBD** |

## 7. Gazette Extraordinary No. 2498/16 — commencement verification (as at 28 December 2026)

**Retrieval date for all sources below: 28 December 2026.** Verification was done for planning; it is not legal advice and not an exhaustive Gazette archive search.

### 7.1 Sources checked

| Ref | Source | URL | What was verified |
|---|---|---|---|
| S1 | Gazette Extraordinary No. 2498/16, English PDF (linked from DPA Gazettes page) | https://dpa.gov.lk/Gazet/2498-16_E.pdf | Order under s.1(3) PDPA No. 9 of 2022 by the President and Minister of Digital Economy, Colombo 13 July 2026, published 22 July 2026: appoints **January 01, 2027** for **Section 2, Section 3, Part I (Processing of Personal Data [extract reads "Personnel Data"]) and Part III (Controllers and Processors)**. One-page Gazette; "can be downloaded from www.documents.gov.lk". |
| S2 | DPA — Background of the Data Protection Law | https://dpa.gov.lk/background.php | Confirms 2498/16 (22 July 2026) appoints 1 Jan 2027 for s.2, s.3, Part I, Part III; "This is not the commencement date for the entire Act." As at 16 Nov 2026: no commencement dates appointed for Part II, Part IV or Part VII under commencement Orders reviewed; Part V in operation 17 July 2023 (Gazette 2341/59 of 21 July 2023); Parts VI, VIII, IX, X in operation 1 Dec 2023 (Gazette 2366/08 of 8 Jan 2024); Gazette 2427/34 of 14 March 2025 removed the previously appointed 18 March 2025 date for Parts I–III and VII; PDPA amended by Act No. 22 of 2025 certified 30 Oct 2025; s.1(3) as amended lets the Minister appoint dates by Gazette and repeals old s.1(4)–(5). |
| S3 | DPA — FAQs | https://dpa.gov.lk/faqs.php | A.4: "Sections 2 and 3, Part I (Processing of Personal Data), and Part III (Controllers and Processors) come into operation on that date [1 Jan 2027]." Also FAQ on DPO thresholds (no mandatory DPO for every controller), breach examples, retention/disposal, notices recommended in Sinhala and Tamil (H.7), 72h not stated in FAQ (draft rules only). |
| S4 | DPA — Gazettes page | https://dpa.gov.lk/gazettes.php | Lists latest related Gazette as 22/07/2026 No. 2498/16; earlier 2427/34, 2366/08, 2341/59. No later PDPA commencement Gazette listed on this page as at retrieval. |
| S5 | DPA — Data Protection Statement (privacy notice) | https://dpa.gov.lk/privacy-notice | "A gazette Order (Gazette Extraordinary No. 2498/16, dated 22 July 2026) sets 1 January 2027 as the date Section 2, Section 3, Part I and Part III of the PDPA come into operation. Part II (rights of data subjects) and Part VII (penalties) are not yet active...". Does not mention Part IV. |
| S6 | Personal Data Protection Act, No. 9 of 2022 (English PDF) | https://dpa.gov.lk/acts/Data%20Protection%20Act%20SL%20-%20English%20(2).pdf | Original Act text used for ss.10, 12, 17 (pre-amendment), 20–26, Schedule V etc.; amendments below take precedence. |
| S7 | Personal Data Protection (Amendment) Act, No. 22 of 2025 (English PDF) | https://dpa.gov.lk/acts/22-2025_E_251104_201549%20(1).pdf | Certified 30 October 2025. Amends s.1(3) (commencement by Minister Gazette); repeals s.12(2); amends s.17 (one month + up to two further months, max three months, notify before one month; free of charge); amends s.20 (Ministry/government department; guidelines for risk-of-harm category; DPO duties); amends ss.24–25 (DPIA on written Authority request; etc.); **replaces s.26** (compliance/instruments/derogations; removes adequacy route); inserts s.51A (Authority guidelines). |
| S8 | DPA — Directives page and Personal Data Protection (Instruments for Cross-Border Data Flows) Directives No. 1 of 2026 (English PDF) | https://dpa.gov.lk/directives.php and https://dpa.gov.lk/media/Personal%20Data%20Protection%20(Instruments%20for%20Cross-Border%20Data%20Flows)%20Directives%20No.%201%20of%202026.pdf | Directives dated **18 December 2026**, made under s.26(2) read with paragraphs of ss.32 and 33; lists five instruments, Directive 4 conditions (incl. enforceable data-subject rights), Directive 5 CPIA, Directive 7 annual board report, Directive 9 copy to Authority on request. |
| S9 | DPA — Guidelines & Downloads page and Draft Rules on Personal Data Breach Notifications (Draft 1.0, 1 October 2024) | https://dpa.gov.lk/guidelines and https://dpa.gov.lk/guid/DPA%20-%20%20PC%20Draft_Data%20Breach%20Notification%20Rules%20-%20V%201.0.pdf | Page still lists these as **Draft Rules for Public Consultation** (not final) as at 28 Dec 2026. Draft rule 3 (notify Authority unless unlikely/low risk), rule 4 (notify data subjects where high risk), rule 5 (within 72 hours after awareness, or reasons for delay), rule 6 (content), rule 9 (subject notification at same time), rules 10–14 (content/methods incl. public notice), rule 19 (records). |
| S10 | DPA — Draft Regulations on Scale/Magnitude and Qualifications of Data Protection Officer (Draft 1.0, 3 October 2024) | https://dpa.gov.lk/guid/DPA%20PC_Regulations%20on%20DPO%20V%201.0.pdf | Listed as draft on guidelines page. Draft para 2 thresholds: processing involving/estimated within 12 months 25,000+ data subjects; processing carried out by 20+ persons; other scale factors; draft qualification criteria. Not final. |
| S11 | DPA — Circulars page | https://dpa.gov.lk/circulars.php | Lists Circular No. 01/2026 (7 August 2026) on application of the PDPA in the **public sector**; not directly applicable to a private controller such as Seer, not relied on here. |

### 7.2 Verified vs unverified vs needs-legal-confirmation

| Item | Status | Basis / caveat |
|---|---|---|
| Gazette Extraordinary No. 2498/16 published 22 July 2026; order dated 13 July 2026; appoints **1 January 2027** for **s.2, s.3, Part I (ss.4–12) and Part III (ss.20–26)** | **VERIFIED** | S1 Gazette PDF text; S2, S3 confirm. Note s.12(2) repealed by Act 22/2025 before commencement, so Part I commences with s.12 as amended (no s.12(2)). |
| The Gazette is **not** commencement of the whole Act | **VERIFIED** | S1 (names only specified provisions); S2 ("not ... entire Act"); S5. |
| Part V in operation from 17 July 2023 (Gazette 2341/59 of 21 July 2023); Parts VI, VIII, IX, X from 1 December 2023 (Gazette 2366/08 of 8 January 2024); Gazette 2427/34 of 14 March 2025 removed the 18 March 2025 date for Parts I, II, III, VII | **VERIFIED (from DPA Background page)** | S2; underlying Gazette PDFs not individually re-extracted in this review. |
| Personal Data Protection (Amendment) Act No. 22 of 2025 certified 30 October 2025 | **VERIFIED** | S7 PDF cover/text; S2. |
| As at 28 December 2026, no commencement dates found for **Part II (rights), Part IV (solicited messages) or Part VII (penalties)** | **VERIFIED as far as DPA site/pages show; NOT EXHAUSTIVELY VERIFIED** | S2 states as at 16 Nov 2026 no dates under Orders reviewed; S4 gazettes page shows no later commencement Gazette; S5 says Part II and Part VII "not yet active" (silent on Part IV). Not checked against the complete documents.gov.lk archive; recheck before launch. |
| Directives No. 1 of 2026 issued by DPA dated 18 December 2026 (five instruments; Directive 4 enforceable data-subject rights; Directive 7 annual board report; Directive 9 copy on request) | **VERIFIED (PDF text and DPA Directives page)** | S8. Effectiveness/gazette publication/transition not stated in the reviewed text → **NEEDS LEGAL CONFIRMATION**. |
| Amended s.26 removes the adequacy-decision route and requires instruments specified by Directive | **VERIFIED** | S7 s.10 replacing s.26; S8. No adequacy decision was identified; absence of a finding is not proof none exists, but the route is no longer in s.26. |
| Breach notification rules: 72-hour Authority notification, same-time high-risk subject notification, records | **DRAFT ONLY — NOT LAW as at 28 Dec 2026** | S9 Draft 1.0 (1 Oct 2024) still listed as draft. s.23 duty commences 1 Jan 2027 with Part III, but form/manner/period await final rules. |
| DPO thresholds: 25,000 data subjects / 20 persons | **DRAFT ONLY — NOT LAW** | S10 draft regulations. |
| Authority guidelines determining s.20(1)(b)(iii) risk categories | **NOT FOUND as at 28 Dec 2026** | DPA guidelines page (S9) lists only the items above; legal confirm/no final guidelines identified. |
| PDPA applies to Seer (territorial scope under s.2; controller established in Sri Lanka) | **Verified text of s.2 and docs' assumption; application to specific facts NEEDS LEGAL CONFIRMATION** | S2/S6: Act applies to processing wholly/partly in Sri Lanka or by controllers/processors domiciled/ordinarily resident/incorporated in Sri Lanka; s.2 commences 1 Jan 2027. Not a legal opinion. |
| Whether the written agreement instrument satisfies s.26/Directive 4 for each selected provider; whether Directives commenced; whether contract-necessity derogation available for routine hosting; whether provider support/break-glass access is a transfer | **NEEDS LEGAL CONFIRMATION** | See §5.3, §6. |
| Provider terms, regions, Object Lock, PITR, subprocessors, encryption/key custody, certifications | **NOT VERIFIED — providers not selected** | No provider claims made or relied on in this draft. |
| Whether a later Gazette between 16 Nov and 28 Dec 2026 was published outside the DPA pages | **UNVERIFIED** | Recheck documents.gov.lk/Gazette and DPA before launch (`PRD` §16; `06` M0/M7). |

### 7.3 Finding

The existing V0.2 statement in `PRD` §13 (and `ADR-009`) is consistent with the verified sources as at 28 December 2026: **Gazette Extraordinary No. 2498/16 (22 July 2026) brings sections 2 and 3, Part I (ss.4–12 as amended) and Part III (ss.20–26) into operation on 1 January 2027**; no commencement date for Parts II, IV or VII was found in the DPA sources reviewed. Since the V0.2 documents were written, the DPA has issued **Directives No. 1 of 2026 dated 18 December 2026** (S8), which add the Directive 4(1)(c) enforceable-rights condition and the Directive 7 annual-report/Directive 9 copy-on-request obligations — the V0.2 documents should be updated to reflect these before launch (owner/legal review). Breach rules and DPO regulations remain in draft on the DPA site.

## 8. Open items and owner/legal actions

| # | Action | Owner | Needed by |
|---|---|---|---|
| 1 | Select providers; confirm plans/prices, free-tier commercial use, Singapore region, PITR/backup retention, Object Lock/35-day retention and accepted sleeping limits; record paid fallback if needed | Owner | M0 (open gate 2) |
| 2 | Obtain and review each provider's DPA/terms, subprocessor list, security documentation and certifications; verify independently (no reliance on marketing claims) | Owner + legal | Before production data |
| 3 | Negotiate/sign processor agreements containing §4 checklist, especially Directive 4(1)(c) enforceable data-subject rights; if impossible, use another listed instrument or do not use recipient | Owner + legal | Before production data |
| 4 | Complete each TRA (§6) with real provider facts; decide TRA approver and review date | Owner + legal | Before production data |
| 5 | Confirm Directive status/effective date; legal opinion on the agreement instrument, permissible derogations, and cross-border classification of break-glass/provider support access | Legal | Before production data |
| 6 | Establish Directive 7 annual board/equivalent-authority report and Directive 9 Authority-request response process | Owner | Before first transfer / before launch |
| 7 | Update data map and privacy notice with provider names, subprocessor list, countries and contact details before use | Owner | Before production data |
| 8 | Confirm rate provider classification and whether a processor agreement is needed (PRD §13 wording conflict) | Legal | Before launch |
| 9 | Recheck Gazette/PDPA status (incl. documents.gov.lk) and final breach rules/DPO regulations before launch and at annual review | Owner | M0/M7 and annually |
| 10 | Resolve 35-day journal/job vs 30+7-day backup retention (`10` §8) | Owner + technical/legal | Before launch |
| 11 | Confirm whether any provider logs/error tracking leave Singapore; if so list as subprocessor, update notice/data map, add transfer agreement/TRA | Owner | Before enabling |
| 12 | Keep evidence file: signed agreements, TRAs, legal sign-off, provider terms versions, review dates | Owner | Ongoing |

*End of draft — 28 December 2026. This document does not constitute legal advice.*
