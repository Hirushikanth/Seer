import { Link } from '../../../components';
import { ChangePasswordSection } from './ChangePasswordSection';
import { CloseProfileSection } from './CloseProfileSection';
import { DeviceResetSection } from './DeviceResetSection';
import { ExportSection } from './ExportSection';
import { RecoveryCodesSection } from './RecoveryCodesSection';
import { SessionsSection } from './SessionsSection';
import { TrustedDevicesSection } from './TrustedDevicesSection';

const LINK_CLASSES =
  'rounded-sm text-sm font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400';

// Security settings (#/settings/security): change password, regenerate recovery codes,
// list/revoke active sessions and trusted devices, request/cancel/complete a trusted-device
// password reset, export data, and close the profile (30-day deletion grace period).
export default function SecurityScreen() {
  return (
    <section aria-labelledby="security-heading" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 id="security-heading" className="text-2xl font-semibold tracking-tight">
            Security
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Manage your password, recovery codes, sessions, trusted devices, device recovery, data
            export and profile closure.
          </p>
        </div>
        <Link to="/settings" className={LINK_CLASSES}>
          Back to settings
        </Link>
      </div>

      <ChangePasswordSection />
      <RecoveryCodesSection />
      <SessionsSection />
      <TrustedDevicesSection />
      <DeviceResetSection />
      <ExportSection />
      <CloseProfileSection />
    </section>
  );
}
