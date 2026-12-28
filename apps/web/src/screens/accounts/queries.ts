// TanStack Query wiring for GET /accounts. The query key is exported so other accounts-lane
// files (and, later, other screens that need to refresh accounts) share one cache entry.
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { apiGet } from '../../lib/api-client';
import type { CurrencyList } from '../../lib/types';
import type { AccountList } from '../../lib/ledger-types';

export const ACCOUNTS_QUERY_KEY = ['accounts'] as const;

export type CurrenciesQuery = UseQueryResult<CurrencyList, Error>;

/** GET /accounts without a status filter returns active and archived accounts together. */
export function fetchAccounts(signal?: AbortSignal): Promise<AccountList> {
  return apiGet<AccountList>('/accounts', signal === undefined ? {} : { signal });
}

export function useAccounts() {
  return useQuery({
    queryKey: ACCOUNTS_QUERY_KEY,
    queryFn: ({ signal }) => fetchAccounts(signal),
  });
}
