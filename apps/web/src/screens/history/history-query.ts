// Pure filter validation and query building for the History screen
// (docs/planning/07-API-Contract.md sections 7 "History search" and 8 DTOs).
// Money stays a decimal string end to end; nothing here converts amounts to numbers.
import { ApiError, isApiError } from '../../lib/api-client';
import { formatDate } from '../../lib/format';
import type { DateFormat } from '../../lib/types';
import { validateDateString } from '../../lib/validation';
import { validateMoneyString } from '../../lib/money';
import type { TransactionDto, TxnType } from '../../lib/ledger-types';

export type HistoryFilterField =
  | 'from'
  | 'to'
  | 'type'
  | 'accountId'
  | 'categoryId'
  | 'tagId'
  | 'currency'
  | 'minAmount'
  | 'maxAmount'
  | 'q';

export type HistoryFilterValues = Record<HistoryFilterField, string>;
export type HistoryFilterErrors = Partial<Record<HistoryFilterField, string>>;
/** Query parameters sent to GET /transactions: only the filters that are set. */
export type HistoryQueryParams = Partial<Record<HistoryFilterField | 'cursor', string>>;

export const HISTORY_FILTER_FIELDS: readonly HistoryFilterField[] = [
  'from',
  'to',
  'type',
  'accountId',
  'categoryId',
  'tagId',
  'currency',
  'minAmount',
  'maxAmount',
  'q',
];

export const MIN_HISTORY_DATE = '2000-01-01';
export const SEARCH_MAX_CODE_POINTS = 120;

export const EMPTY_HISTORY_FILTERS: HistoryFilterValues = {
  from: '',
  to: '',
  type: '',
  accountId: '',
  categoryId: '',
  tagId: '',
  currency: '',
  minAmount: '',
  maxAmount: '',
  q: '',
};

export const TXN_TYPES: readonly TxnType[] = [
  'OPENING_BALANCE',
  'INCOME',
  'EXPENSE',
  'TRANSFER',
  'REFUND',
  'REVERSAL',
];

