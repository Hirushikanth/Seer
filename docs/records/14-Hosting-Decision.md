# Seer — Hosting Decision (M0, ADR-017)

**Owner:** Hirushikanth Vidyanandan · **Status:** Owner decision recorded 28 December 2026; provisioning, accounts and restore drill NOT yet done · **Planning baseline:** V0.2

This record captures the M0 hosting decision for the gate "Confirm hosting under ADR-017" (`docs/planning/06-Implementation-Plan.md`, open gate 2; `docs/planning/03-System-Architecture.md` section 3). It complements the V0.2 documents; it does not change ADR-017. All provider facts below were checked against provider documentation on 28 December 2026 and must be re-verified before production data is loaded.

## 1. Owner decision

The owner selected the free-first, compliant-tier stack built on the same providers as the owner's earlier Tally project:

**Render Free web + Render Cron + Neon Launch (PostgreSQL 16, Singapore) + AWS S3 Object Lock (Singapore).** No Vercel.

| Role | Service | Region / configuration | Estimated cost (USD / month, 28 Dec 2026) |
|---|---|---|---|
| Web + API (same origin) | Render Free Web Service (Docker/Node; SPA served same-origin alongside the NestJS API) | Render **Singapore**; sleeps after 15 min idle, ~30–60 s cold start accepted under ADR-017; 750 instance-hours, 512 MB / 0.1 CPU | **$0** |
| Scheduled worker | Render Cron Job (runs the worker entrypoint and exits; daily single-run cadence permitted by ADR-017; 12 h max run; no public endpoint triggers jobs) | Render **Singapore** | **$1.00** (minimum per cron service; every 5 min ≈ $1.38) |
| PostgreSQL 16 | Neon **Launch** plan (not Free): project region `aws-ap-southeast-1`; history window set to **7 days**; scheduled daily snapshot retention **30 days** (2,592,000 s); scale-to-zero; spending limit set | **Singapore** `aws-ap-southeast-1` | **≈ $16–26** (compute $0.106/CU-hr; 0.25 CU always-on ≈ $19.35; scale-to-zero lower; storage $0.35/GB-mo, history $0.20/GB-mo, snapshots $0.09/GB-mo) |
| Erasure journal (WORM) | AWS S3 bucket in `ap-southeast-1`; Versioning + **Object Lock** enabled at creation; default retention **Compliance mode, 35 days**; Block Public Access; SSE; lifecycle rule for noncurrent versions after 35 days; IAM journal-writer role limited to `s3:PutObject` on `erasure/*` (no delete, no retention bypass) | **Singapore** `ap-southeast-1` | **< $0.10** (S3 Standard $0.025/GB-mo, PUT $0.005/1,000 — third-party tracker; confirm in AWS calculator) |
| **Total** | | | **≈ US$17–29/month** |

No accounts have been created, no provider settings changed, no cost incurred yet.

## 2. Mapping to ADR-017 and M0 requirements

