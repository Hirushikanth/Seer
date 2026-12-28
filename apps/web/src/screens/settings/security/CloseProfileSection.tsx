import { Alert } from '../../../components/Alert';

const SECTION_CLASSES =
  'space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';

// Close profile entry point: explains what closing does, but offers no control until the
// profile deletion feature is completed in M6. There is deliberately no button that pretends
// to work.
export function CloseProfileSection() {
  return (
    <section aria-labelledby="security-close-heading" className={SECTION_CLASSES}>
      <div>
        <h2 id="security-close-heading" className="text-lg font-semibold">
          Close profile
        </h2>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Closing a profile asks for your current password, a recent password confirmation and a
          clear warning. The profile is then suspended for a 30-day grace period, and every
          session, trusted device and recovery code is revoked. During the grace period, signing
          in with your password cancels the deletion, restores access and issues fresh recovery
          codes. At the end of the grace period your profile and data are erased, audit identity
          is scrubbed, and backups expire within 35 days of erasure. Data is never partially
          erased.
        </p>
      </div>
      <Alert variant="info" title="Not available yet">
        Closing a profile is not available on this screen yet. It will be added with the profile
        deletion feature in a later update. To ask about erasure now, use the privacy contact form
        on the privacy notice page.
      </Alert>
    </section>
  );
}
