// Pure form-state model, payload builders, prefills and draft helpers for the entry and drafts
// screens. Everything here is string-only (no Number/parseFloat on money) and deterministic so
// payload exactness can be unit-tested without rendering.
import { formatDate, formatMoney, todayIsoDate } from '../../lib/format';
import type {
  CategoryLineInput,
  DraftDto,
  DraftInput,
  EntryInput,
  EntryType,
  RefundMode,
  TransactionDto,
} from '../../lib/ledger-types';
import type { DateFormat, NumberFormat } from '../../lib/types';
import { ENTRY_TYPE_LABELS, isEntryType } from './entry-constants';
import { absDecimal, subtractDecimals, sumDecimals } from './decimal';

export interface CategoryLineValue {
  readonly key: string;
  readonly categoryId: string;
  readonly amount: string;
}

export interface FormValues {
  readonly type: EntryType;
  readonly refundMode: RefundMode;
  readonly date: string;
  readonly accountId: string;
  readonly amount: string;
  readonly categoryLines: readonly CategoryLineValue[];
  readonly sourceAccountId: string;
  readonly destinationAccountId: string;
  readonly amountSent: string;
  readonly amountReceived: string;
  readonly fee: string;
  readonly feeTouched: boolean;
  readonly originalTransactionId: string;
  readonly payee: string;
  readonly notes: string;
  readonly tagIds: readonly string[];
}

let lineSequence = 0;

export function nextCategoryLineKey(): string {
  lineSequence += 1;
  return `line-${String(lineSequence)}`;
}

export function createCategoryLine(
  key: string,
  categoryId = '',
  amount = '',
): CategoryLineValue {
  return { key, categoryId, amount };
}

export interface DefaultValuesOptions {
  readonly type?: EntryType | undefined;
  readonly refundMode?: RefundMode | undefined;
  readonly date: string;
  readonly originalTransactionId?: string | undefined;
}

export function createDefaultValues(options: DefaultValuesOptions): FormValues {
  const type = options.type ?? 'EXPENSE';
  const refundMode =
    type === 'REFUND' ? (options.refundMode ?? 'UNLINKED') : 'UNLINKED';
  return {
    type,
    refundMode,
    date: options.date,
    accountId: '',
    amount: '',
    categoryLines: [createCategoryLine(nextCategoryLineKey())],
    sourceAccountId: '',
    destinationAccountId: '',
    amountSent: '',
    amountReceived: '',
    fee: '',
    feeTouched: false,
    originalTransactionId:
      type === 'REFUND' && refundMode === 'LINKED' ? (options.originalTransactionId ?? '') : '',
    payee: '',
    notes: '',
    tagIds: [],
  };
}

function commonFields(values: FormValues): Pick<EntryInput, 'type' | 'date'> & {
  readonly payee?: string;
  readonly notes?: string;
  readonly tagIds?: readonly string[];
} {
  const payee = values.payee;
  const notes = values.notes;
  const tagIds = values.tagIds;
  return {
    type: values.type,
    date: values.date,
    ...(payee === '' ? {} : { payee }),
    ...(notes === '' ? {} : { notes }),
    ...(tagIds.length === 0 ? {} : { tagIds: [...tagIds] }),
  };
}

function categoryInputs(lines: readonly CategoryLineValue[]): CategoryLineInput[] {
  return lines.map((line) => ({ categoryId: line.categoryId, amount: line.amount }));
}

export interface EntryInputOptions {
  /** True when both transfer accounts are chosen and their currencies differ. */
  readonly crossCurrency: boolean;
}

// Builds the exact EntryInput body for POST /transactions and POST /transactions/{id}/correct.
// Only fields valid for the selected type are present; optional empty strings/arrays are omitted.
export function entryInputFromValues(values: FormValues, options: EntryInputOptions): EntryInput {
  const common = commonFields(values);
  if (values.type === 'INCOME' || values.type === 'EXPENSE') {
    return {
      ...common,
      accountId: values.accountId,
      amount: values.amount,
      categories: categoryInputs(values.categoryLines),
    };
  }
  if (values.type === 'REFUND') {
    const originalTransactionId =
      values.refundMode === 'LINKED' ? values.originalTransactionId : '';
    return {
      ...common,
      accountId: values.accountId,
      amount: values.amount,
      categories: categoryInputs(values.categoryLines),
      ...(originalTransactionId === '' ? {} : { originalTransactionId }),
    };
  }
  // TRANSFER
  if (options.crossCurrency) {
    return {
      ...common,
      sourceAccountId: values.sourceAccountId,
      destinationAccountId: values.destinationAccountId,
      amountSent: values.amountSent,
      amountReceived: values.amountReceived,
      fee: values.fee === '' ? '0' : values.fee,
    };
  }
  return {
    ...common,
    sourceAccountId: values.sourceAccountId,
    destinationAccountId: values.destinationAccountId,
    amount: values.amount,
    ...(values.fee === '' ? {} : { fee: values.fee }),
  };
}

