// Pure validation, payload, error and grouping helpers for the manual-rates screen.
// Rates are decimal STRINGS end to end (positive, at most 10 decimal places, 15-digit
// integer bound) mirroring apps/api/src/common/money.ts validateRate and
// apps/api/src/common/dates.ts validateRateDate (2000-01-01..server-UTC today + 1 day).
import { apiErrorMessage, describeRateLimit, isApiError } from '../../lib/api-client';
import { todayIsoDate } from '../../lib/format';
import type { Currency } from '../../lib/types';
import type { Rate, RateCreate } from '../../lib/ledger-types';

export const RATE_MIN_DATE = '2000-01-01';
export const MAX_RATE_DECIMAL_PLACES = 10;
const RATE_PATTERN = /^-?(0|[1-9][0-9]{0,14})(\.[0-9]+)?$/;

export const RATE_FORMAT_MESSAGE =
  'Enter a positive decimal rate as a string (no exponent, spaces or leading plus).';
export const RATE_TOO_MANY_DECIMALS_MESSAGE = `Rate allows at most ${String(MAX_RATE_DECIMAL_PLACES)} decimal places.`;
export const RATE_POSITIVE_MESSAGE = 'Rate must be greater than zero.';
export const SAME_CURRENCY_MESSAGE = 'Base and quote currencies must differ.';

/** Adds whole days to a YYYY-MM-DD date using UTC calendar arithmetic. */
export function addIsoDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const base = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);
  return new Date(base + days * 86_400_000).toISOString().slice(0, 10);
}

/** Inclusive upper bound for rate_date: server-UTC today + 1 day (API validateRateDate). */
export function rateMaxDate(now: Date = new Date()): string {
  return addIsoDays(todayIsoDate('UTC', now), 1);
}

export type RateValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

function invalid(message: string): RateValidationResult {
  return { ok: false, message };
}

function hasOnlyZeroDigits(value: string): boolean {
  for (const char of value) {
    if (char !== '0' && char !== '.' && char !== '-') return false;
  }
  return value.includes('0');
}

function decimalPlacesOf(value: string): number {
  const dot = value.indexOf('.');
  return dot < 0 ? 0 : value.length - dot - 1;
}

/**
 * Client-side validation for a manual rate string, mirroring the API's validateRate:
 * required, decimal string shape, positive, at most 10 decimal places. Advisory only —
 * the API stays authoritative.
 */
export function validateRateString(value: string): RateValidationResult {
  if (value === '') return invalid('This field is required.');
  if (!RATE_PATTERN.test(value)) return invalid(RATE_FORMAT_MESSAGE);
  if (decimalPlacesOf(value) > MAX_RATE_DECIMAL_PLACES) {
    return invalid(RATE_TOO_MANY_DECIMALS_MESSAGE);
  }
  if (hasOnlyZeroDigits(value) || value.startsWith('-')) {
    return invalid(RATE_POSITIVE_MESSAGE);
  }
  return { ok: true };
}

export interface RateFormValues {
  readonly base: string;
  readonly quote: string;
  readonly date: string;
  readonly rate: string;
}

/** Exact POST /rates/manual payload (RateCreate): base, quote, date, rate. */
export function buildRateCreateBody(values: RateFormValues): RateCreate {
  return {
    base: values.base as Currency,
    quote: values.quote as Currency,
    date: values.date,
    rate: values.rate,
  };
}

export const RATE_FIELD_PATHS: Readonly<Record<string, string>> = {
  base: 'base',
  quote: 'quote',
  date: 'date',
  rate: 'rate',
};

export type RateErrorContext = 'create' | 'delete';

export function rateErrorText(error: unknown, context: RateErrorContext): string {
  if (isApiError(error)) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') return describeRateLimit(error);
    switch (error.code) {
      case 'RATE_EXISTS':
        return 'You already have a manual rate for this currency pair and date. Delete the existing rate first, or choose a different pair or date.';
      case 'NOT_FOUND':
        if (context === 'create') {
          return 'That currency pair or date is not available. Check the values and try again.';
        }
        return 'This manual rate no longer exists. Refresh the list and try again.';
      default:
        break;
    }
  }
  return apiErrorMessage(error);
}

export interface RateFieldErrors {
  readonly mapped: Readonly<Record<string, string>>;
  readonly hasUnmapped: boolean;
}

export function collectRateFieldErrors(error: unknown): RateFieldErrors {
  if (!isApiError(error)) return { mapped: {}, hasUnmapped: true };
  const mapped: Record<string, string> = {};
  let hasUnmapped = false;
  for (const field of error.fields) {
    const localKey = RATE_FIELD_PATHS[field.path];
    if (localKey === undefined) {
      hasUnmapped = true;
      continue;
    }
    if (mapped[localKey] === undefined) mapped[localKey] = field.message;
  }
  return { mapped, hasUnmapped };
}

/** Network failures and 5xx outcomes can retry with the same Idempotency-Key. */
export function isRetryableWithSameKey(error: unknown): boolean {
  return isApiError(error) && (error.status === 0 || error.status >= 500);
}

export function pairLabel(base: string, quote: string): string {
  return `${base} \u2192 ${quote}`;
}

export interface RatePairGroup {
  readonly key: string;
  readonly base: string;
  readonly quote: string;
  readonly rows: readonly Rate[];
}

function compareIdsDesc(a: string, b: string): number {
  try {
    const left = BigInt(a);
    const right = BigInt(b);
    return left === right ? 0 : left > right ? -1 : 1;
  } catch {
    return b.localeCompare(a);
  }
}

/**
 * Groups manual rates by currency pair (sorted by base then quote). Within each pair rows
 * are sorted by rate date descending, then id descending (the API's own list order).
 */
export function groupRatesByPair(rates: readonly Rate[]): RatePairGroup[] {
  const groups = new Map<string, { base: string; quote: string; rows: Rate[] }>();
  for (const rate of rates) {
    const key = `${rate.base}/${rate.quote}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, { base: rate.base, quote: rate.quote, rows: [rate] });
    } else {
      existing.rows.push(rate);
    }
  }
  return [...groups.entries()]
    .map(([key, group]) => ({
      key,
      base: group.base,
      quote: group.quote,
      rows: [...group.rows].sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return compareIdsDesc(a.id, b.id);
      }),
    }))
    .sort((a, b) => {
      const byBase = a.base.localeCompare(b.base);
      return byBase !== 0 ? byBase : a.quote.localeCompare(b.quote);
    });
}
