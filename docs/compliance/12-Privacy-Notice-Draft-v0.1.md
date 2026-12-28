# Seer — Privacy Notice (Draft v0.1) and Privacy Contact Channel Proposal

**Owner:** Hirushikanth Vidyanandan (Product Owner) · **Status:** Draft for owner-led legal review — not legal advice · **Version:** 0.1 (draft, not published) · **Date:** 28 December 2026

> **Draft for owner-led legal review — not legal advice.** This is a draft public-facing privacy notice and contact-channel proposal. It has not been reviewed by a lawyer and must not be published as legal text until the bracketed fields are completed and the owner-led legal review is done. It describes the planned V0.2 practices, some of which are not implemented yet (marked in the drafting notes, not in the public text).

---

## Part A — Draft privacy notice (public text)

# Seer Privacy Notice

**Version:** 0.1 (draft) · **Effective date:** [OWNER/LEGAL INPUT — e.g., launch date, not earlier than legal review] · **Last updated:** [OWNER/LEGAL INPUT]

## 1. Who we are

Seer is an expense tracker and double-entry bookkeeping service for adults (18 or over). The controller responsible for your personal data is:

- **[OWNER/LEGAL INPUT: legal name of controller, e.g., Hirushikanth Vidyanandan, trading as Seer]**
- **[OWNER/LEGAL INPUT: registered/postal address, Sri Lanka]**
- Privacy contact: use the web form at **[OWNER/LEGAL INPUT: privacy page URL]** or write to **[OWNER/LEGAL INPUT: privacy email alias and/or postal address]**.
- Data Protection Officer: **[OWNER/LEGAL INPUT: "We have not appointed a statutory Data Protection Officer; our privacy contact handles privacy questions." OR name/contact if one is appointed]**.

## 2. What Seer does and does not collect

Seer is designed to collect as little personal data as possible.

**We collect:**

- **Your account:** a username and password (we store only a password hash, never your password); your reporting currency, time zone, date/number/theme preferences and default account; your confirmation that you are 18 or over; and the versions of the terms and this notice you accepted.
- **Your financial records:** accounts, transactions, postings, payees, notes, tags, categories, budgets, manual exchange rates, corrections, reversals/refunds and saved drafts that you enter.
- **Security and recovery data:** hashes of session tokens, trusted-device tokens and recovery codes; trusted-device name/platform; device-reset request records; failed sign-in/recovery attempt counts and rate-limit records using keyed hashes of your username and network address; and timestamps such as last seen/expiry.
- **Idempotency records:** temporary records (7 days) used to prevent a retried request from creating a duplicate entry; they can include the response to your request.
- **Audit records:** who did what, when, outcome, request ID, a keyed hash of the network address, and short allow-listed metadata. Audit records do not include your free text, amounts, passwords, tokens or codes. Your identity is removed from audit records when your profile is erased.
- **Privacy contact requests:** if you use our public privacy form or contact our privacy address, the contact details you give us and your message. You do not need an account to contact us.
- **Operational logs:** redacted logs and metrics (request ID, route, status, latency, job name, count, outcome) used to run and secure the service.

**We do NOT collect or ask for:** your email address, phone number, real name, date of birth, bank credentials, bank connections, bank or card numbers, government identifiers, or special-category data. We do not use third-party advertising, analytics or tracking scripts on the Seer app.

**Important about free text:** payee, notes, tags, names and the privacy message box are free text that you control. Please do **not** enter other people's sensitive or special-category data (for example health, biometric, political, religious or genetic information), passwords, documents or medical records. Seer is not a password manager, document store or medical record.

## 3. Why we use your data and our lawful basis

| What we use | Why | Lawful basis (PDPA Schedule I) [LEGAL CONFIRM wording] |
|---|---|---|
| Username, password hash, settings, 18+ affirmation, accepted terms/privacy versions | Provide your account, keep it secure and record what you accepted | Performance of a contract; compliance with a legal obligation |
| Accounts, transactions, payees, notes, tags, budgets, manual rates, categories, corrections, drafts | Provide the expense tracker, balances, reports and exports you ask for | Performance of a contract |
| Sessions, trusted devices, recovery codes, reset requests, sign-in/recovery attempt and rate-limit data | Keep your account secure, prevent abuse and allow account recovery without email or phone | Our legitimate interests (security, fraud/abuse prevention, network and information security) |
| Idempotency records | Prevent duplicate entries when a request is retried | Performance of a contract |
| Audit records | Accountability, security investigations and protecting the service | Our legitimate interests |
| Privacy contact requests | Respond to your privacy questions, requests or complaints without needing an account | Compliance with a legal obligation; our legitimate interests |
| Erasure job records and the erasure journal | Prove that your data was erased and stop it returning after a restore | Compliance with a legal obligation; our legitimate interests |
| Backups and recovery copies | Recover the service if something goes wrong | Our legitimate interests |

