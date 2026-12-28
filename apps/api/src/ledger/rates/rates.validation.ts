import {
  dateFailureToSeerError,
  toMoneyFieldError,
  validateRate,
  validateRateDate,
  type DateValidationFailure,
} from '../../common/index.js';
import { SeerError, type ErrorField } from '../../common/errors/index.js';

// Manual-rate request validation (docs/planning/07-API-Contract.md sections 1, 4, 7 "Rates",
// section 8 RateCreate): strict objects, unknown fields rejected with 422 VALIDATION_FAILED,
// base <> quote, positive rate with at most 10 decimal places, rate dates restricted to
// 2000-01-01..server-UTC current_date + 1 day by the kernel's validateRateDate.

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
const RATE_CREATE_FIELDS = ['base', 'quote', 'date', 'rate'] as const;
const RATE_LOOKUP_FIELDS = ['base', 'quote', 'date'] as const;
const POSITIVE_RATE_ID = /^[1-9][0-9]*$/;
const MAX_BIGINT = 9_223_372_036_854_775_807n;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ensureObject(
  value: unknown,
  fieldErrors: ErrorField[],
  path: 'body' | 'query',
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    fieldErrors.push({
      path,
      code: 'INVALID_TYPE',
      message: path === 'body' ? 'Request body must be a JSON object.' : 'Query must be an object.',
    });
    return {};
  }
  return value;
}

function rejectUnknownFields(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  fieldErrors: ErrorField[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      fieldErrors.push({ path: key, code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
    }
  }
}

function readCurrencyName(
  obj: Record<string, unknown>,
  key: 'base' | 'quote',
  fieldErrors: ErrorField[],
): string | undefined {
  const raw = obj[key];
  if (raw === undefined) {
    fieldErrors.push({ path: key, code: 'REQUIRED', message: 'This field is required.' });
    return undefined;
  }
  if (typeof raw !== 'string') {
    fieldErrors.push({ path: key, code: 'INVALID_TYPE', message: 'This field must be a string.' });
    return undefined;
  }
  return raw;
}

function checkDistinctPair(
  base: string | undefined,
  quote: string | undefined,
  fieldErrors: ErrorField[],
): void {
  if (base !== undefined && quote !== undefined && base === quote) {
    fieldErrors.push({
      path: 'quote',
      code: 'SAME_CURRENCY',
      message: 'Base and quote currencies must differ.',
    });
  }
}

type ParsedDateField = {
  date: string | undefined;
  rangeFailure: DateValidationFailure | null;
};

function parseDateField(raw: unknown, fieldErrors: ErrorField[]): ParsedDateField {
  const result = validateRateDate(raw, 'date');
  if (result.ok) return { date: result.value, rangeFailure: null };
  if (result.kind === 'DATE_OUT_OF_RANGE') {
    return { date: undefined, rangeFailure: result };
  }
  fieldErrors.push(result.field);
  return { date: undefined, rangeFailure: null };
}

function throwParsedErrors(
  fieldErrors: readonly ErrorField[],
  rangeFailure: DateValidationFailure | null,
): void {
  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  if (rangeFailure !== null) throw dateFailureToSeerError(rangeFailure);
}

export type ParsedRateCreate = {
  base: string;
  quote: string;
  date: string;
  rate: string;
};

export function parseRateCreateBody(body: unknown): ParsedRateCreate {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors, 'body');
  rejectUnknownFields(obj, RATE_CREATE_FIELDS, fieldErrors);

  const base = readCurrencyName(obj, 'base', fieldErrors);
  const quote = readCurrencyName(obj, 'quote', fieldErrors);
  checkDistinctPair(base, quote, fieldErrors);

  const { date, rangeFailure } = parseDateField(obj['date'], fieldErrors);

  const rateResult = validateRate(obj['rate']);
  let rateValue = '';
  if (!rateResult.ok) fieldErrors.push(toMoneyFieldError('rate', rateResult));
  else rateValue = rateResult.value;

  throwParsedErrors(fieldErrors, rangeFailure);
  return {
    base: base as string,
    quote: quote as string,
    date: date as string,
    rate: rateValue,
  };
}

export type ParsedRateLookup = {
  base: string;
  quote: string;
  date: string;
};

export function parseRateLookupQuery(query: unknown): ParsedRateLookup {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(query ?? {}, fieldErrors, 'query');
  rejectUnknownFields(obj, RATE_LOOKUP_FIELDS, fieldErrors);

  const base = readCurrencyName(obj, 'base', fieldErrors);
  const quote = readCurrencyName(obj, 'quote', fieldErrors);
  checkDistinctPair(base, quote, fieldErrors);

  const { date, rangeFailure } = parseDateField(obj['date'], fieldErrors);

  throwParsedErrors(fieldErrors, rangeFailure);
  return {
    base: base as string,
    quote: quote as string,
    date: date as string,
  };
}

// Rate IDs are positive numeric strings bounded by the schema's bigint identity column
// (docs/planning/07-API-Contract.md section 1 "IDs"). Invalid or out-of-range ids resolve to
// null, which callers treat as 404 NOT_FOUND instead of letting PostgreSQL raise a cast error.
export function parseRateId(raw: string): string | null {
  if (!POSITIVE_RATE_ID.test(raw)) return null;
  try {
    const value = BigInt(raw);
    if (value > MAX_BIGINT) return null;
    return raw;
  } catch {
    return null;
  }
}
