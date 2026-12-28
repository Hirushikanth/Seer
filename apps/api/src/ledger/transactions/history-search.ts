// History search query validation and cursor encoding for GET /transactions
// (docs/planning/07-API-Contract.md sections 5 Pagination, 7 "History search" and 8
// TransactionList). All filters combine with AND; parsing is strict (unknown query fields and
// malformed values -> 422 VALIDATION_FAILED, out-of-range dates -> 422 DATE_OUT_OF_RANGE, bad
// cursors -> 400 INVALID_CURSOR).
import {
  compareMoney,
  isValidIsoDate,
  toMoneyFieldError,
  validateNonNegativeMoney,
  validateUserDate,
  dateFailureToSeerError,
  type DateValidationFailure,
  type ErrorField,
} from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import type { QueryExecutor } from '../../db/index.js';
import { SUPPORTED_CURRENCIES } from '../accounts/account.types.js';
import type { TxnType } from './transactions.types.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const TIMESTAMP_PATTERN =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$/;
const MAX_CURSOR_LENGTH = 512;
const QUERY_FIELDS = [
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
  'cursor',
  'limit',
] as const;
const TXN_TYPES: readonly TxnType[] = [
  'OPENING_BALANCE',
  'INCOME',
  'EXPENSE',
  'TRANSFER',
  'REFUND',
  'REVERSAL',
];

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface HistoryCursor {
  readonly date: string;
  readonly postedAtMicros: string;
  readonly id: string;
}

function validCursorTimestamp(value: string): boolean {
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match) return false;
  const date = match[1] ?? '';
  if (!isValidIsoDate(date)) return false;
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4]);
  return hour <= 23 && minute <= 59 && second <= 59;
}

export function encodeHistoryCursor(cursor: HistoryCursor): string {
  return Buffer.from(
    JSON.stringify({ d: cursor.date, p: cursor.postedAtMicros, i: cursor.id }),
    'utf8',
  ).toString('base64url');
}

export function decodeHistoryCursor(raw: string): HistoryCursor {
  if (raw.length === 0 || raw.length > MAX_CURSOR_LENGTH || !BASE64URL_PATTERN.test(raw)) {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  const decoded = Buffer.from(raw, 'base64url');
  if (decoded.toString('base64url') !== raw) throw SeerError.fromCode('INVALID_CURSOR');
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded.toString('utf8')) as unknown;
  } catch {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  if (!isPlainObject(parsed)) throw SeerError.fromCode('INVALID_CURSOR');
  const keys = Object.keys(parsed).sort();
  if (keys.length !== 3 || keys[0] !== 'd' || keys[1] !== 'i' || keys[2] !== 'p') {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  const date = parsed['d'];
  const postedAt = parsed['p'];
  const id = parsed['i'];
  if (
    typeof date !== 'string' ||
    typeof postedAt !== 'string' ||
    typeof id !== 'string' ||
    !isValidIsoDate(date) ||
    !validCursorTimestamp(postedAt) ||
    !UUID_PATTERN.test(id)
  ) {
    throw SeerError.fromCode('INVALID_CURSOR');
  }
  return { date, postedAtMicros: postedAt, id };
}

export interface ParsedHistoryQuery {
  readonly from: string | null;
  readonly to: string | null;
  readonly type: TxnType | null;
  readonly accountId: string | null;
  readonly categoryId: string | null;
  readonly tagId: string | null;
  readonly currency: string | null;
  readonly minAmount: string | null;
  readonly maxAmount: string | null;
  readonly q: string | null;
  readonly limit: number;
  readonly cursor: HistoryCursor | null;
}

function codePointLength(value: string): number {
  return [...value].length;
}

function readOptionalQueryString(
  obj: Record<string, unknown>,
  key: string,
  fields: ErrorField[],
): string | undefined {
  if (!Object.hasOwn(obj, key) || obj[key] === undefined) return undefined;
  const raw = obj[key];
  if (typeof raw !== 'string') {
    fields.push({ path: key, code: 'INVALID_TYPE', message: 'This query parameter must be a string.' });
    return undefined;
  }
  return raw;
}

export function parseHistorySearchQuery(
  query: unknown,
  timeZone: string,
): ParsedHistoryQuery {
  const obj = isPlainObject(query) ? query : {};
  const fields: ErrorField[] = [];
  if (!isPlainObject(query) && query !== undefined) {
    fields.push({ path: 'query', code: 'INVALID_TYPE', message: 'Query parameters must be an object.' });
  }
  const allowedSet = new Set<string>(QUERY_FIELDS);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      fields.push({ path: key, code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
    }
  }

  let rangeFailure: DateValidationFailure | null = null;
  const parseDateBound = (key: 'from' | 'to'): string | null => {
    if (!Object.hasOwn(obj, key) || obj[key] === undefined) return null;
    const result = validateUserDate(obj[key], key, { timeZone });
    if (result.ok) return result.value;
    if (result.kind === 'DATE_OUT_OF_RANGE') {
      rangeFailure ??= result;
    } else {
      fields.push(result.field);
    }
    return null;
  };
  const from = parseDateBound('from');
  const to = parseDateBound('to');
  if (from !== null && to !== null && from > to) {
    fields.push({
      path: 'to',
      code: 'RANGE',
      message: 'The end date must not be before the start date.',
    });
  }

  let type: TxnType | null = null;
  const rawType = readOptionalQueryString(obj, 'type', fields);
  if (rawType !== undefined) {
    if (!(TXN_TYPES as readonly string[]).includes(rawType)) {
      fields.push({ path: 'type', code: 'INVALID_VALUE', message: 'Choose a valid transaction type.' });
    } else {
      type = rawType as TxnType;
    }
  }

  const parseOwnedId = (key: 'accountId' | 'categoryId' | 'tagId'): string | null => {
    const raw = readOptionalQueryString(obj, key, fields);
    if (raw === undefined) return null;
    if (!UUID_PATTERN.test(raw)) {
      fields.push({ path: key, code: 'INVALID_FORMAT', message: 'Enter a valid UUID.' });
      return null;
    }
    return raw;
  };
  const accountId = parseOwnedId('accountId');
  const categoryId = parseOwnedId('categoryId');
  const tagId = parseOwnedId('tagId');

  const rawMin = readOptionalQueryString(obj, 'minAmount', fields);
  const rawMax = readOptionalQueryString(obj, 'maxAmount', fields);
  const rawCurrency = readOptionalQueryString(obj, 'currency', fields);
  let currency: string | null = null;
  if (rawCurrency !== undefined) {
    if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(rawCurrency)) {
      fields.push({
        path: 'currency',
        code: 'UNSUPPORTED_CURRENCY',
        message: 'Choose a supported currency.',
      });
    } else {
      currency = rawCurrency;
    }
  }
  if ((rawMin !== undefined || rawMax !== undefined) && rawCurrency === undefined) {
    fields.push({ path: 'currency', code: 'REQUIRED', message: 'This field is required.' });
  }

  let q: string | null = null;
  if (Object.hasOwn(obj, 'q') && obj['q'] !== undefined) {
    const rawQ = obj['q'];
    if (typeof rawQ !== 'string') {
      fields.push({ path: 'q', code: 'INVALID_TYPE', message: 'This query parameter must be a string.' });
    } else if (rawQ.includes('\u0000')) {
      fields.push({ path: 'q', code: 'INVALID_FORMAT', message: 'Enter valid search text.' });
    } else {
      const normalized = rawQ.normalize('NFC').trim();
      if (codePointLength(normalized) > 120) {
        fields.push({
          path: 'q',
          code: 'TOO_LONG',
          message: 'Search text must be at most 120 characters.',
        });
      } else if (normalized.length > 0) {
        q = normalized;
      }
    }
  }

  let limit = 50;
  if (Object.hasOwn(obj, 'limit') && obj['limit'] !== undefined) {
    const rawLimit = obj['limit'];
    if (typeof rawLimit !== 'string' || !/^[0-9]+$/.test(rawLimit)) {
      fields.push({ path: 'limit', code: 'INVALID_VALUE', message: 'Limit must be an integer.' });
    } else {
      const parsedLimit = Number(rawLimit);
      if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
        fields.push({
          path: 'limit',
          code: 'OUT_OF_RANGE',
          message: 'Limit must be between 1 and 100.',
        });
      } else {
        limit = parsedLimit;
      }
    }
  }

  if (fields.length > 0) throw validationFailed(fields);
  if (rangeFailure !== null) throw dateFailureToSeerError(rangeFailure);

  let cursor: HistoryCursor | null = null;
  if (Object.hasOwn(obj, 'cursor') && obj['cursor'] !== undefined) {
    const rawCursor = obj['cursor'];
    if (typeof rawCursor !== 'string') throw SeerError.fromCode('INVALID_CURSOR');
    cursor = decodeHistoryCursor(rawCursor);
  }

  return {
    from,
    to,
    type,
    accountId,
    categoryId,
    tagId,
    currency,
    minAmount: rawMin ?? null,
    maxAmount: rawMax ?? null,
    q,
    limit,
    cursor,
  };
}

