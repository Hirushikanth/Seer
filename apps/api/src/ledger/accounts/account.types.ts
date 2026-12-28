// Account DTOs and internal row shapes
// (docs/planning/07-API-Contract.md sections 7 and 8, "Accounts" and "Account").

export type AccountType = 'CASH' | 'BANK' | 'EWALLET' | 'CARD';
export type AccountStatus = 'ACTIVE' | 'ARCHIVED';
export type WarningCode = 'NEGATIVE_BALANCE' | 'CARD_OVERPAID' | 'OVER_CREDIT_LIMIT';

export const ACCOUNT_TYPES: readonly AccountType[] = ['CASH', 'BANK', 'EWALLET', 'CARD'];
export const ACCOUNT_STATUSES: readonly AccountStatus[] = ['ACTIVE', 'ARCHIVED'];

export const SUPPORTED_CURRENCIES = [
  'LKR',
  'USD',
  'EUR',
  'GBP',
  'INR',
  'AUD',
  'JPY',
  'SGD',
  'AED',
  'CAD',
] as const;
export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

export interface CardInfoDto {
  readonly amountOwed: string;
  readonly creditLimit: string | null;
  readonly availableCredit: string | null;
  readonly dueDay: number | null;
  readonly nextDueDate: string | null;
}

export interface ValuationDto {
  readonly amount: string;
  readonly currency: string;
  readonly rate: string;
  readonly rateDate: string;
  readonly source: string;
}

export interface AccountDto {
  readonly id: string;
  readonly name: string;
  readonly type: AccountType;
  readonly currency: string;
  readonly status: AccountStatus;
  readonly description: string | null;
  readonly balance: string;
  readonly reportingValue: ValuationDto | null;
  readonly withdrawalFee: string | null;
  readonly card: CardInfoDto | null;
  readonly warnings: readonly WarningCode[];
}

export interface AccountListDto {
  readonly items: readonly AccountDto[];
}

// Verified session data plus the server-generated request id used for audit rows. Never built
// from request JSON.
export interface AccountActor {
  readonly userId: string;
  readonly timeZone: string;
  readonly reportingCurrency: string;
  readonly requestId: string;
}

export interface AccountRow {
  readonly id: string;
  readonly name: string;
  readonly type: AccountType;
  readonly currency: string;
  readonly status: AccountStatus;
  readonly description: string | null;
  readonly withdrawal_fee: string | null;
  readonly credit_limit: string | null;
  readonly due_day: number | null;
}

export interface AccountWithBalanceRow extends AccountRow {
  readonly balance: string;
}

export interface RateRow {
  readonly base: string;
  readonly quote: string;
  readonly rate: string;
  readonly rate_date: string;
  readonly source: string;
}
