# Breach Notification Runbook

**Scope:** Personal-data breach identification, containment, reportability assessment, notification to the Data Protection Authority under section 23 and notice to affected users through the in-app/public route.

**Normative sources:** `docs/planning/01-PRD.md` §13 (privacy duties; closing a profile; in-app notice because no email is held); `docs/planning/03-System-Architecture.md` §9.4; `docs/compliance/11-DPMP-Records.md` §6 (the full draft runbook, roles, register template and source references); `docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md` §7 (commencement and draft-rules status); ADR-009.

**Legal status — read before relying on any deadline:** Sri Lanka's Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025) commences sections 2–3, Part I and Part III (including **s.23** breach notification) on **1 January 2027**. The **form, manner and period** are set by Authority rules; as at 28 December 2026 the Authority's website lists only **Draft** Personal Data Breach Notification Rules (Draft 1.0, 1 October 2024) for consultation. The draft proposes **72-hour** Authority notification and same-time notification of high-risk data subjects. Those timings are **proposed, not final law** — the controller's legal reviewer must confirm the final rules, the DPA reporting route and the data-subject notification method **before launch** (M7). This runbook is an operational procedure, not legal advice.

## 1. Alert: breach notification

**Trigger:** any confirmed or reasonably suspected personal-data breach — accidental or unlawful access, disclosure, loss, alteration, destruction or damage of personal data. Examples in Seer: database or backup/snapshot exposure; credential/session/token theft; stolen employee/operator device with credentials; misdirected export or privacy-request response; provider breach; exfiltration through an injection flaw; accidental publication; a journal/integrity failure (erasure not honoured, journal lost or tampered) that leaves personal data retained or resurrected beyond its retention; unexplained break-glass access to ledger/identity data. Low-risk incidents are still recorded and assessed; when in doubt, assess.

**Detection today (no sink):** escalation from any other runbook alert (backup/PITR failure, erasure job incident, token/session incident, 429/credential-stuffing with compromise, break-glass access, 5xx with data exposure); provider breach notices; user reports via the public privacy contact form/address (`privacy_requests`, read only through break-glass); security review/scan findings; law-enforcement or regulator contact.

**First response:** start the procedure below immediately; the controller is the incident lead. Do not wait for full certainty — the steps below run in parallel where possible.

**Escalation:** incident lead = **controller (product owner)**; **legal reviewer** for reportability and notification wording/routes; **privacy contact** for Authority liaison and data-subject communications (assignments are DPMP open items); **provider contact** for processor-side breaches (each processor agreement must require notification without undue delay, with a contractual deadline to be set); deputy **[TBD]** — DPMP open item.

## 2. Step-by-step procedure

Timings marked *proposed* follow the DPMP §6.4 draft and draft rules; the s.23 **duty** commences 1 January 2027, the period awaits final rules.

| Step | Timing | Actions | Output |
|---|---|---|---|
| 1. Detect and open | Immediately | Record time of awareness, reporter/source, initial facts. Open a breach register entry (ID, date/time discovered, systems/data affected). Preserve logs, audit events, database state and provider notices as evidence. | Breach register entry opened; evidence preserved |
| 2. Triage | Within hours; aim < 24 h | Determine: is personal data involved (ledger, identity/credentials, drafts, audit, privacy requests, backups, journal)? Confidentiality, integrity or availability? Categories and approximate number of users; sensitivity (financial data, credential material); whether data is encrypted and accessible; what remains exposed. Initial severity | Preliminary assessment note |
| 3. Contain and remediate | Immediately, in parallel with triage | Revoke sessions (`DELETE /sessions/{id}` or mass revocation via `app_auth`, [auth-security.md](auth-security.md) §3.2); revoke trusted devices and unused recovery codes; rotate affected secrets/keys and database credentials ([auth-security.md](auth-security.md) §3.3, [worker-jobs.md](worker-jobs.md) §7); suspend the affected route/feature; rotate provider/API credentials; isolate an exposed backup/bucket; restore from a clean, reconciled state if needed ([backup-restore.md](backup-restore.md) §7). Follow provider incident contacts; log every action. Do not destroy evidence. | Containment log; audit events; no destruction of needed evidence |
| 4. Assess reportability and risk | Aim < 24 h; before any deadline | Decide whether a breach occurred or is reasonably likely; the risk threshold; whether high risk to rights/freedoms; whether Authority and/or data-subject notification is required under s.23 and final rules. Legal adviser reviews; document reasoning | Risk assessment and decision record (reportable Y/N, recipients, reasons) |
| 5. Notify the Authority | s.23 duty from 1 Jan 2027; draft rules propose **within 72 hours** after awareness (or reasons for delay) — confirm final rules | Submit in the form/manner required by the final rules through the DPA route confirmed with the legal reviewer; include the information available at the time per draft rule 6 (nature/timing; categories of data and data subjects; approximate number affected; controller/privacy-contact details; likely consequences; risk assessment summary; manner of data-subject notification; measures taken/proposed; truth/certification statement). If information is not yet known with confidence, say so and continue investigating; submit amendments promptly if material facts change. | Submitted notification + acknowledgement; copy in breach register |
| 6. Notify affected data subjects | Draft rules: where the breach is likely to result in **high risk** to rights/freedoms, notify at the **same time** as the Authority | Seer holds **no email address or phone number**, so direct individual notice is not normally possible. Use the **in-app notice route** for users who can sign in and the **public website/privacy-notice route** where direct notification is not feasible (draft rules 11–14 allow public notification in specified cases). See §3. | Published notice, in-app message text, dates, channels; legal confirmation that the method is acceptable without email/phone |
| 7. Record | Ongoing; at closure | Keep a written record of every breach (confirmed and suspected): facts, causes, risk assessment, decisions, actions, notifications (Authority and users), remediation, evidence references. Retention period of breach/complaint registers **[OWNER/LEGAL DECISION]**. | Breach register entry complete + evidence pack |
| 8. Post-incident review | Within a reasonable period after closure (proposed ≤ 30 days) | Root cause; control gaps; test and runbook updates; ROPA/privacy-notice/data-map updates; supplier actions; input to the annual DPMP review; awareness actions. | Post-incident report; updated DPMP/threat model/runbooks |

