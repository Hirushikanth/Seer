// TanStack Query wiring for the manual-rates screen: GET /rates/manual returns only the
// caller's own manual rates (newest date first per the API).
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../lib/api-client';
import type { RateList } from '../../lib/ledger-types';

export const RATES_QUERY_KEY = ['rates', 'manual'] as const;

export function fetchManualRates(signal?: AbortSignal): Promise<RateList> {
  return apiGet<RateList>('/rates/manual', signal === undefined ? {} : { signal });
}

export function useManualRates() {
  return useQuery({
    queryKey: RATES_QUERY_KEY,
    queryFn: ({ signal }) => fetchManualRates(signal),
  });
}
