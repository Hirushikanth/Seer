import { MAX_CURRENCY_DECIMAL_PLACES, validateMonth, validatePositiveMoney } from '../../common/index.js';
import { SeerError, type ErrorField } from '../../common/errors/index.js';
import {
  multiplyMoneyByRate,
  normalizeRateString,
} from '../accounts/account.money.js';
import type { RateRow } from '../rates/rates.types.js';
import type { BudgetState, Valuation } from './budgets.types.js';

// Budget request validation following M1's style: strict object bodies, unknown fields rejected
// with 422 VALIDATION_FAILED, generic field messages that never echo request values
// (docs/planning/07-API-Contract.md sections 1, 4, 7 "Budgets", 8 BudgetCreate/BudgetUpdate).

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURRENCY_SHAPE = /^[A-Z]{3}$/;

const BUDGET_CREATE_FIELDS = ['month', 'categoryId', 'limit', 'currency'] as const;
const BUDGET_UPDATE_FIELDS = ['limit', 'currency'] as const;
const BUDGET_LIST_QUERY_FIELDS = ['month'] as const;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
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

function parseUuidField(
  raw: unknown,
  path: string,
  required: boolean,
  allowNull: boolean,
  fieldErrors: ErrorField[],
): string | null | undefined {
  if (raw === undefined) {
    if (required) {
      fieldErrors.push({ path, code: 'REQUIRED', message: 'This field is required.' });
    }
    return undefined;
  }
  if (raw === null) {
    if (allowNull) return null;
    fieldErrors.push({ path, code: 'INVALID_TYPE', message: 'This field must be a string.' });
    return undefined;
  }
  if (typeof raw !== 'string') {
    fieldErrors.push({ path, code: 'INVALID_TYPE', message: 'This field must be a string.' });
    return undefined;
  }
  if (!isUuid(raw)) {
    fieldErrors.push({ path, code: 'INVALID_FORMAT', message: 'Enter a valid UUID.' });
    return undefined;
  }
  return raw;
}

function parseLimitField(raw: unknown, fieldErrors: ErrorField[]): string | undefined {
  // Currency decimal places (0-4) are applied after the effective currency is resolved; here the
  // shape, positivity and the maximum possible currency scale are enforced so obviously invalid
  // values fail before touching the database.
  const result = validatePositiveMoney(raw, MAX_CURRENCY_DECIMAL_PLACES);
  if (!result.ok) {
    fieldErrors.push({ path: 'limit', code: result.code, message: result.message });
    return undefined;
  }
  return result.value;
}

function parseCurrencyField(raw: unknown, fieldErrors: ErrorField[]): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    fieldErrors.push({
      path: 'currency',
      code: 'INVALID_TYPE',
      message: 'This field must be a string.',
    });
    return undefined;
  }
  if (!CURRENCY_SHAPE.test(raw)) {
    fieldErrors.push({
      path: 'currency',
      code: 'UNSUPPORTED_CURRENCY',
      message: 'Choose a supported currency.',
    });
    return undefined;
  }
  return raw;
}

export type ParsedBudgetCreate = {
  month: string;
  categoryId: string | null;
  limit: string;
  currency: string | undefined;
};

export function parseBudgetCreateBody(body: unknown): ParsedBudgetCreate {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors, 'body');
  rejectUnknownFields(obj, BUDGET_CREATE_FIELDS, fieldErrors);

  const month = validateMonth(obj['month'], 'month');
  let parsedMonth: string | undefined;
  if (!month.ok) fieldErrors.push(month.field);
  else parsedMonth = month.value;

  const categoryId = parseUuidField(obj['categoryId'], 'categoryId', true, true, fieldErrors);

  const limit = parseLimitField(obj['limit'], fieldErrors);
  const currency = parseCurrencyField(obj['currency'], fieldErrors);

  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return {
    month: parsedMonth as string,
    categoryId: categoryId as string | null,
    limit: limit as string,
    currency,
  };
}

