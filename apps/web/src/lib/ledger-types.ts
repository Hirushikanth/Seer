// Shared ledger and settings DTO types (docs/planning/07-API-Contract.md section 8) consumed
// by every daily-use screen. Shapes mirror the API implementation:
//   apps/api/src/ledger/accounts/account.types.ts
//   apps/api/src/ledger/categories/category.types.ts
//   apps/api/src/ledger/tags/tag.types.ts
//   apps/api/src/ledger/transactions/transactions.types.ts
//   apps/api/src/ledger/drafts/draft.types.ts
//   apps/api/src/ledger/budgets/budgets.types.ts
//   apps/api/src/ledger/rates/rates.types.ts
//   apps/api/src/settings/settings.types.ts
// Money and rates stay decimal STRINGS end to end; nothing here is ever a JSON number.
import type { Currency, IsoDate, Money, Preferences } from './types';

// --- Enumerations --------------------------------------------------------------------------

export type AccountType = 'CASH' | 'BANK' | 'EWALLET' | 'CARD';
export type AccountStatus = 'ACTIVE' | 'ARCHIVED';
export type WarningCode = 'NEGATIVE_BALANCE' | 'CARD_OVERPAID' | 'OVER_CREDIT_LIMIT';
export type CategoryKind = 'INCOME' | 'EXPENSE';
export type EntryType = 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'REFUND';
export type TxnType = 'OPENING_BALANCE' | EntryType | 'REVERSAL';
export type CorrectionRole = 'REVERSAL' | 'REPLACEMENT';
export type SystemCode = 'OPENING_EQUITY' | 'FX_CLEARING';
/** Web-only presentation mode for refunds (never sent on the wire). */
export type RefundMode = 'LINKED' | 'UNLINKED';

// --- Accounts ------------------------------------------------------------------------------

export interface CardInfoDto {
  readonly amountOwed: string;
  readonly creditLimit: string | null;
  readonly availableCredit: string | null;
  readonly dueDay: number | null;
  readonly nextDueDate: IsoDate | null;
}