We do not use your data for marketing or advertising, and we do not sell it. **[OWNER/LEGAL INPUT: confirm "do not sell" and whether any other uses/legal disclosures need to be listed.]** We do not make automated decisions about you or profile you.

## 4. Who we share it with and where it is processed

We do not share your data with other users. Seer has no public profile and no administrator inside the app who can read your ledger, reset your password, or see your recovery codes.

We use service providers (processors) to run Seer. They process data on our instructions under written contracts. Our current providers and locations are:

| Provider / role | Where | What they process |
|---|---|---|
| Web/API hosting: **[OWNER/LEGAL INPUT — provider name]** | Singapore | Requests and data needed to run the app |
| Database hosting: **[OWNER/LEGAL INPUT — provider name]** | Singapore | All data stored in the Seer database |
| Backup and point-in-time recovery: **[OWNER/LEGAL INPUT — provider name]** | Singapore | Encrypted backup copies |
| Erasure journal storage (Object Lock/WORM): **[OWNER/LEGAL INPUT — provider name]** | Singapore | Opaque user ID, erasure time and version only (35-day retention) |
| Logs, metrics and redacted error tracking: **[OWNER/LEGAL INPUT — provider name(s)]** | **[OWNER/LEGAL INPUT — Singapore or other country]** | Redacted operational data; no ledger amounts, payees, notes, passwords or tokens |
| Currency-rate data: Frankfurter v2 / Central Bank of Sri Lanka source where published | External service | Currency pair and date only — **no user identifier is sent** |

Our list of sub-processors is available at **[OWNER/LEGAL INPUT — URL or "on request"]** and is updated before any new recipient or country is used. **[OWNER/LEGAL INPUT if required: "We may also disclose data if required by law."]**

**International transfers:** Seer's servers, database, backups, erasure journal and logs are intended to be located in **Singapore**, outside Sri Lanka. Where your personal data is transferred outside Sri Lanka, we rely on a written data-transfer agreement with each overseas recipient under section 26 of the Personal Data Protection Act and the Authority's Personal Data Protection (Instruments for Cross-Border Data Flows) Directives No. 1 of 2026, supported by a documented transfer risk assessment. Production personal data is not sent to a recipient until that agreement is signed and legally reviewed. **[LEGAL CONFIRM final wording and whether break-glass access from outside Singapore needs separate disclosure.]**

**Why we can be contacted without email:** We do not hold your email address or phone number. That is why warnings and notices appear inside the app (for example, a banner if someone requests a trusted-device password reset) and why our public privacy form and address are separate from user accounts.

## 5. How long we keep data

| Data | How long we keep it |
|---|---|
| Your account and financial records (including payees, notes, tags, budgets, manual rates, categories) | Until you close your profile and the 30-day grace period ends; we then erase it |
| Saved drafts | Deleted 90 days after they were last updated (or when you post/delete them, or on erasure) |
| Sessions | 7 days without activity or 30 days total, whichever is sooner; expired/revoked records purged within 30 days |
| Trusted devices | 90 days unused; expired/revoked records purged within 30 days |
| Recovery codes | Until used or replaced/revoked (no expiry); old/used records purged on erasure **[LEGAL CONFIRM: add exact purge policy once decided]** |
| Device reset requests | Closed requests purged within 30 days |
| Failed sign-in/recovery attempts, sign-in delay buckets and rate-limit records | 30 days (sign-in buckets also after 30 minutes idle); stored as keyed hashes |
| Idempotency records | 7 days |
| Audit records | 12 months; your actor/target identity is removed when your profile is erased |
| Privacy contact requests | 12 months after receipt |
| Erasure job records and external erasure journal | 35 days after erasure acknowledgement (journal held under Object Lock retention) |
| Daily backups | 30 days |
| Point-in-time recovery copies | 7 days |
| Redacted raw provider access logs (if produced) | Deleted within 7 days; aggregate metrics kept no longer than 90 days |
| Error-tracking data | **[OWNER/LEGAL INPUT — confirm retention period; do not publish until fixed]** |

**[LEGAL/OWNER: resolve the backup/journal 35-day vs 30+7-day inconsistency in `10` §8 before publishing this table.]**

## 6. How we keep your data safe