export interface DraftInputOptions {
  readonly crossCurrency: boolean;
}

// Builds an incomplete DraftInput: every entered, well-formed field is included so a later
// restore can repopulate the entire form. Empty fields are omitted (the API validates any field
// that is present).
export function draftInputFromValues(values: FormValues, options: DraftInputOptions): DraftInput {
  const payee = values.payee;
  const notes = values.notes;
  const tagIds = values.tagIds;
  const base = {
    type: values.type,
    ...(values.date === '' ? {} : { date: values.date }),
    ...(payee === '' ? {} : { payee }),
    ...(notes === '' ? {} : { notes }),
    ...(tagIds.length === 0 ? {} : { tagIds: [...tagIds] }),
  };
  if (values.type === 'INCOME' || values.type === 'EXPENSE' || values.type === 'REFUND') {
    const lines = values.categoryLines.filter(
      (line) => line.categoryId !== '' && line.amount !== '',
    );
    const originalTransactionId =
      values.type === 'REFUND' && values.refundMode === 'LINKED'
        ? values.originalTransactionId
        : '';
    return {
      ...base,
      ...(values.accountId === '' ? {} : { accountId: values.accountId }),
      ...(values.amount === '' ? {} : { amount: values.amount }),
      ...(lines.length === 0 ? {} : { categories: categoryInputs(lines) }),
      ...(originalTransactionId === '' ? {} : { originalTransactionId }),
    };
  }
  // TRANSFER: a draft keeps whichever transfer fields are present; restored drafts without both
  // accounts stay cross-currency when they only carry sent/received amounts.
  const effectiveCross =
    options.crossCurrency ||
    (values.amount === '' && (values.amountSent !== '' || values.amountReceived !== ''));
  const transferAmount = effectiveCross ? '' : values.amount;
  return {
    ...base,
    ...(values.sourceAccountId === '' ? {} : { sourceAccountId: values.sourceAccountId }),
    ...(values.destinationAccountId === ''
      ? {}
      : { destinationAccountId: values.destinationAccountId }),
    ...(transferAmount === '' ? {} : { amount: transferAmount }),
    ...(effectiveCross && values.amountSent !== '' ? { amountSent: values.amountSent } : {}),
    ...(effectiveCross && values.amountReceived !== ''
      ? { amountReceived: values.amountReceived }
      : {}),
    ...(values.fee === '' ? {} : { fee: values.fee }),
  };
}

function postingCategoryLines(transaction: TransactionDto): CategoryLineValue[] {
  const lines: CategoryLineValue[] = [];
  for (const posting of transaction.postings) {
    if (posting.categoryId === undefined) continue;
    lines.push(
      createCategoryLine(nextCategoryLineKey(), posting.categoryId, absDecimal(posting.amount)),
    );
  }
  return lines;
}

