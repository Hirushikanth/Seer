// Contract DTOs and internal validated-posting types for POST /transactions,
// GET /transactions/{id}, /reverse and /correct (docs/planning/07-API-Contract.md section 8).
import type { Currency } from '../../auth/auth.types.js';

export type EntryType = 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'REFUND';
export type TxnType = 'OPENING_BALANCE' | EntryType | 'REVERSAL';
export type CorrectionRole = 'REVERSAL' | 'REPLACEMENT';
export type WarningCode = 'NEGATIVE_BALANCE' | 'CARD_OVERPAID' | 'OVER_CREDIT_LIMIT';
export type AccountType = 'CASH' | 'BANK' | 'EWALLET' | 'CARD';
export type SystemCode = 'OPENING_EQUITY' | 'FX_CLEARING';

export interface PostingDto {
  amount: string;
  currency: Currency;
  accountId?: string;
  categoryId?: string;
  system?: SystemCode;
}

export interface FxDto {
  rate: string;
  rateDate: string;
  source: string;
}

export interface CorrectionRefDto {
  id: string;
  role: CorrectionRole;
}

export interface TransactionDto {
  id: string;
  type: TxnType;
  date: string;
  postedAt: string;
  postings: PostingDto[];
  payee: string | null;
  notes: string | null;
  tagIds: string[];
  fx: FxDto | null;
  originalTransactionId: string | null;
  reversedById: string | null;
  correction: CorrectionRefDto | null;
  warnings: WarningCode[];
}

export interface CorrectionResultDto {
  correctionId: string;
  reversal: TransactionDto;
  replacement: TransactionDto;
}

export type TransactionListDto = {
  items: TransactionDto[];
  nextCursor: string | null;
};

// Structural parse output of an EntryInput body. Every property is present (possibly undefined)
// so exactOptionalPropertyTypes never needs conditional construction.
export interface ParsedCategoryLine {
  categoryId: string;
  amount: string;
}

export interface ParsedEntryInput {
  type: EntryType;
  date: string;
  accountId: string | undefined;
  amount: string | undefined;
  categories: ParsedCategoryLine[] | undefined;
  sourceAccountId: string | undefined;
  destinationAccountId: string | undefined;
  amountSent: string | undefined;
  amountReceived: string | undefined;
  fee: string | undefined;
  originalTransactionId: string | undefined;
  payee: string | undefined;
  notes: string | undefined;
  tagIds: string[] | undefined;
}

export interface ParsedCorrectionRequest {
  replacement: ParsedEntryInput;
}

// A posting target resolved by the PostingEngine against the user's ledger_accounts rows.
export type PostingTarget =
  | { readonly kind: 'ACCOUNT'; readonly accountId: string }
  | { readonly kind: 'CATEGORY'; readonly categoryId: string }
  | { readonly kind: 'SYSTEM'; readonly systemCode: SystemCode }
  | { readonly kind: 'LEDGER'; readonly ledgerAccountId: string };

export interface ValidatedPostingLine {
  readonly target: PostingTarget;
  readonly currency: string;
  // Signed decimal string (positive = money into the ledger account).
  readonly amount: string;
}

// Input accepted by PostingEngine.postValidatedEntry. Validation has already proven ownership,
// archive state, dates, currency scale, templates and refund rules.
export interface ValidatedPostingInput {
  readonly id: string | undefined;
  readonly type: TxnType;
  readonly effectiveDate: string;
  readonly payee: string | null;
  readonly notes: string | null;
  readonly tagIds: readonly string[];
  readonly originalTransactionId: string | null;
  readonly fx: FxDto | null;
  readonly postings: readonly ValidatedPostingLine[];
  readonly correction: { readonly id: string; readonly role: CorrectionRole } | null;
}

export interface LedgerRequestMeta {
  readonly requestId: string;
  readonly addressHash: Buffer;
}
