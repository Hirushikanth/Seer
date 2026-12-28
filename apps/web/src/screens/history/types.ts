// Local DTO shapes consumed by the History screen (docs/planning/07-API-Contract.md section 8).
// The web foundation's lib/types.ts carries auth/meta types only; these mirror the API DTOs
// this lane reads without editing shared files.

export type TxnType = 'OPENING_BALANCE' | 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'REFUND' | 'REVERSAL';
export type CorrectionRole = 'REVERSAL' | 'REPLACEMENT';

export interface PostingDto {
  readonly amount: string;
  readonly currency: string;
  readonly accountId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly system?: string | undefined;
}

export interface FxDto {
  readonly rate: string;
  readonly rateDate: string;
  readonly source: string;
}

export interface CorrectionRefDto {
  readonly id: string;
  readonly role: CorrectionRole;
}

export interface TransactionDto {
  readonly id: string;
  readonly type: TxnType;
  /** Effective date (YYYY-MM-DD). */
  readonly date: string;
  /** UTC ISO 8601 timestamp. */
  readonly postedAt: string;
  readonly postings: readonly PostingDto[];
  readonly payee: string | null;
  readonly notes: string | null;
  readonly tagIds: readonly string[];
  readonly fx: FxDto | null;
  readonly originalTransactionId: string | null;
  readonly reversedById: string | null;
  readonly correction: CorrectionRefDto | null;
  readonly warnings: readonly string[];
}

export interface TransactionListDto {
  readonly items: readonly TransactionDto[];
  readonly nextCursor: string | null;
}

export interface AccountDto {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly currency: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
}

export interface AccountListDto {
  readonly items: readonly AccountDto[];
}

export interface CategoryDto {
  readonly id: string;
  readonly name: string;
  readonly kind: 'INCOME' | 'EXPENSE';
  readonly parentId: string | null;
  readonly archivedAt: string | null;
  readonly builtIn: boolean;
}

export interface CategoryListDto {
  readonly items: readonly CategoryDto[];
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