| Requirement (doc reference) | Verdict at decision time | Basis / open item |
|---|---|---|
| Commercial use permitted (`06` M0; `03` §9.5) | **Open** | Render Free commercial-use wording and log/telemetry region are not explicit in provider docs. Neon/AWS are paid commercial services — check DPAs. Confirm or move Render web to Starter ($7/mo). |
| Compute in `sin1` / equivalent (`03` §3) | **Pass** | Render Singapore region for web and cron. |
| PostgreSQL 16 in `ap-southeast-1` / equivalent | **Pass** | Neon supports PG16; project pinned to `aws-ap-southeast-1`. |
| Encrypted daily backups, 30 days (`03` §8, `06` M0) | **Pass on paper; drill required** | Neon Launch scheduled snapshots up to 35 days, set 30 days; AES-256 at rest. Backup/snapshot storage region not stated in Neon docs — **open item**. |
| PITR 7 days, RPO ≤ 15 min | **Pass on paper; drill required** | Neon Launch history window up to 7 days (set to 7 days); continuous WAL restore to any millisecond timestamp; restore to new branch/isolated instance. Launch has no SLA (Scale has). |
| RTO ≤ 4 h incl. erasure reconciliation | **Pass on paper; drill required** | Restore-to-new-branch is near-instant; reconciliation runbook must be executed in the first restore drill. |
| Object Lock/WORM 35 days in Singapore | **Pass on paper; drill required** | AWS S3 `ap-southeast-1` Object Lock Compliance mode, bucket default retention, versioning. Verify read-back acknowledgement and retention semantics in the drill. |
| Logs in region or listed subprocessor | **Open (legal)** | Render/Neon/AWS logging regions and support access not fully verified; list any out-of-region processing as subprocessor in the data map/notice before production data. |
| Sleeping free tier + scheduled job trigger (`ADR-017`) | **Pass** | Render free web sleep accepted; Render Cron is the trigger (paid, $1 min); daily single-run erasure permitted by ADR-017; no public job endpoint. |
| Argon2id benchmark on chosen host (`06` M1 gate) | **Open (M1)** | 512 MB fits 2 × 64 MiB hashes, but 0.1 CPU must be benchmarked; move API to Render Starter ($7/mo) if it fails. |
| Processor agreements + s.26 transfer instrument (`docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md`) | **Open (legal)** | Owner-led legal review; Directives No. 1 of 2026 (18 Dec 2026) obligations must be reflected. |
| Retention arithmetic: 35-day WORM journal vs 30-day daily backups + 7-day PITR (37 days) | **Open (architecture/legal)** | Raised in `docs/compliance/10-Data-Map-and-Retention.md` §gaps; a restore at day 36–37 could resurrect an erased profile after the journal entry expired. Resolve before provisioning. |

## 3. Rejected alternatives (recorded for the M0 gate)

| Option | Why rejected |
|---|---|
| **Tally's exact $0 stack** (Vercel Hobby SPA + Render Free API + Neon Free) | Vercel Hobby is non-commercial only and Hobby content may be used for AI/ML training (Vercel Terms §§3–4); Neon Free offers only a 6-hour history window, no backup schedules and 1 manual snapshot; no WORM Object Lock bucket exists in the $0 stack. Reusing it in Seer would break hard ADR-017 gates and require amending accepted docs. Tally itself runs this stack and has never paid, but Seer's accepted requirements are stricter. |
| **Vercel Pro SPA + Render API** (~$37–49/mo) | Compliant but adds $20/mo; same-origin Render web+SPA is sufficient and cheaper. |
| **Always-on Render Starter web** (~$24–35/mo) | Viable fallback if Argon2id benchmark fails on 0.1 CPU or Render Free commercial terms/log region cannot be confirmed. |
| **AWS RDS PostgreSQL 16** (~$22–24/mo) | Best-documented in-region backups but more AWS ops/VPC complexity; Neon Launch is cheaper and sufficient on paper. |
| **Cloudflare Workers Free** | 10 ms CPU / 128 MB per invocation; scheduled handlers unplaced (no Singapore pin); cannot run NestJS/Argon2id. |
| **Supabase Free / Pro** | Free has no backups/PITR and pauses after 1 week inactivity; Pro gives 7-day backups only and PITR costs +$100/mo. |
| **Render Free Postgres** | Expires after 30 days; no backups. |
| **Fly.io Free / Developer PG** | 1-day backup only, no PITR; $5 credit likely exceeded by app + DB in `sin`. |
| **Railway Free** | No cron, no region choice, sleeping DB; backup schedules Pro+ only. |
| **Netlify Free** | Function region selection Pro/Enterprise only (default Ohio, US). |
| **Koyeb** | No free compute tier. |
| **Aiven Free / small paid tiers** | Single backup/no PITR or PITR < 7 days; 7-day tier $180+/mo. |
| **Backblaze B2 / Scaleway / Cloudflare R2 / Supabase Storage / Wasabi** | No Singapore region (B2, Scaleway) / no guaranteed Singapore location + no S3 Object Lock (R2) / no WORM (Supabase Storage) / no free tier (Wasabi: 30-day trial only, $7.99/TB, 1 TB minimum). |

## 4. Owner actions needed before provisioning

