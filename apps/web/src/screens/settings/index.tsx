import { useQuery } from '@tanstack/react-query';
import { ErrorState, LoadingState } from '../../components/States';
import { apiGet } from '../../lib/api-client';
import { useCurrencies } from '../../lib/meta';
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
    </section>
  );
}