- Passwords are hashed with Argon2id; we never store your password in readable form. Session, device and recovery tokens/codes are stored only as hashes (recovery codes with a secret pepper).
- Sessions expire after 7 days of inactivity and 30 days in total; sensitive actions require you to re-enter your password recently.
- We use HTTPS/HSTS, a strict Content Security Policy, CSRF protection, `HttpOnly` session cookies, and no third-party scripts on the app.
- Your data is isolated in the database with row-level security and least-privilege database roles. No in-app operator can read your ledger, reset your password or see your recovery codes; any exceptional break-glass access needs multi-factor authentication, is time-limited, logged and does not allow editing financial records.
- Audit events are append-only and exclude free text and secrets. Backups are encrypted. When you set a password, we reject passwords that contain your username or match a small built-in list of obvious passwords; we do not check passwords against downloaded breached-password lists.
- **Keep your username and recovery codes safe.** Because we hold no email or phone, we cannot reset your password for you. If you lose your password, every recovery code and every trusted device, you cannot recover your account. If someone has your remembered device, they can request a reset that takes effect after 48 hours unless you sign in, use a recovery code, or cancel from an existing session; a banner appears in your active sessions.

## 7. Your choices and rights

You can manage most things yourself:

- **Access and copy:** download your data from settings as a JSON file or a ZIP of CSV files. The export includes your data and the exchange-rate rows used and does not include password, session or device secrets. **[OWNER/LEGAL: confirm export contents wording once finalised.]**
- **Correct:** posted financial records are not edited in place; you correct a mistake using the correction flow (a reversal plus a replacement) or edit settings/drafts where available. For anything else, contact us.
- **Delete/close your profile:** from settings, using your current password, a recent password re-entry and the confirmation phrase. This starts a **30-day grace period**: you are signed out, your sessions, trusted devices and recovery codes are revoked, and only signing in with your password during the 30 days cancels deletion. After the grace period the profile is suspended and erased using a recorded journal → erase → acknowledgement process.
- **What remains after erasure:** backups expire on their retention schedule (daily copies 30 days, point-in-time recovery 7 days); the erasure journal and erasure job record remain for 35 days; audit records remain without your identity for up to 12 months; privacy contact requests are separate and expire after 12 months; hashed rate-limit/attempt records expire within 30 days. We do not keep your ledger after erasure.
- **Other requests:** to access, correct, erase, object, restrict or otherwise exercise your rights, or to withdraw consent where we rely on consent, use the privacy contact channel (section 1). We do not currently rely on consent for account processing. We respond in writing without undue delay and within **one month** of receiving your request. For complex requests or multiple requests we may extend by up to **two further months** (maximum three months total) and will tell you before the first month ends. Requests are **free of charge** (except as allowed by Authority rules). If we refuse a request, we will give reasons unless the law prohibits it and tell you how to appeal to the Data Protection Authority.
- **Rights under Sri Lankan law:** the Personal Data Protection Act gives rights (including access, withdrawal of consent, objection, rectification/completion, erasure and review of certain automated decisions) once the relevant Parts are in force. As at **[OWNER/LEGAL INPUT — date]**, the Authority's published status is that Part II (data-subject rights) has not yet commenced; we offer the features above now and will update this notice as the law comes into force. **[LEGAL CONFIRM whether to include this status sentence in the public notice.]**

## 8. Cookies and similar technologies

We use a necessary session cookie (`__Host-seer_session`) to keep you signed in. We do not use advertising, analytics or third-party tracking cookies, and we do not load third-party fonts or scripts on the Seer app. **[OWNER/LEGAL: confirm final cookie list, including any trusted-device storage mechanism, before publication.]**

## 9. Children

Seer is for adults aged 18 or over. We ask you to confirm your age at sign-up and store the time of that confirmation; we do not verify it and we do not knowingly collect data from children. Contact us if you believe a child has created an account.

## 10. Complaints

If you are unhappy with how we handle your data, please contact us first at the privacy contact channel in section 1 so we can try to resolve it. You also have the right to complain to the **Data Protection Authority of Sri Lanka**:

- Data Protection Authority, First Floor, Block 5, Bandaranaike Memorial International Conference Hall (BMICH), Bauddhaloka Mawatha, Colombo 07, Sri Lanka
- Email: info@dpa.gov.lk · Phone: +94 (0)112697241 · Website: www.dpa.gov.lk
- **[OWNER/LEGAL: confirm current Authority complaint route/form before publishing.]**

## 11. Changes to this notice

