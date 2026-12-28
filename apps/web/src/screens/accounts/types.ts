// Lane-local contract DTO types for the accounts screen
// (docs/planning/07-API-Contract.md sections 7 "Accounts" and 8 DTOs; shapes verified against
// apps/api/src/ledger/accounts/account.types.ts). Kept inside the accounts lane so the shared
// lib/types.ts stays untouched.
import type { Currency, IsoDate, Money } from '../../lib/types';

export type AccountType = 'CASH' | 'BANK' | 'EWALLET' | 'CARD';
export type AccountStatus = 'ACTIVE' | 'ARCHIVED';
export type WarningCode = 'NEGATIVE_BALANCE' | 'CARD_OVERPAID' | 'OVER_CREDIT_LIMIT';

export interface CardInfo {
  readonly amountOwed: string;
  readonly creditLimit: string | null;
  readonly availableCredit: string | null;
  readonly dueDay: number | null;
  readonly nextDueDate: IsoDate | null;
}

export interface AccountValuation {
  readonly amount: string;
  readonly currency: Currency;
  readonly rate: string;
  readonly rateDate: IsoDate;
  readonly source: string;
}

export interface Account {
  readonly id: string;
  readonly name: string;
  readonly type: AccountType;
  readonly currency: Currency;
  readonly status: AccountStatus;
  readonly description: string | null;
  readonly balance: string;
  readonly reportingValue: AccountValuation | null;
  readonly withdrawalFee: string | null;
  readonly card: CardInfo | null;
  readonly warnings: readonly WarningCode[];
}

export interface AccountList {
  readonly items: readonly Account[];
}

export interface OpeningBalanceInput {
  readonly date: IsoDate;
  /** Non-card accounts only: signed amount; zero creates no transaction. */
  readonly amount?: Money;
  /** Card accounts only: positive amount owed, stored as a negative ledger balance. */
  readonly amountOwed?: string;
}

export interface AccountCreateBody {
  readonly name: string;
  readonly type: AccountType;
  readonly currency: Currency;
  readonly description?: string;
  readonly openingBalance?: OpeningBalanceInput;
  readonly withdrawalFee?: string;
  readonly creditLimit?: string | null;
  readonly dueDay?: number | null;
}

export interface AccountUpdateBody {
  readonly name?: string;
  readonly description?: string | null;
  readonly withdrawalFee?: string;
  readonly creditLimit?: string | null;
  readonly dueDay?: number | null;
}

export interface OpeningBalanceUpdateBody {
  readonly openingBalance: OpeningBalanceInput | null;
}
