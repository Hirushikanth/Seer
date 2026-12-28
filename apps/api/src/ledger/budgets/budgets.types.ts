// Budget DTOs and internal row shapes (docs/planning/07-API-Contract.md section 7 "Budgets",
// section 8 BudgetCreate/BudgetUpdate/Budget/BudgetList/UncoveredAmount/Valuation/Rate).
//
// Type aliases (not interfaces) are used for response shapes so they remain assignable to the
// canonical JSON object accepted by recordIdempotencySuccess.
import type { Rate, RateRow } from '../rates/rates.types.js';

export type BudgetState = 'OK' | 'NEAR' | 'OVER';

export type UncoveredAmount = {
  currency: string;
  amount: string;
};

export type Valuation = {
  amount: string;
  currency: string;
  rate: string;
  rateDate: string;
  source: string;
};

export type Budget = {
  id: string;
  month: string;
  categoryId: string | null;
  limit: string;
  currency: string;
  limitConversion: Valuation | null;
  spent: string;
  percentUsed: string;
  state: BudgetState;
  uncovered: UncoveredAmount[];
  ratesUsed: Rate[];
};

export type BudgetList = {
  items: Budget[];
};

// Authenticated user context needed by budget operations. The values come from the session's
// resolved user row (SessionGuard), never from the request body.
export type BudgetUser = {
  userId: string;
  timeZone: string;
  reportingCurrency: string;
};

export type BudgetRow = {
  id: string;
  categoryId: string | null;
  month: string;
  limitAmount: string;
  currency: string;
  decimalPlaces: number;
};

export type ProgressUncoveredRow = {
  currency: string;
  amount: string;
  dp: number;
};

export type ProgressRow = {
  total_unrounded: string;
  spent_raw: string;
  percent_used: string;
  state: BudgetState;
  uncovered: ProgressUncoveredRow[] | string;
  used_rates: RateRow[] | string;
};