export const TXN_TYPE_LABELS: Readonly<Record<TxnType, string>> = {
  OPENING_BALANCE: 'Opening balance',
  INCOME: 'Income',
  EXPENSE: 'Expense',
  TRANSFER: 'Transfer',
  REFUND: 'Refund',
  REVERSAL: 'Reversal',
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isTxnType(value: string): value is TxnType {
  return (TXN_TYPES as readonly string[]).includes(value);
}

export function codePointLength(value: string): number {
  return [...value].length;
}

interface DecimalParts {
  readonly negative: boolean;
  readonly integer: string;
  readonly fraction: string;
}

function splitDecimal(value: string): DecimalParts {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [rawInteger = '0', rawFraction = ''] = unsigned.split('.');
  const integer = rawInteger.replace(/^0+(?=\d)/, '');
  const fraction = rawFraction.replace(/0+$/, '');
  const isZero = integer === '0' && fraction === '';
  return { negative: negative && !isZero, integer, fraction };
}

/** Decimal-string comparison (no Number conversion). Returns -1, 0 or 1. */
export function compareMoneyStrings(left: string, right: string): number {
  const a = splitDecimal(left);
  const b = splitDecimal(right);
  if (a.negative !== b.negative) return a.negative ? -1 : 1;
  const sign = a.negative ? -1 : 1;
  let magnitude = 0;
  if (a.integer.length !== b.integer.length) {
    magnitude = a.integer.length < b.integer.length ? -1 : 1;
  } else if (a.integer !== b.integer) {
    magnitude = a.integer < b.integer ? -1 : 1;
  } else if (a.fraction !== b.fraction) {
    const length = Math.max(a.fraction.length, b.fraction.length);
    const paddedA = a.fraction.padEnd(length, '0');
    const paddedB = b.fraction.padEnd(length, '0');
    magnitude = paddedA < paddedB ? -1 : 1;
  }
  return magnitude === 0 ? 0 : magnitude * sign;
}

export function normalizeSearchText(raw: string): string {
  return raw.normalize('NFC').trim();
}

export interface HistoryValidationOptions {
  /** Local today in the user's time zone (YYYY-MM-DD); `to` must not be in the future. */
  readonly today: string;
  /** Decimal places for a currency code, or null when unknown. */
  readonly decimalPlacesFor: (currency: string) => number | null;
}

export interface HistoryValidationResult {
  readonly errors: HistoryFilterErrors;
  /** Built query when valid, otherwise null. Params appear only when set. */
  readonly query: HistoryQueryParams | null;
}

export function validateHistoryFilters(
  values: HistoryFilterValues,
  options: HistoryValidationOptions,
): HistoryValidationResult {
  const errors: HistoryFilterErrors = {};
  const { today, decimalPlacesFor } = options;

  if (values.from !== '') {
    const result = validateDateString(values.from, { minDate: MIN_HISTORY_DATE, maxDate: today });
    if (!result.ok) errors.from = result.message;
  }
  if (values.to !== '') {
    const result = validateDateString(values.to, { minDate: MIN_HISTORY_DATE, maxDate: today });
    if (!result.ok) errors.to = result.message;
  }
  if (
    errors.from === undefined &&
    errors.to === undefined &&
    values.from !== '' &&
    values.to !== '' &&
    values.from > values.to
  ) {
    errors.to = 'The end date must not be before the start date.';
  }

  if (values.type !== '' && !isTxnType(values.type)) {
    errors.type = 'Choose a valid transaction type.';
  }
  for (const field of ['accountId', 'categoryId', 'tagId'] as const) {
    if (values[field] !== '' && !UUID_PATTERN.test(values[field])) {
      errors[field] = 'Enter a valid UUID.';
    }
  }

  const hasAmount = values.minAmount !== '' || values.maxAmount !== '';
  if (hasAmount && values.currency === '') {
    errors.currency = 'Choose a currency to filter by amount.';
  }
  if (values.currency !== '') {
    const moneyOptions = {
      decimalPlaces: decimalPlacesFor(values.currency) ?? 4,
      mode: 'NON_NEGATIVE' as const,
      currency: values.currency,
    };
    if (values.minAmount !== '') {
      const result = validateMoneyString(values.minAmount, moneyOptions);
      if (!result.ok) errors.minAmount = result.message;
    }
    if (values.maxAmount !== '') {
      const result = validateMoneyString(values.maxAmount, moneyOptions);
      if (!result.ok) errors.maxAmount = result.message;
    }
  }
  if (
    errors.minAmount === undefined &&
    errors.maxAmount === undefined &&
    values.currency !== '' &&
    values.minAmount !== '' &&
    values.maxAmount !== '' &&
    compareMoneyStrings(values.minAmount, values.maxAmount) > 0
  ) {
    errors.maxAmount = 'The maximum amount must not be less than the minimum amount.';
  }

  const normalizedSearch = normalizeSearchText(values.q);
  if (values.q.includes('\u0000')) {
    errors.q = 'Enter valid search text.';
  } else if (codePointLength(normalizedSearch) > SEARCH_MAX_CODE_POINTS) {
    errors.q = 'Search text must be at most 120 characters.';
  }

  if (Object.keys(errors).length > 0) return { errors, query: null };

  const query: HistoryQueryParams = {};
  if (values.from !== '') query.from = values.from;
  if (values.to !== '') query.to = values.to;
  if (values.type !== '') query.type = values.type;
  if (values.accountId !== '') query.accountId = values.accountId;
  if (values.categoryId !== '') query.categoryId = values.categoryId;
  if (values.tagId !== '') query.tagId = values.tagId;
  if (values.currency !== '') query.currency = values.currency;
  if (values.minAmount !== '') query.minAmount = values.minAmount;
  if (values.maxAmount !== '') query.maxAmount = values.maxAmount;
  if (normalizedSearch !== '') query.q = normalizedSearch;
  return { errors: {}, query };
}

/** Maps 422 validation fields from GET /transactions back onto the filter controls. */
export function filterFieldErrorsFromApi(error: unknown): HistoryFilterErrors {
  if (!isApiError(error) || error.status !== 422) return {};
  const errors: HistoryFilterErrors = {};
  for (const field of error.fields) {
    if ((HISTORY_FILTER_FIELDS as readonly string[]).includes(field.path)) {
      const key = field.path as HistoryFilterField;
      if (errors[key] === undefined) errors[key] = field.message;
    }
  }
  return errors;
}

export function isInvalidCursorError(error: unknown): error is ApiError {
  return isApiError(error) && error.code === 'INVALID_CURSOR';
}

/** Posting date formatted per the user's date format, taken from the UTC ISO timestamp. */
export function formatPostedDate(postedAt: string, dateFormat: DateFormat): string {
  const datePart = postedAt.slice(0, 10);
  return formatDate(datePart, dateFormat);
}

export function accountPostings(transaction: TransactionDto): TransactionDto['postings'] {
  return transaction.postings.filter((posting) => posting.accountId !== undefined);
}

export function categoryPostingIds(transaction: TransactionDto): string[] {
  const ids: string[] = [];
  for (const posting of transaction.postings) {
    if (posting.categoryId !== undefined) ids.push(posting.categoryId);
  }
  return ids;
}

/** Short display form of a UUID for inline linkage labels. */
export function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}
