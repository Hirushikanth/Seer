import { useQuery } from '@tanstack/react-query';
import { Link } from '../../components';
import { ErrorState, LoadingState } from '../../components/States';
import { apiGet } from '../../lib/api-client';
import { useCurrencies, useLegalVersions } from '../../lib/meta';
import { useSession } from '../../lib/session-context';
import type { User } from '../../lib/types';
import { SETTINGS_QUERY_KEY } from './settings-payload';
import { SettingsForm } from './SettingsForm';
import type { AccountListDto } from '../../lib/ledger-types';

const ACCOUNTS_QUERY_KEY = ['settings', 'accounts'] as const;

export default function SettingsScreen() {
  const session = useSession();
  const readOnly = session.status === 'suspended';

  const settingsQuery = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<User>('/settings'),
  });
  const accountsQuery = useQuery({
    queryKey: ACCOUNTS_QUERY_KEY,
    queryFn: () => apiGet<AccountListDto>('/accounts'),
  });
  const currenciesQuery = useCurrencies();
  const legalQuery = useLegalVersions();

  const heading = (
    <h1 id="settings-heading" className="text-2xl font-semibold tracking-tight">
      Settings
    </h1>
  );

  if (settingsQuery.isPending || accountsQuery.isPending || currenciesQuery.isPending) {
    return (
      <section aria-labelledby="settings-heading" className="space-y-3">
        {heading}
        <LoadingState label="Loading settings…" />
      </section>
    );
  }

  const loadError = settingsQuery.isError
    ? settingsQuery.error
    : accountsQuery.isError
      ? accountsQuery.error
      : currenciesQuery.isError
        ? currenciesQuery.error
        : null;

  if (loadError !== null) {
    return (
      <section aria-labelledby="settings-heading" className="space-y-3">
        {heading}
        <ErrorState
          error={loadError}
          title="Could not load settings"
          onRetry={() => {
            void settingsQuery.refetch();
            void accountsQuery.refetch();
            void currenciesQuery.refetch();
          }}
        />
      </section>
    );
  }

  if (
    settingsQuery.data === undefined ||
    accountsQuery.data === undefined ||
    currenciesQuery.data === undefined
  ) {
    return (
      <section aria-labelledby="settings-heading" className="space-y-3">
        {heading}
        <LoadingState label="Loading settings…" />
      </section>
    );
  }

  return (
    <section aria-labelledby="settings-heading" className="space-y-5">
      <div>
        {heading}
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Choose how Seer reports values, formats dates and numbers, and looks.
        </p>
      </div>
      <SettingsForm
        user={settingsQuery.data}
        accounts={accountsQuery.data.items}
        currencies={currenciesQuery.data.items}
        readOnly={readOnly}
      />
      <section
        aria-labelledby="settings-security-heading"
        className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
      >
        <h2 id="settings-security-heading" className="text-lg font-semibold">
          Security
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Change your password, regenerate recovery codes, manage sessions and trusted devices, and
          export or close your profile.
        </p>
        <p className="text-sm">
          <Link
            to="/settings/security"
            className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
          >
            Security settings
          </Link>
        </p>
      </section>
      <section
        aria-labelledby="settings-legal-heading"
        className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
      >
        <h2 id="settings-legal-heading" className="text-lg font-semibold">
          Legal
        </h2>
        {legalQuery.isPending ? (
          <LoadingState label="Loading legal versions…" />
        ) : legalQuery.isError ? (
          <ErrorState
            error={legalQuery.error}
            title="Could not load legal versions"
            onRetry={() => void legalQuery.refetch()}
          />
        ) : legalQuery.data !== undefined ? (
          <>
            <dl className="grid gap-2 text-sm sm:grid-cols-[minmax(0,12rem)_1fr]">
              <dt className="text-slate-600 dark:text-slate-400">Terms of Service</dt>
              <dd className="font-medium">Version {legalQuery.data.termsVersion} (current)</dd>
              <dt className="text-slate-600 dark:text-slate-400">Privacy Notice</dt>
              <dd className="font-medium">Version {legalQuery.data.privacyNoticeVersion} (current)</dd>
            </dl>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Your profile records the terms and privacy notice versions you accepted at sign-up;
              the versions currently in force are shown above. Read the{' '}
              <Link
                to="/privacy"
                className="font-medium text-emerald-700 underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:text-emerald-400 dark:focus-visible:ring-emerald-400"
              >
                Privacy Notice
              </Link>
              .
            </p>
          </>
        ) : (
          <LoadingState label="Loading legal versions…" />
        )}
      </section>
    </section>
  );
}
