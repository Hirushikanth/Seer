// Report DTOs and internal row shapes
// (docs/planning/07-API-Contract.md section 7 "Reports", section 8 Total/CategoryTotal/Period/
// IncomeExpenseReport/CategoryReport/BalancePoint/BalanceReport/Rate/UncoveredAmount).
import type { Rate } from '../ledger/rates/rates.types.js';

export type { Rate };

export type UncoveredAmount = {
  currency: string;
  amount: string;
};

export type Total = {
  amount: string | null;
  currency: string;
  uncovered: UncoveredAmount[];
};

export type CategoryTotal = {
  categoryId: string;
  total: Total;
};

export type Period = {
  from: string;
  to: string;
  income: Total;
  expenses: Total;
  netCashFlow: Total;
};

export type IncomeExpenseReport = {
  periods: Period[];
  ratesUsed: Rate[];
};

export type CategoryReport = {
  items: CategoryTotal[];
  ratesUsed: Rate[];
};

export type BalancePoint = {
  date: string;
  netWorth: Total;
  exchangeDifference: Total;
};

export type BalanceReport = {
  points: BalancePoint[];
  ratesUsed: Rate[];
};

// Verified session values used by reporting queries. Never built from request data.
export type ReportUser = {
  userId: string;
  timeZone: string;
  reportingCurrency: string;
};

// Aggregate Totals plus category spending for the dashboard month and current stock valuation.
export type DashboardTotals = {
  netWorth: Total;
  exchangeDifference: Total;
  income: Total;
  expenses: Total;
  netCashFlow: Total;
  spendingByCategory: CategoryTotal[];
  ratesUsed: Rate[];
};

// Internal database rows (snake_case to match SQL aliases).
export type CurrencyRow = {
  code: string;
  decimal_places: number;
};

export type ExchangeRateDbRow = {
  id: string;
  base: string;
  quote: string;
  rate_date: string;
  rate: string;
  source: string;
  manual: boolean;
  fetched_at: string;
};

export type FlowDbRow = {
  currency: string;
  effective_date: string;
  income_amount: string;
  expense_amount: string;
};

export type CategoryFlowDbRow = {
  category_id: string;
  currency: string;
  effective_date: string;
  amount: string;
};

export type BalanceDeltaDbRow = {
  currency: string;
  effective_date: string;
  account_delta: string;
  clearing_delta: string;
};

export type FlowRow = {
  effectiveDate: string;
  currency: string;
  incomeAmount: string;
  expenseAmount: string;
};

export type CategoryFlowRow = {
  categoryId: string;
  effectiveDate: string;
  currency: string;
  amount: string;
};

export type BalanceDeltaRow = {
  effectiveDate: string;
  currency: string;
  accountDelta: string;
  clearingDelta: string;
};

export type LoadedRateRow = {
  id: string;
  base: string;
  quote: string;
  rateDate: string;
  rate: string;
  source: string;
  manual: boolean;
  fetchedAt: string;
};

export type PeriodRange = {
  from: string;
  to: string;
};
