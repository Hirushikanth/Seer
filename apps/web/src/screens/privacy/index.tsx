import { useRef, type MouseEvent } from 'react';
import { ErrorState, Link, LoadingState } from '../../components';
import { useLegalVersions } from '../../lib/meta';
import { PrivacyRequestForm } from './PrivacyRequestForm';

// Controller identity placeholders are intentionally obvious and MUST be filled by the owner
// before launch; nothing here invents a company name, email address or postal address.
export const CONTROLLER_NAME_PLACEHOLDER = '[CONTROLLER NAME — owner to fill before launch]';
export const CONTROLLER_CONTACT_PLACEHOLDER = '[CONTROLLER CONTACT — owner to fill before launch]';
export const CONTROLLER_ADDRESS_PLACEHOLDER = '[CONTROLLER ADDRESS — owner to fill before launch]';
export const PRIVACY_CONTACT_ADDRESS_PLACEHOLDER =
  '[PRIVACY CONTACT ADDRESS — owner to fill before launch]';

const INVENTORY: readonly {
  readonly data: string;
  readonly purpose: string;
  readonly basis: string;
  readonly retention: string;
}[] = [
  {
    data: 'Username, password hash, settings, 18-or-over affirmation, accepted terms and privacy notice versions',
    purpose: 'Provide and secure the account',
    basis: 'Contract; legal compliance',
    retention: 'Until erasure of the profile',
  },
  {
    data: 'Accounts, transactions, payees, notes, tags, budgets, manual rates, categories, drafts',
    purpose: 'Provide the tracker',
    basis: 'Contract',
    retention: 'Until erasure; abandoned drafts expire after 90 days without update',
  },
  {
    data: 'Sessions, trusted-device hashes, recovery-code hashes, sign-in and recovery-code attempt data, sign-in buckets, rate-limit hashes (keyed hashes of usernames and network addresses)',
    purpose: 'Security, abuse prevention, recovery',
    basis: 'Legitimate interests',
    retention:
      'Active rows while needed; attempt, bucket and rate-limit rows purged after 30 days, sign-in buckets after 30 minutes idle; expired or revoked session and device rows purged within 30 days',
  },
  {
    data: 'Idempotency records',
    purpose: 'Prevent duplicate financial entries',
    basis: 'Contract',
    retention: '7 days',
  },
  {
    data: 'Privacy contact requests (contact string, message and received time)',
    purpose: 'Respond to data-subject and privacy enquiries without a user account',
    basis: 'Legal obligation; legitimate interests',
    retention: '12 months after receipt, then purged',
  },
  {
    data: 'Audit events (actor and target identity, action, outcome, request ID, hashed network address, allow-listed metadata, time)',
    purpose: 'Accountability and security investigations',
    basis: 'Legitimate interests',
    retention: '12 months; actor and target identity scrubbed at erasure',
  },
  {
    data: 'Erasure job rows',
    purpose: 'Prove journal, erase and acknowledgement steps',
    basis: 'Legal obligation and legitimate interests',
    retention: 'Completed job purged 35 days after acknowledgement',
  },
  {
    data: 'Backups',
    purpose: 'Recovery from failure',
    basis: 'Legitimate interests',
    retention: 'Daily copies 30 days; point-in-time recovery 7 days',
  },
  {
    data: 'Erasure journal (opaque user ID, journal version and time)',
    purpose: 'Stop erased profiles returning after a restore',
    basis: 'Legal obligation and legitimate interests',
    retention: '35 days after erasure, then deleted from the WORM store',
  },
];

