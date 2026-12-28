// TanStack Query wiring for the dashboard: GET /dashboard?month=YYYY-MM-01 and the category
// list used to resolve spending/budget category names (including archived ones).
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../lib/api-client';
import type { CategoryList, Dashboard } from '../../lib/ledger-types';

export const DASHBOARD_QUERY_KEY = ['dashboard'] as const;
// Same key and request as the budgets screen so both screens share one cache entry.
export const DASHBOARD_CATEGORIES_QUERY_KEY = ['categories'] as const;

export function dashboardQueryKey(month: string) {
  return [...DASHBOARD_QUERY_KEY, month] as const;
}

/** GET /dashboard?month=YYYY-MM-01 (month is the first day of the calendar month). */
export function fetchDashboard(month: string, signal?: AbortSignal): Promise<Dashboard> {
  return apiGet<Dashboard>(
    '/dashboard',
    signal === undefined ? { query: { month } } : { query: { month }, signal },
  );
}

export function useDashboard(month: string) {
  return useQuery({
    queryKey: dashboardQueryKey(month),
    queryFn: ({ signal }) => fetchDashboard(month, signal),
  });
}

/** includeArchived=true so spending and budgets for archived categories still resolve names. */
export function fetchDashboardCategories(): Promise<CategoryList> {
  return apiGet<CategoryList>('/categories', { query: { includeArchived: true } });
}

export function useDashboardCategories() {
  return useQuery({
    queryKey: DASHBOARD_CATEGORIES_QUERY_KEY,
    queryFn: fetchDashboardCategories,
  });
}
