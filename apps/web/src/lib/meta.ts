// Public reference data: legal versions (needed for sign-up) and supported currencies with
// decimal places (needed for money inputs and display).
import { useQuery } from '@tanstack/react-query';
import { apiGet } from './api-client';
import type { Currency, CurrencyItem, CurrencyList, LegalVersions } from './types';

export function fetchLegalVersions(): Promise<LegalVersions> {
  return apiGet<LegalVersions>('/meta/legal');
}

export function fetchCurrencies(): Promise<CurrencyList> {
  return apiGet<CurrencyList>('/meta/currencies');
}

export const LEGAL_VERSIONS_QUERY_KEY = ['meta', 'legal'] as const;
export const CURRENCIES_QUERY_KEY = ['meta', 'currencies'] as const;

export function useLegalVersions() {
  return useQuery({
    queryKey: LEGAL_VERSIONS_QUERY_KEY,
    queryFn: fetchLegalVersions,
    staleTime: Infinity,
  });
}

export function useCurrencies() {
  return useQuery({
    queryKey: CURRENCIES_QUERY_KEY,
    queryFn: fetchCurrencies,
    staleTime: Infinity,
  });
}

/** Currency decimal places from GET /meta/currencies items (0-4), or null when unknown. */
export function decimalPlacesFor(
  currency: Currency | string,
  items: readonly CurrencyItem[],
): number | null {
  return items.find((item) => item.code === currency)?.decimalPlaces ?? null;
}
