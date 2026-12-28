// Dashboard DTO (docs/planning/07-API-Contract.md section 7 "Budgets"/"Reports", section 8
// Dashboard). Reuses the existing Account, Transaction, Budget and report Total types so the
// dashboard stays a composition of the same surfaces.
import type { AccountDto } from '../ledger/accounts/account.types.js';
import type { Budget } from '../ledger/budgets/budgets.types.js';
import type { TransactionDto } from '../ledger/transactions/transactions.types.js';
import type { CategoryTotal, Rate, Total } from '../reports/reports.types.js';

export type Dashboard = {
  accounts: AccountDto[];
  netWorth: Total;
  exchangeDifference: Total;
  income: Total;
  expenses: Total;
  netCashFlow: Total;
  spendingByCategory: CategoryTotal[];
  recent: TransactionDto[];
  budgets: Budget[];
  ratesUsed: Rate[];
};

// Verified session values plus the request id used for the accounts listing actor shape.
export type DashboardUser = {
  userId: string;
  timeZone: string;
  reportingCurrency: string;
  requestId: string;
};

// "Recent transactions" carries no count in the contract; 10 items (newest effective date first,
// matching GET /transactions ordering) keeps the dashboard payload small and predictable.
export const RECENT_TRANSACTION_COUNT = 10;