We will publish the current version here and at sign-up/settings and record the version you accepted. [OWNER/LEGAL: describe how we will tell you about material changes and whether you will be asked to accept a new version; mechanism TBD.]

**Current version:** 0.1 (draft) · **Effective:** [OWNER/LEGAL INPUT]

---

## Part B — Privacy contact channel proposal

**Proposal (for owner/legal review):**

1. **Public web form:** `POST /api/v1/privacy-requests` at a published page (e.g., `/privacy/contact`) linked from the privacy notice, signup and settings. It requires no account, only `contact` (1–200 chars) and `message` (1–4000 chars); same-origin `Origin`; rate limit 5 per address per hour; returns 202. It stores an immutable row in `privacy_requests` for 12 months; no read/edit/delete API; `privacy.request.submit` audit event (`07`; `DB` §5.12).
2. **Published address:** a privacy contact email alias at the service domain and/or a Sri Lankan postal address. **[OWNER/LEGAL INPUT — final email/postal address; do not invent one.]** The address should be monitored by the assigned privacy contact and secured (MFA, no forwarding outside approved processors without review).
3. **Privacy page:** publish the current notice and link to `GET /api/v1/meta/legal` versions; include the DPA complaint details and the contact channel.
4. **Handling:** assign the privacy contact (§1); read requests through a defined, least-privilege, audited workflow (gap in `10` §8 and `11` §5.4 — owner decision before launch); respond within one month (extension up to two further months); keep a response register; do not ask for passwords or recovery codes.
5. **No account linking:** the form must never create, require or reveal a user account, and should not ask for a username. Do not encourage users to include sensitive data in messages.
6. **Versioning:** notice version string recorded at signup (`users.privacy_notice_version`, immutable) and served by `GET /meta/legal`; future notice changes need a defined re-acceptance/communication mechanism (TBD — `10` §8).

## Part C — Drafting notes, open fields and verification (not for publication)

- **Draft status:** version 0.1, 28 December 2026, for owner-led legal review; not legal advice; do not publish until legal review and implementation tests are complete.
- **Fields needing owner/legal input:** controller legal name/address; privacy email/postal address/URL; DPO statement/contact; provider names/regions/subprocessor list URL; confirmation of "no sale"/legal disclosures; error-tracking retention; export contents wording; cookie/trusted-device storage list; effective date/version; update/re-acceptance mechanism; complaint route confirmation; final date/status sentence for Part II; final backup/journal retention.
- **Law check for the draft text:** Schedule V of the PDPA lists information to provide at collection: controller identity/contact; DPO contact where applicable; purposes and legal basis; legitimate interests where relied on; categories of personal data; withdrawal of consent where consent is the basis; recipients/third parties; cross-border transfer information; retention period or criteria; existence/procedure for rights; right to complain to the Authority; whether provision is a statutory/contractual requirement and consequences of failure; automated decision-making/profiling. This draft covers those items; **legal reviewer to confirm final wording and any additional mandatory content** (https://dpa.gov.lk/acts/Data%20Protection%20Act%20SL%20-%20English%20(2).pdf, Schedule V, retrieved 28 December 2026).
- **DPA FAQ note:** the DPA FAQ recommends notices be available in Sinhala and Tamil for understanding (retrieved 28 December 2026, https://dpa.gov.lk/faqs.php, topic H.7). The V0.2 PRD assumes the interface is English only (`PRD` §16); **owner/legal decision** whether to translate the notice into Sinhala and Tamil (recommended by the DPA FAQ, not stated as mandatory in the FAQ wording). If translated, keep versions consistent.
- **Law status as at 28 December 2026:** Gazette Extraordinary No. 2498/16 (22 July 2026) appoints 1 January 2027 for ss.2–3, Part I and Part III; no commencement date found for Part II, Part IV or Part VII (DPA sources, doc 13 §7). The notice should not overstate that all rights are already statutory; legal review of the status sentence is needed.
- **Practices not yet implemented:** privacy page, export, deletion/erasure, provider agreements/transfers, DPO/privacy contact assignment, retention purges and breach runbook are planned (M0–M7). The notice must be published only when the described practices are in place; the DPMP/launch checklist should verify implementation before publishing.
- **Free-text cautious wording:** "do not enter other people's sensitive data" matches `PRD` §12; the notice also should not imply Seer never receives special-category data if users type it into free text (draft says "we do not ask for" and warns users).
- **No invented provider claims:** provider table placeholders must be completed with the selected processors from `13` once selected; do not name examples (Vercel/Neon) as if chosen.

*End of draft — 28 December 2026. This document does not constitute legal advice.*