export interface ValuationDto {
  readonly amount: string;
  readonly currency: string;
  readonly rate: string;
  readonly rateDate: IsoDate;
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

/** Narrow view used by screens that only display a picker label (Settings, History). */
export type AccountOptionDto = Pick<AccountDto, 'id' | 'name' | 'currency' | 'status'>;

export type Account = AccountDto;
export type AccountList = AccountListDto;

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

// --- Categories and tags -------------------------------------------------------------------

export interface CategoryDto {
  readonly id: string;
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
  readonly archivedAt: string | null;
  readonly systemKey: string | null;
  readonly builtIn: boolean;
}

export interface CategoryListDto {
  readonly items: readonly CategoryDto[];
}

export type Category = CategoryDto;
export type CategoryList = CategoryListDto;

export interface CategoryCreateInput {
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
}

export interface CategoryUpdateInput {
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
}

export interface TagDto {
  readonly id: string;
  readonly name: string;
  readonly archivedAt: string | null;
  readonly used: boolean;
}

export interface TagListDto {
  readonly items: readonly TagDto[];
}

export type Tag = TagDto;
export type TagList = TagListDto;

export interface TagWriteInput {
  readonly name: string;
}

// --- Transactions --------------------------------------------------------------------------

export interface PostingDto {
  readonly amount: string;
  readonly currency: Currency;
  readonly accountId?: string;
  readonly categoryId?: string;
  readonly system?: SystemCode;
}

export interface FxDto {
  readonly rate: string;
  readonly rateDate: IsoDate;
  readonly source: string;
}

export interface CorrectionRefDto {
  readonly id: string;
  readonly role: CorrectionRole;
}

export interface TransactionDto {
  readonly id: string;
  readonly type: TxnType;
  readonly date: string;
  readonly postedAt: string;
  readonly postings: readonly PostingDto[];
  readonly payee: string | null;
  readonly notes: string | null;
  readonly tagIds: readonly string[];
  readonly fx: FxDto | null;
  readonly originalTransactionId: string | null;
  readonly reversedById: string | null;
  readonly correction: CorrectionRefDto | null;
  readonly warnings: readonly WarningCode[];
}

export interface TransactionListDto {
  readonly items: readonly TransactionDto[];
  readonly nextCursor: string | null;
}

export interface CategoryLineInput {
  readonly categoryId: string;
  readonly amount: string;
}

// EntryInput as sent to POST /transactions, POST /transactions/{id}/correct (inside
// `replacement`) and, with absent fields omitted, as DraftInput.
export interface EntryInput {
  readonly type: EntryType;
  readonly date: string;
  readonly accountId?: string;
  readonly amount?: string;
  readonly categories?: readonly CategoryLineInput[];
  readonly sourceAccountId?: string;
  readonly destinationAccountId?: string;
  readonly amountSent?: string;
  readonly amountReceived?: string;
  readonly fee?: string;
  readonly originalTransactionId?: string;
  readonly payee?: string;
  readonly notes?: string;
  readonly tagIds?: readonly string[];
}

// DraftInput is an incomplete EntryInput: every field is optional but present fields keep the
// same constraints (docs/planning/07-API-Contract.md section 8).
export interface DraftInput {
  readonly type?: EntryType;
  readonly date?: string;
  readonly accountId?: string;
  readonly amount?: string;
  readonly categories?: readonly CategoryLineInput[];
  readonly sourceAccountId?: string;
  readonly destinationAccountId?: string;
  readonly amountSent?: string;
  readonly amountReceived?: string;
  readonly fee?: string;
  readonly originalTransactionId?: string;
  readonly payee?: string;
  readonly notes?: string;
  readonly tagIds?: readonly string[];
}

export interface DraftDto {
  readonly id: string;
  readonly data: Record<string, unknown>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly expiresAt: string;
}

export interface DraftListDto {
  readonly items: readonly DraftDto[];
  readonly nextCursor: string | null;
}

export type Draft = DraftDto;
export type DraftList = DraftListDto;

export interface CorrectionRequest {
  readonly replacement: EntryInput;
}

export interface CorrectionResultDto {
  readonly correctionId: string;
  readonly reversal: TransactionDto;
  readonly replacement: TransactionDto;
}

// --- Budgets and rates ---------------------------------------------------------------------

export type BudgetState = 'OK' | 'NEAR' | 'OVER';

export interface UncoveredAmount {
  readonly currency: string;
  readonly amount: string;
}

export type Valuation = ValuationDto;

export interface Budget {
  readonly id: string;
  readonly month: string;
  readonly categoryId: string | null;
  readonly limit: string;
  readonly currency: string;
  readonly spent: string;
  readonly percentUsed: string;
  readonly state: BudgetState;
  readonly uncovered: readonly UncoveredAmount[];
  readonly ratesUsed: readonly Rate[];
  readonly limitConversion: Valuation | null;
}

export interface BudgetList {
  readonly items: readonly Budget[];
}

export interface Rate {
  readonly id: string;
  readonly base: string;
  readonly quote: string;
  readonly date: string;
  readonly rate: string;
  readonly source: string;
}

export interface RateList {
  readonly items: readonly Rate[];
}

// --- Dashboard and reports (M5, docs/planning/07-API-Contract.md section 8) ------------------

export interface Total {
  readonly amount: string | null;
  readonly currency: Currency;
  readonly uncovered: readonly UncoveredAmount[];
}

export interface CategoryTotal {
  readonly categoryId: string;
  readonly total: Total;
}

export interface Dashboard {
  readonly accounts: readonly AccountDto[];
  readonly netWorth: Total;
  readonly exchangeDifference: Total;
  readonly income: Total;
  readonly expenses: Total;
  readonly netCashFlow: Total;
  readonly spendingByCategory: readonly CategoryTotal[];
  readonly recent: readonly TransactionDto[];
  readonly budgets: readonly Budget[];
  /** Amended in M5: rate rows used for the aggregate Totals. */
  readonly ratesUsed: readonly Rate[];
}

export interface Period {
  readonly from: string;
  readonly to: string;
  readonly income: Total;
  readonly expenses: Total;
  readonly netCashFlow: Total;
}

export interface IncomeExpenseReport {
  readonly periods: readonly Period[];
  readonly ratesUsed: readonly Rate[];
}

export interface CategoryReport {
  readonly items: readonly CategoryTotal[];
  readonly ratesUsed: readonly Rate[];
}

export interface BalancePoint {
  readonly date: string;
  readonly netWorth: Total;
  readonly exchangeDifference: Total;
}

export interface BalanceReport {
  readonly points: readonly BalancePoint[];
  readonly ratesUsed: readonly Rate[];
}

// Request DTOs for budgets and manual rates (docs/planning/07-API-Contract.md section 8
// BudgetCreate, BudgetUpdate, RateCreate; shapes mirror apps/api/src/ledger/budgets and
// apps/api/src/ledger/rates validation).
export interface BudgetCreate {
  readonly month: IsoDate;
  readonly categoryId: string | null;
  readonly limit: string;
  readonly currency?: Currency;
}

export interface BudgetUpdate {
  readonly limit?: string;
  readonly currency?: Currency;
}

export interface RateCreate {
  readonly base: Currency;
  readonly quote: Currency;
  readonly date: IsoDate;
  readonly rate: string;
}

// --- Settings ------------------------------------------------------------------------------

export interface SettingsPreferencesPatch {
  dateFormat?: Preferences['dateFormat'];
  numberFormat?: Preferences['numberFormat'];
  theme?: Preferences['theme'];
  defaultAccountId?: string | null;
}

export interface SettingsUpdate {
  reportingCurrency?: string;
  timeZone?: string;
  preferences?: Preferences;
}