export interface ValidatedHistoryAmounts {
  readonly minAmount: string | null;
  readonly maxAmount: string | null;
}

// Validates minAmount/maxAmount against the currency's decimal places and min <= max. Runs in the
// service transaction after the parser has confirmed currency is present and supported.
export async function validateHistoryAmounts(
  client: QueryExecutor,
  parsed: ParsedHistoryQuery,
): Promise<ValidatedHistoryAmounts> {
  if (parsed.currency === null || (parsed.minAmount === null && parsed.maxAmount === null)) {
    return { minAmount: null, maxAmount: null };
  }
  const currencyResult = await client.query<{ decimal_places: number }>(
    'SELECT decimal_places FROM currencies WHERE code = $1::char(3)',
    [parsed.currency],
  );
  const decimalPlaces = currencyResult.rows[0]?.decimal_places;
  if (decimalPlaces === undefined) {
    throw validationFailed([
      { path: 'currency', code: 'UNSUPPORTED_CURRENCY', message: 'Choose a supported currency.' },
    ]);
  }
  const fields: ErrorField[] = [];
  let minAmount: string | null = null;
  let maxAmount: string | null = null;
  if (parsed.minAmount !== null) {
    const result = validateNonNegativeMoney(parsed.minAmount, decimalPlaces, parsed.currency);
    if (!result.ok) fields.push(toMoneyFieldError('minAmount', result));
    else minAmount = result.value;
  }
  if (parsed.maxAmount !== null) {
    const result = validateNonNegativeMoney(parsed.maxAmount, decimalPlaces, parsed.currency);
    if (!result.ok) fields.push(toMoneyFieldError('maxAmount', result));
    else maxAmount = result.value;
  }
  if (minAmount !== null && maxAmount !== null && compareMoney(minAmount, maxAmount) > 0) {
    fields.push({
      path: 'maxAmount',
      code: 'RANGE',
      message: 'The maximum amount must not be less than the minimum amount.',
    });
  }
  if (fields.length > 0) throw validationFailed(fields);
  return { minAmount, maxAmount };
}

// Escapes LIKE metacharacters so q is always a literal substring match. SQL uses ESCAPE '\'.
export function escapeLikeLiteral(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