// Rebuilds every editable EntryInput field from a posted Transaction DTO (used to prefill
// CORRECTION mode). The API stores signed postings, so signs are flipped back to the positive
// entry amounts the contract expects.
export function prefillFromTransaction(transaction: TransactionDto): FormValues {
  const type: EntryType =
    transaction.type === 'TRANSFER' ||
    transaction.type === 'INCOME' ||
    transaction.type === 'REFUND' ||
    transaction.type === 'EXPENSE'
      ? transaction.type
      : 'EXPENSE';
  const accountPostings = transaction.postings.filter(
    (posting) => posting.accountId !== undefined,
  );
  const categoryPostings = transaction.postings.filter(
    (posting) => posting.categoryId !== undefined,
  );
  const base = {
    type,
    refundMode: (type === 'REFUND' && transaction.originalTransactionId !== null
      ? 'LINKED'
      : 'UNLINKED') as RefundMode,
    date: transaction.date,
    accountId: '',
    amount: '',
    categoryLines: [createCategoryLine(nextCategoryLineKey())],
    sourceAccountId: '',
    destinationAccountId: '',
    amountSent: '',
    amountReceived: '',
    fee: '',
    feeTouched: false,
    originalTransactionId:
      type === 'REFUND' ? (transaction.originalTransactionId ?? '') : '',
    payee: transaction.payee ?? '',
    notes: transaction.notes ?? '',
    tagIds: [...transaction.tagIds],
  };

  if (type !== 'TRANSFER') {
    const accountPosting = accountPostings[0];
    const lines = postingCategoryLines(transaction);
    return {
      ...base,
      accountId: accountPosting?.accountId ?? '',
      amount: accountPosting === undefined ? '' : absDecimal(accountPosting.amount),
      categoryLines: lines.length > 0 ? lines : base.categoryLines,
    };
  }

  const negativePosting = accountPostings.find((posting) => posting.amount.trim().startsWith('-'));
  const positivePosting = accountPostings.find(
    (posting) => !posting.amount.trim().startsWith('-'),
  );
  const feePosting = categoryPostings[0];
  const fee = feePosting === undefined ? '0' : absDecimal(feePosting.amount);
  const crossCurrency =
    transaction.fx !== null ||
    (negativePosting !== undefined &&
      positivePosting !== undefined &&
      negativePosting.currency !== positivePosting.currency);

  if (crossCurrency) {
    return {
      ...base,
      sourceAccountId: negativePosting?.accountId ?? '',
      destinationAccountId: positivePosting?.accountId ?? '',
      amountSent: negativePosting === undefined ? '' : absDecimal(negativePosting.amount),
      amountReceived: positivePosting === undefined ? '' : absDecimal(positivePosting.amount),
      fee,
      feeTouched: true,
    };
  }
  return {
    ...base,
    sourceAccountId: negativePosting?.accountId ?? '',
    destinationAccountId: positivePosting?.accountId ?? '',
    amount: positivePosting === undefined ? '' : absDecimal(positivePosting.amount),
    fee,
    feeTouched: true,
  };
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

function readStringArray(record: Record<string, unknown>, key: string): string[] {
  const value = record[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function readCategoryLines(record: Record<string, unknown>): CategoryLineValue[] {
  const raw = record['categories'];
  if (!Array.isArray(raw)) return [];
  const lines: CategoryLineValue[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    lines.push(
      createCategoryLine(
        nextCategoryLineKey(),
        readString(entry, 'categoryId'),
        readString(entry, 'amount'),
      ),
    );
  }
  return lines;
}

// Restores EVERY saved field of a draft payload (POST /transaction-drafts stores DraftInput).
export function prefillFromDraft(data: Record<string, unknown>): FormValues {
  const type = isEntryType(data['type']) ? data['type'] : 'EXPENSE';
  const originalTransactionId = type === 'REFUND' ? readString(data, 'originalTransactionId') : '';
  const lines = readCategoryLines(data);
  const feePresent = Object.hasOwn(data, 'fee') && typeof data['fee'] === 'string';
  return {
    type,
    refundMode: type === 'REFUND' && originalTransactionId !== '' ? 'LINKED' : 'UNLINKED',
    date: readString(data, 'date'),
    accountId: readString(data, 'accountId'),
    amount: readString(data, 'amount'),
    categoryLines: lines.length > 0 ? lines : [createCategoryLine(nextCategoryLineKey())],
    sourceAccountId: readString(data, 'sourceAccountId'),
    destinationAccountId: readString(data, 'destinationAccountId'),
    amountSent: readString(data, 'amountSent'),
    amountReceived: readString(data, 'amountReceived'),
    fee: readString(data, 'fee'),
    feeTouched: feePresent,
    originalTransactionId,
    payee: readString(data, 'payee'),
    notes: readString(data, 'notes'),
    tagIds: readStringArray(data, 'tagIds'),
  };
}

// --- Purchase / refund helpers -------------------------------------------------------------

export function accountPostingFor(transaction: TransactionDto) {
  return transaction.postings.find((posting) => posting.accountId !== undefined);
}

export function purchaseCurrency(transaction: TransactionDto): string {
  return transaction.postings[0]?.currency ?? '';
}

export function purchaseAmount(transaction: TransactionDto): string {
  const posting = accountPostingFor(transaction);
  return posting === undefined ? '0' : absDecimal(posting.amount);
}

export function purchaseCategoryAmounts(transaction: TransactionDto): Map<string, string> {
  const byCategory = new Map<string, string[]>();
  for (const posting of transaction.postings) {
    if (posting.categoryId === undefined) continue;
    const list = byCategory.get(posting.categoryId) ?? [];
    list.push(absDecimal(posting.amount));
    byCategory.set(posting.categoryId, list);
  }
  const totals = new Map<string, string>();
  for (const [categoryId, amounts] of byCategory) {
    totals.set(categoryId, sumDecimals(amounts));
  }
  return totals;
}

export interface PurchaseCap {
  readonly originalAmount: string;
  readonly refundedAmount: string;
  readonly remaining: string;
}

// Advisory remaining-refundable caps per category: the purchase's category postings minus
// unreversed linked refunds (excluding the refund currently being corrected, if any). The API
// recomputes this authoritatively and returns REFUND_EXCEEDS_REMAINING on overflow.
export function purchaseCaps(
  purchase: TransactionDto,
  refunds: readonly TransactionDto[],
  excludeRefundId?: string | undefined,
): Map<string, PurchaseCap> {
  const original = purchaseCategoryAmounts(purchase);
  const refunded = new Map<string, string[]>();
  for (const refund of refunds) {
    if (refund.type !== 'REFUND') continue;
    if (refund.originalTransactionId !== purchase.id) continue;
    if (refund.reversedById !== null) continue;
    if (excludeRefundId !== undefined && refund.id === excludeRefundId) continue;
    for (const posting of refund.postings) {
      if (posting.categoryId === undefined) continue;
      const list = refunded.get(posting.categoryId) ?? [];
      list.push(absDecimal(posting.amount));
      refunded.set(posting.categoryId, list);
    }
  }
  const caps = new Map<string, PurchaseCap>();
  for (const [categoryId, originalAmount] of original) {
    const refundedAmount = sumDecimals(refunded.get(categoryId) ?? []);
    caps.set(categoryId, {
      originalAmount,
      refundedAmount,
      remaining: subtractDecimals(originalAmount, refundedAmount),
    });
  }
  return caps;
}

// --- Draft list helpers --------------------------------------------------------------------

export interface DraftSummary {
  readonly typeLabel: string;
  readonly dateText: string;
  readonly amountText: string;
  readonly payee: string | null;
}

export function summarizeDraft(
  data: Record<string, unknown>,
  options: { readonly dateFormat: DateFormat; readonly numberFormat: NumberFormat },
): DraftSummary {
  const rawType = data['type'];
  const type = isEntryType(rawType) ? rawType : null;
  let typeLabel = 'Draft';
  if (type !== null) {
    typeLabel = ENTRY_TYPE_LABELS[type];
    if (type === 'REFUND') {
      const linked = readString(data, 'originalTransactionId') !== '';
      typeLabel = linked ? 'Refund (linked)' : 'Refund (unlinked)';
    }
  }
  const rawDate = readString(data, 'date');
  const dateText = rawDate === '' ? 'No date' : formatDate(rawDate, options.dateFormat);
  const payee = readString(data, 'payee');
  const money = (value: string): string => formatMoney(value, options.numberFormat);

  let amountText = 'No amount yet';
  if (type === 'TRANSFER') {
    const sent = readString(data, 'amountSent');
    const received = readString(data, 'amountReceived');
    const amount = readString(data, 'amount');
    if (sent !== '' || received !== '') {
      const sentText = sent === '' ? '—' : money(sent);
      const receivedText = received === '' ? '—' : money(received);
      amountText = `Sent ${sentText} → received ${receivedText}`;
    } else if (amount !== '') {
      amountText = `Amount ${money(amount)}`;
    }
  } else {
    const amount = readString(data, 'amount');
    if (amount !== '') amountText = `Amount ${money(amount)}`;
  }
  return { typeLabel, dateText, amountText, payee: payee === '' ? null : payee };
}

export const EXPIRING_SOON_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isDraftExpired(expiresAt: string, nowMs: number): boolean {
  const expiry = new Date(expiresAt).getTime();
  return Number.isNaN(expiry) || expiry <= nowMs;
}

export function isExpiringSoon(expiresAt: string, nowMs: number): boolean {
  const expiry = new Date(expiresAt).getTime();
  if (Number.isNaN(expiry)) return false;
  const remaining = expiry - nowMs;
  return remaining > 0 && remaining <= EXPIRING_SOON_DAYS * DAY_MS;
}

// Formats a draft's expiresAt timestamp as a calendar date in the user's time zone and date
// format preference.
export function formatExpiryDate(
  expiresAt: string,
  timeZone: string,
  dateFormat: DateFormat,
): string {
  const parsed = new Date(expiresAt);
  if (Number.isNaN(parsed.getTime())) return expiresAt;
  return formatDate(todayIsoDate(timeZone, parsed), dateFormat);
}

export function draftLabel(draft: DraftDto): string {
  const payee = typeof draft.data['payee'] === 'string' ? draft.data['payee'] : '';
  if (payee !== '') return payee;
  const date = typeof draft.data['date'] === 'string' ? draft.data['date'] : '';
  if (date !== '') return date;
  return draft.id.slice(0, 8);
}
