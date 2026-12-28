// Report endpoint wrappers (docs/planning/07-API-Contract.md section 7 Reports and section 8
// IncomeExpenseReport/CategoryReport/BalanceReport).
import { apiGet } from '../../lib/api-client';
import type {
  BalanceReport,
  CategoryReport,
  IncomeExpenseReport,
} from '../../lib/ledger-types';

export type ReportInterval = 'day' | 'week' | 'month' | 'year';
export type ReportView = 'income-expense' | 'categories' | 'balance-history';

export interface ReportRange {
  readonly from: string;
  readonly to: string;
  readonly interval: ReportInterval;
}

export const REPORTS_QUERY_KEY = ['reports'] as const;

function queryOptions(range: ReportRange, signal?: AbortSignal) {
  const query = { from: range.from, to: range.to, interval: range.interval };
  return signal === undefined ? { query } : { query, signal };
}

// Categories are grouped by category, not by time, so the contract accepts only from/to.
function categoryQueryOptions(range: ReportRange, signal?: AbortSignal) {
  const query = { from: range.from, to: range.to };
  return signal === undefined ? { query } : { query, signal };
}

export function fetchIncomeExpenseReport(
  range: ReportRange,
  signal?: AbortSignal,
): Promise<IncomeExpenseReport> {
  return apiGet<IncomeExpenseReport>('/reports/income-expense', queryOptions(range, signal));
}

export function fetchCategoryReport(
  range: ReportRange,
  signal?: AbortSignal,
): Promise<CategoryReport> {
  return apiGet<CategoryReport>('/reports/categories', categoryQueryOptions(range, signal));
}

export function fetchBalanceReport(range: ReportRange, signal?: AbortSignal): Promise<BalanceReport> {
  return apiGet<BalanceReport>('/reports/balance-history', queryOptions(range, signal));
}