**Processor breach:** a breach at a processor or sub-processor is treated as a breach for the controller (draft rule 2). Trigger the provider's incident contact, require investigation details and remediation, record the notice time against the contractual deadline, and assess reportability with legal.

## 3. In-app notice route (no email or phone)

Seer collects no email address, phone number, real name or bank credentials (PRD §13), and the interface is English-only. There is no push/email/phone warning capability and no bulk-notification feature in the M6 application. Delivery of an affected-user notice is therefore a controlled content/deploy action by the controller:

1. **Draft the notice content** per draft rule 10: nature of the breach and its timing; categories and approximate number of affected users; privacy-contact/DPO details; likely consequences; measures taken/proposed; steps users should take (for example change the password, review account activity, watch for phishing, regenerate recovery codes); further-information URL. Keep it plain language.
2. **Choose the channels:**
   - **In-app notice:** publish a notice behind sign-in and/or on the sign-in screen as a banner/notice, deployed with the web app so every user who signs in sees it. Because revoked users must sign in again after containment, target the sign-in screen as well as the post-sign-in app shell.
   - **Public notice:** publish the same (or a case-specific) notice on the public privacy-notice page/site for users who cannot sign in or for the public-notification cases permitted by the draft rules.
3. **Legal confirmation:** the legal reviewer confirms the selected method is acceptable given no email/phone channel and the final rules, before or at publication (not after the deadline).
4. **Do not include** affected users' personal data, usernames, ledger details or exploit details that would increase risk in any public notice; do not publicly attribute blame; do not contact the attacker; do not promise remedies without legal advice.
5. **Record** the exact notice text/version, channels, publication time and who approved it in the breach register. Update promptly if material new information emerges.

An in-app notice that requires a code change (new banner/notice version) follows the normal change process and must not weaken CSP, privacy or authentication controls.

## 4. Authority notification steps

1. **Before launch (M7):** recheck the Gazette and DPA website for final breach notification rules, the Authority's reporting form/route and any threshold guidance; record the confirmed route and deadline in the DPMP and this runbook; run a tabletop exercise.
2. **On an incident:** with the legal reviewer, prepare the draft-rule-6 content in §2 step 5; submit via the confirmed Authority route (portal/form/address recorded in the breach register); keep the acknowledgement and copy of the submission.
3. **Follow-up:** submit amendments promptly when material information changes; respond to Authority queries; notify affected users at the same time where high risk and the method is confirmed.
4. **If the deadline is near and facts are uncertain:** send a preliminary notification with what is known and state what remains under investigation; do not miss a deadline waiting for full certainty.

## 5. Breach register fields (DPMP §6.5)

Breach ID · date/time discovered · reported by · systems/data affected · categories and approximate number of data subjects (or range) · data categories (ledger, identity, credentials, privacy requests, backups/journals, audit) · facts/timeline · containment/remediation actions · risk assessment and rationale · reportable to Authority (Y/N, date notified, reference, copy location) · data-subject notification decision/method/date · processor involvement · root cause · corrective actions and owner · closure date · retention review date.

## 6. Do not

- Wait for full certainty if a deadline is near (use preliminary notification and amend).
- Publicly attribute blame; include affected users' personal data in a public notice; promise remedies without legal advice.
- Delete logs, audit events, backups or journal objects needed for the investigation; audit events are append-only and journal objects are needed for restore reconciliation.
- Contact the attacker.
- Hand-edit audit events, erase jobs or privacy data to "clean up" the incident; all state changes go through the documented worker/eraser protocols or approved containment procedures.
- Describe the M6 filesystem `JournalStore` as WORM in any notification or evidence record — it is not immutable until the hosted Object Lock bucket exists (ADR-018).

## 7. Resolution and verification

- Reportability decision recorded (with legal review); Authority notification submitted and acknowledged where required (or reasoned decision recorded why not).
- Affected-user notice published via the in-app/public route where high risk, with legal confirmation; notice version and channels recorded.
- Containment verified (revoked sessions fail with 401; rotated secrets live; exposed route/credential closed; restored data reconciled and zero-residual where applicable).
- Breach register entry complete with evidence pack; post-incident review completed within the proposed 30 days; runbook/DPMP/threat model updates and actions tracked.