1. **Accounts & billing (owner-created):**
   - **Render**: account + payment method (needed for the paid cron job), Singapore workspace.
   - **Neon**: account + payment method on **Launch** plan; create project with **PostgreSQL 16** in **AWS Asia Pacific (Singapore) `aws-ap-southeast-1`**.
   - **AWS**: root account with MFA and budget alarm; IAM admin for setup; journal bucket + scoped IAM writer role.
2. **Close open items before production data:** Neon backup/history/snapshot residency in Singapore; Neon/Databricks DPA and subprocessor list; Render Free commercial-use permission and log region (or upgrade to Starter); AWS S3 Singapore pricing; resolve the 35 vs 37-day retention gap; complete processor agreements and s.26 transfer risk assessments (`docs/compliance/13-Processor-Agreements-and-Transfer-Assessment.md`); confirm Directives No. 1 of 2026 status and applicability.
3. **Operational choices:** cron cadence (daily single-run vs every 5 min after M6); Neon compute sizing/scale-to-zero and spending limit; S3 SSE-S3 vs SSE-KMS (extra ~$1/mo for KMS key).
4. Do not load production data until the first restore drill is recorded and the M0 deliverable gate is satisfied.

## 5. Provisioning and first restore drill (to run once accounts exist)

1. **Database (Neon Launch, PG16, `aws-ap-southeast-1`):** project + owner/migration credential separate from runtime logins; runtime login roles each member of exactly one NOLOGIN role (`app_user`, `app_auth`, `lifecycle_worker`, `eraser`, `audit_maintenance`); TLS required; history window 7 days; daily snapshot schedule with 30-day retention; record subprocessors/region.
2. **Compute (Render, Singapore):** Free web service serving web + API same-origin; env group for secrets; confirm `__Host-` cookie works over Render TLS and cold-start client timeout/retry behaviour; paid Cron Job running the worker entrypoint and exiting.
3. **Erasure journal (AWS S3, `ap-southeast-1`):** bucket with Versioning + Object Lock at creation; default retention Compliance 35 days; Block Public Access; encryption; lifecycle for noncurrent versions at 35 days; journal-writer role `s3:PutObject` on `erasure/*` only; no `s3:BypassGovernanceRetention`.
4. **Backup/PITR drill** (M0 gate; repeat at M6/M7): seed staging with synthetic data and a real erasure journal object; restore a point-in-time branch into an isolated instance within the 7-day window and verify pre-loss state; confirm a timestamp older than 7 days is refused; restore a scheduled snapshot older than 7 days and verify integrity; verify 30-day retention.
5. **WORM verification:** `GetObjectRetention` shows `COMPLIANCE` and RetainUntilDate ≈ write time + 35 days; `DeleteObject` with journal-writer and admin/root credentials (and with `--version-id`) is denied; shortening retention/mode is denied; overwrite keeps the locked version; lifecycle does not delete before 35 days.
6. **Reconciliation:** point staging worker at restored isolated DB + same S3 bucket; re-apply each journal entry; verify zero residual erased profiles; log `ops.backup.restore`; record journal count, re-erased count, `zero_residual`, elapsed RTO and observed RPO, backup region confirmation, S3 retention evidence, operator and date. Attach to the M0 deliverable gate.

## 6. Source evidence (retrieved 28 December 2026)

- Render: https://render.com/pricing · https://render.com/docs/free · https://render.com/docs/cronjobs · https://render.com/docs/regions
- Neon: https://neon.com/pricing · https://neon.com/docs/introduction/plans · https://neon.com/docs/introduction/backups · https://neon.com/docs/guides/backup-restore · https://neon.com/docs/introduction/regions · https://neon.com/docs/postgresql/postgres-version-policy · https://neon.com/docs/security/compliance
- AWS S3 Object Lock: https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html · AWS RDS PITR: https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html
- Rejected-stack sources: https://vercel.com/legal/terms · https://vercel.com/docs/plans/hobby · https://developers.cloudflare.com/workers/platform/limits/ · https://supabase.com/pricing · https://www.backblaze.com/docs/cloud-storage-object-lock · https://developers.cloudflare.com/r2/reference/data-location/ · https://www.backblaze.com/docs/cloud-storage-data-regions
- Pricing and terms change; re-verify each figure before provisioning and before loading production data.