export type ParsedBudgetUpdate = {
  limit: string | undefined;
  currency: string | undefined;
};

export function parseBudgetUpdateBody(body: unknown): ParsedBudgetUpdate {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(body, fieldErrors, 'body');
  rejectUnknownFields(obj, BUDGET_UPDATE_FIELDS, fieldErrors);

  const limit = Object.hasOwn(obj, 'limit')
    ? parseLimitField(obj['limit'], fieldErrors)
    : undefined;
  const currency = Object.hasOwn(obj, 'currency')
    ? parseCurrencyField(obj['currency'], fieldErrors)
    : undefined;

  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return { limit, currency };
}

export type ParsedBudgetListQuery = {
  month: string | undefined;
};

export function parseBudgetListQuery(query: unknown): ParsedBudgetListQuery {
  const fieldErrors: ErrorField[] = [];
  const obj = ensureObject(query ?? {}, fieldErrors, 'query');
  rejectUnknownFields(obj, BUDGET_LIST_QUERY_FIELDS, fieldErrors);

  let month: string | undefined;
  const rawMonth = obj['month'];
  if (rawMonth !== undefined) {
    const validation = validateMonth(rawMonth, 'month');
    if (!validation.ok) fieldErrors.push(validation.field);
    else month = validation.value;
  }

  if (fieldErrors.length > 0) throw validationFailed(fieldErrors);
  return { month };
}

// Formats a validated or SQL-rounded decimal string to a currency's exact decimal scale.
// Values that carry more non-zero decimals than the scale are rejected rather than rounded, so a
// silent precision loss can never reach a response.
export function formatDecimalScale(value: string, scale: number): string {
  if (!Number.isInteger(scale) || scale < 0) {
    throw new RangeError('scale must be a non-negative integer');
  }
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new RangeError('Invalid decimal string');
  const sign = match[1] ?? '';
  const integer = match[2] ?? '0';
  let fraction = match[3] ?? '';
  while (fraction.length > scale && fraction.endsWith('0')) {
    fraction = fraction.slice(0, -1);
  }
  if (fraction.length > scale) {
    throw new RangeError('Value has more decimal places than the target scale');
  }
  const digits = fraction.length < scale ? fraction.padEnd(scale, '0') : fraction;
  const zero = /^0+$/.test(integer + digits);
  const normalizedSign = zero ? '' : sign;
  return scale === 0 ? `${normalizedSign}${integer}` : `${normalizedSign}${integer}.${digits}`;
}

// FX-8 limit conversion label: when the budget currency differs from the reporting currency,
// convert the stored limit at the supplied (latest) rate with its date and source; same-currency
// budgets and pairs without a rate return null. Kept pure so the rule is unit-tested.
export function limitConversionValuation(input: {
  readonly limitAmount: string;
  readonly budgetCurrency: string;
  readonly reportingCurrency: string;
  readonly reportingDecimalPlaces: number;
  readonly rate: Pick<RateRow, 'rate' | 'rate_date' | 'source'> | null;
}): Valuation | null {
  if (input.budgetCurrency === input.reportingCurrency || input.rate === null) return null;
  return {
    amount: multiplyMoneyByRate(
      input.limitAmount,
      input.rate.rate,
      input.reportingDecimalPlaces,
    ),
    currency: input.reportingCurrency,
    rate: normalizeRateString(input.rate.rate),
    rateDate: input.rate.rate_date,
    source: input.rate.source,
  };
}

// Budget state from the unrounded converted ratio (docs/planning/07-API-Contract.md section 7,
// PRD BUD-3). Kept here as a pure reference used by tests; the live calculation runs in SQL.
export function budgetStateForRatio(unroundedSpent: bigint, limit: bigint): BudgetState {
  if (unroundedSpent <= 0n) return 'OK';
  if (unroundedSpent >= limit) return 'OVER';
  if (unroundedSpent * 5n >= limit * 4n) return 'NEAR';
  return 'OK';
}