const RETENTION_SUMMARY: readonly string[] = [
  'Profile, account and ledger data: kept until the profile is erased.',
  'Drafts: kept until posted or discarded; abandoned drafts expire after 90 days without update.',
  'Idempotency records: 7 days.',
  'Security attempt, bucket and rate-limit rows: purged after 30 days; sign-in buckets after 30 minutes idle; expired or revoked session and device rows within 30 days.',
  'Privacy contact requests: 12 months after receipt, then purged.',
  'Audit events: 12 months; actor and target identity are scrubbed at erasure.',
  'Erasure job rows: completed jobs are purged 35 days after acknowledgement.',
  'Backups: daily copies 30 days; point-in-time recovery 7 days.',
  'Erasure journal: 35 days after erasure, then deleted from the WORM store.',
];

const LINK_CLASSES =
  'font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400';

const SECTION_CLASSES = 'space-y-3';
const SECTION_HEADING_CLASSES = 'text-lg font-semibold';

export interface PrivacyScreenProps {
  readonly signedIn: boolean;
}

// Public privacy page (#/privacy): versioned plain-language notice drafted from PRD section 13
// and its data inventory, with clearly marked controller placeholders and the public privacy
// contact form. Rendered without a session (and reachable while signed in).
export function PrivacyScreen({ signedIn }: PrivacyScreenProps) {
  const legal = useLegalVersions();
  const mainRef = useRef<HTMLElement>(null);

  const skipToMain = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    mainRef.current?.focus();
    mainRef.current?.scrollIntoView?.();
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <a
        href="#main-content"
        onClick={skipToMain}
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-emerald-700 focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        Skip to main content
      </a>
      <header className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="text-lg font-semibold tracking-tight">Seer</span>
          <nav aria-label="Privacy page" className="flex flex-wrap items-center gap-4 text-sm">
            {signedIn ? (
              <Link to="/dashboard" className={LINK_CLASSES}>
                Back to Seer
              </Link>
            ) : (
              <>
                <Link to="/signin" className={LINK_CLASSES}>
                  Sign in
                </Link>
                <Link to="/signup" className={LINK_CLASSES}>
                  Create an account
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main
        ref={mainRef}
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-3xl flex-1 space-y-8 px-4 py-8 focus:outline-none"
      >
        <header className="space-y-2">
          <p className="text-xs font-semibold tracking-[0.3em] text-emerald-700 uppercase dark:text-emerald-400">
            Privacy
          </p>
          <h1 className="text-3xl font-semibold tracking-tight">Privacy Notice</h1>
          <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-900">
            {legal.isPending ? (
              <LoadingState label="Loading current notice version…" />
            ) : legal.isError ? (
              <ErrorState
                error={legal.error}
                title="Could not load the current notice version"
                onRetry={() => void legal.refetch()}
              />
            ) : legal.data !== undefined ? (
              <p>
                Current notice version:{' '}
                <strong className="font-semibold">{legal.data.privacyNoticeVersion}</strong> · Terms
                of Service version:{' '}
                <strong className="font-semibold">{legal.data.termsVersion}</strong>
              </p>
            ) : (
              <LoadingState label="Loading current notice version…" />
            )}
          </div>
        </header>

        <article className="space-y-8">
          <section aria-labelledby="privacy-overview-heading" className={SECTION_CLASSES}>
            <h2 id="privacy-overview-heading" className={SECTION_HEADING_CLASSES}>
              Overview
            </h2>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              Seer is a personal finance tracker. This notice explains in plain language what
              personal data Seer collects, why we collect it, how long we keep it, who receives it,
              and the rights you have under Sri Lanka&rsquo;s Personal Data Protection Act, No. 9 of
              2022 (as amended by Act No. 22 of 2025).
            </p>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              Seer collects no email address, phone number, real name or bank credentials. The
              service is for adults aged 18 or over.
            </p>
          </section>

          <section aria-labelledby="privacy-controller-heading" className={SECTION_CLASSES}>
            <h2 id="privacy-controller-heading" className={SECTION_HEADING_CLASSES}>
              Who is responsible for your data
            </h2>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              The product owner operates Seer as the data controller under the Act. The controller
              has no in-app support override and cannot read your ledger, password or recovery
              codes through the application.
            </p>
            <dl className="grid gap-2 rounded-lg border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900 sm:grid-cols-[minmax(0,10rem)_1fr]">
              <dt className="text-slate-600 dark:text-slate-400">Controller name</dt>
              <dd className="font-medium">{CONTROLLER_NAME_PLACEHOLDER}</dd>
              <dt className="text-slate-600 dark:text-slate-400">Controller contact</dt>
              <dd className="font-medium break-words">{CONTROLLER_CONTACT_PLACEHOLDER}</dd>
              <dt className="text-slate-600 dark:text-slate-400">Controller address</dt>
              <dd className="font-medium break-words">{CONTROLLER_ADDRESS_PLACEHOLDER}</dd>
            </dl>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              The controller is established in Sri Lanka. Production processing, storage, backups
              and logs are targeted at Singapore.
            </p>
          </section>

          <section aria-labelledby="privacy-inventory-heading" className={SECTION_CLASSES}>
            <h2 id="privacy-inventory-heading" className={SECTION_HEADING_CLASSES}>
              What we collect, why and how long we keep it
            </h2>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              We collect only the data needed to run the tracker, secure your account and meet our
              legal duties. We do not sell personal data, and Seer uses no advertising,
              third-party analytics or tracking.
            </p>
            <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
              <table className="w-full min-w-[44rem] border-collapse text-left text-sm">
                <caption className="sr-only">
                  Personal data inventory with purposes, lawful bases and retention periods
                </caption>
                <thead className="bg-slate-100 dark:bg-slate-900">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      Data
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      Purpose
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      Lawful basis
                    </th>
                    <th scope="col" className="px-3 py-2 font-semibold">
                      Retention
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white dark:divide-slate-800 dark:bg-slate-950">
                  {INVENTORY.map((row) => (
                    <tr key={row.data}>
                      <td className="px-3 py-2 align-top">{row.data}</td>
                      <td className="px-3 py-2 align-top">{row.purpose}</td>
                      <td className="px-3 py-2 align-top">{row.basis}</td>
                      <td className="px-3 py-2 align-top">{row.retention}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-labelledby="privacy-retention-heading" className={SECTION_CLASSES}>
            <h2 id="privacy-retention-heading" className={SECTION_HEADING_CLASSES}>
              How long we keep data
            </h2>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              We keep personal data only while it is needed for the purpose described above or to
              meet a legal obligation. Retention periods run from the relevant event (for example
              receipt of a privacy request or completion of erasure). Automated jobs purge expired
              rows, and expiry is also checked when data is read or written so a delayed purge
              never serves stale rows.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-slate-700 dark:text-slate-300">
              {RETENTION_SUMMARY.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="privacy-recipients-heading" className={SECTION_CLASSES}>
            <h2 id="privacy-recipients-heading" className={SECTION_HEADING_CLASSES}>
              Who receives your data
            </h2>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              Recipients are limited to our service providers for hosting, the database, backup and
              object storage, and logs. Exchange rates come from Frankfurter v2 and, for LKR pairs,
              the Central Bank of Sri Lanka source where Frankfurter publishes it. We send no user
              identifiers to the rate provider. The subprocessor list records any other country
              before data is sent there.
            </p>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              We record processor agreements with our hosting, database, backup and rate providers
              and maintain a list of sub-processors.
            </p>
          </section>

          <section aria-labelledby="privacy-transfers-heading" className={SECTION_CLASSES}>
            <h2 id="privacy-transfers-heading" className={SECTION_HEADING_CLASSES}>
              Transfers outside Sri Lanka
            </h2>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              Hosting, database, backup, object storage and logs are targeted at Singapore. Where
              personal data is transferred outside Sri Lanka, we rely on a written data-transfer
              agreement with each overseas recipient using the instrument permitted by section 26
              of the Act and the Authority&rsquo;s Personal Data Protection (Instruments for
              Cross-Border Data Flows) Directives No. 1 of 2026, supported by a documented transfer
              risk assessment.
            </p>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              We do not send production personal data to a recipient until its agreement is signed
              and legal review confirms that this instrument applies. If a recipient cannot use
              it, we use another listed instrument or do not use that recipient.
            </p>
          </section>

          <section aria-labelledby="privacy-rights-heading" className={SECTION_CLASSES}>
            <h2 id="privacy-rights-heading" className={SECTION_HEADING_CLASSES}>
              Your rights
            </h2>
            <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-slate-700 dark:text-slate-300">
              <li>
                <strong className="font-semibold">Access.</strong> Ask what personal data we hold
                about you and request a copy.
              </li>
              <li>
                <strong className="font-semibold">Correction.</strong> Ask us to correct inaccurate
                personal data. You can change your account details and settings in the app; posted
                entries are corrected with a reverse-and-replace correction rather than edited.
              </li>
              <li>
                <strong className="font-semibold">Erasure.</strong> Ask us to erase your profile and
                personal data. You can send this request using the contact form below; self-service
                closing of a profile is being added to Settings in a later update.
              </li>
              <li>
                <strong className="font-semibold">Restriction and objection.</strong> Ask us to
                restrict or object to how we process your personal data.
              </li>
              <li>
                <strong className="font-semibold">Portability.</strong> Ask for a copy of the data
                you gave us in a structured, commonly used format. Signed-in users can export their
                data as JSON or as a ZIP of CSV files from the security settings, including the
                exchange-rate rows used.
              </li>
              <li>
                <strong className="font-semibold">Withdrawing consent.</strong> Where we rely on
                your consent, you can withdraw it at any time. Most processing is based on
                contract, legal obligation or legitimate interests.
              </li>
              <li>
                <strong className="font-semibold">Right to complain.</strong> You have the right to
                complain to the Data Protection Authority of Sri Lanka (the Authority) about how we
                handle your personal data. Contact details for the Authority are published by the
                Authority. You can also contact us first using the form or address below.
              </li>
            </ul>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              To exercise your rights, use the privacy contact form below or write to the privacy
              contact address. No account is needed. We aim to answer requests within one month,
              with the extension allowed by the amended Act.
            </p>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              Under Gazette Extraordinary No. 2498/16, sections 2 and 3, Part I and Part III take
              effect on 1 January 2027. As at 16 November 2026 the Authority had not appointed
              commencement dates for Part II, Part IV or Part VII; Seer builds for those duties now
              and the commencement status is rechecked before launch.
            </p>
          </section>

          <section aria-labelledby="privacy-adults-heading" className={SECTION_CLASSES}>
            <h2 id="privacy-adults-heading" className={SECTION_HEADING_CLASSES}>
              Adults only and sensitive data
            </h2>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              Seer is for adults aged 18 or over. Do not use it to store special-category data about
              other people. Payee, notes and tags are free text you control: keep passwords,
              recovery codes, card PINs, full card numbers and private documents out of them. Seer
              is not a password manager or document store.
            </p>
          </section>

          <section aria-labelledby="privacy-changes-heading" className={SECTION_CLASSES}>
            <h2 id="privacy-changes-heading" className={SECTION_HEADING_CLASSES}>
              Changes to this notice
            </h2>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              We version this notice. The current version is shown at the top of this page, and
              sign-up records the terms and privacy notice versions you accept. When the notice
              changes, its version identifier changes.
            </p>
          </section>

          <section
            id="privacy-contact"
            aria-labelledby="privacy-contact-heading"
            className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 id="privacy-contact-heading" className={SECTION_HEADING_CLASSES}>
              Privacy contact form
            </h2>
            <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">
              Use this form for privacy questions or to exercise your rights. No account or sign-in
              is needed. You can also write to:{' '}
              <strong className="font-semibold break-words">
                {PRIVACY_CONTACT_ADDRESS_PLACEHOLDER}
              </strong>
            </p>
            <PrivacyRequestForm />
          </section>
        </article>
      </main>
    </div>
  );
}
