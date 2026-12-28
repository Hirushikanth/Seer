// Ledger DTO shapes consumed by the entry and drafts screens, mirroring
// docs/planning/07-API-Contract.md section 8 and the API implementation
// (apps/api/src/ledger/{transactions,drafts,accounts,categories,tags}/*.types.ts).
// Money and rates stay decimal STRINGS end to end; nothing here is ever a JSON number.

export type EntryType = 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'REFUND';
export type TxnType = 'OPENING_BALANCE' | EntryType | 'REVERSAL';
export type RefundMode = 'LINKED' | 'UNLINKED';
export type WarningCode = 'NEGATIVE_BALANCE' | 'CARD_OVERPAID' | 'OVER_CREDIT_LIMIT';
export type AccountType = 'CASH' | 'BANK' | 'EWALLET' | 'CARD';
export type AccountStatus = 'ACTIVE' | 'ARCHIVED';
export type CategoryKind = 'INCOME' | 'EXPENSE';

/** Mirrors apps/api/src/common/entry-limits.ts. */
export const MAX_TAGS_PER_ENTRY = 20;
/** Contract section 1: transaction dates range from 2000-01-01 to the user's local today. */
export const MIN_ENTRY_DATE = '2000-01-01';
export const PAYEE_MAX_LENGTH = 120;
export const NOTES_MAX_LENGTH = 1000;

export interface AccountDto {
  readonly id: string;
  readonly name: string;
  readonly type: AccountType;
  readonly currency: string;
  readonly status: AccountStatus;
  readonly description: string | null;
  readonly balance: string;
  readonly reportingValue: unknown;
  readonly withdrawalFee: string | null;
  readonly card: unknown;
  readonly warnings: readonly WarningCode[];
}

export interface AccountList {
  readonly items: readonly AccountDto[];
}

export interface CategoryDto {
  readonly id: string;
  readonly name: string;
  readonly kind: CategoryKind;
  readonly parentId: string | null;
  readonly archivedAt: string | null;
  readonly systemKey: string | null;
  readonly builtIn: boolean;
}

export interface CategoryList {
  readonly items: readonly CategoryDto[];
}

export interface TagDto {
  readonly id: string;
  readonly name: string;
  readonly archivedAt: string | null;
  readonly used: boolean;
}

export interface TagList {
  readonly items: readonly TagDto[];
}

export interface PostingDto {
  readonly amount: string;
  readonly currency: string;
  readonly accountId?: string;
  readonly categoryId?: string;
  readonly system?: 'OPENING_EQUITY' | 'FX_CLEARING';
}

export interface FxDto {
  readonly rate: string;
  readonly rateDate: string;
  readonly source: string;
}

export interface CorrectionRefDto {
  readonly id: string;
  readonly role: 'REVERSAL' | 'REPLACEMENT';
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

export interface CorrectionRequest {
  readonly replacement: EntryInput;
}

export interface CorrectionResultDto {
  readonly correctionId: string;
  readonly reversal: TransactionDto;
  readonly replacement: TransactionDto;
}

export function isEntryType(value: unknown): value is EntryType {
  return (
    value === 'INCOME' || value === 'EXPENSE' || value === 'TRANSFER' || value === 'REFUND'
  );
}

export const ENTRY_TYPE_LABELS: Readonly<Record<EntryType, string>> = {
  INCOME: 'Income',
  EXPENSE: 'Expense',
  TRANSFER: 'Transfer',
  REFUND: 'Refund',
};

export const WARNING_MESSAGES: Readonly<Record<WarningCode, string>> = {
  NEGATIVE_BALANCE: 'An account balance is now negative.',
  CARD_OVERPAID: 'A card account is now overpaid.',
  OVER_CREDIT_LIMIT: 'A card account is now over its credit limit.',
};
