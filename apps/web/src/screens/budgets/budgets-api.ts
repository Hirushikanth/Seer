// TanStack Query wiring for the budgets screen: GET /budgets?month=YYYY-MM-01, the category
// list used to resolve names and archived state, and exported cache keys shared with the
// mutation invalidation helpers.
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { apiGet } from '../../lib/api-client';
import type { CurrencyList } from '../../lib/types';
import type { BudgetList, CategoryList } from '../../lib/ledger-types';

export const BUDGETS_QUERY_KEY = ['budgets'] as const;
// Same key and request as the categories screen so both screens share one cache entry.
export const BUDGET_CATEGORIES_QUERY_KEY = ['categories'] as const;

export type CurrenciesQuery = UseQueryResult<CurrencyList, Error>;

export function budgetsQueryKey(month: string) {
  return [...BUDGETS_QUERY_KEY, month] as const;
}

/** GET /budgets?month=YYYY-MM-01 (month is the first day of the calendar month). */
export function fetchBudgets(month: string, signal?: AbortSignal): Promise<BudgetList> {
  return apiGet<BudgetList>(
    '/budgets',
    signal === undefined ? { query: { month } } : { query: { month }, signal },
  );
}

export function useBudgets(month: string) {
  return useQuery({
    queryKey: budgetsQueryKey(month),
    queryFn: ({ signal }) => fetchBudgets(month, signal),
  });
}

/** includeArchived=true so budgets for archived categories can be marked read-only. */
export function fetchBudgetCategories(): Promise<CategoryList> {
  return apiGet<CategoryList>('/categories', { query: { includeArchived: true } });
}

export function useBudgetCategories() {
  return useQuery({
    queryKey: BUDGET_CATEGORIES_QUERY_KEY,
    queryFn: fetchBudgetCategories,
  });
}
