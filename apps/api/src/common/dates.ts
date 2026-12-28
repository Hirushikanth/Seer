// Strict calendar-date validation
// (docs/planning/07-API-Contract.md sections 1, 4, 5, 7, 8).
//
// Rules:
// - Dates are YYYY-MM-DD calendar dates; malformed or impossible dates (2026-1-5, 2026-01-32,
//   2026-02-29 in a non-leap year) fail validation with 422 VALIDATION_FAILED and a field error.
// - A well-formed calendar date outside its allowed range fails with 422 DATE_OUT_OF_RANGE
//   (the contract maps SE032 to DATE_OUT_OF_RANGE and uses the same pair for report/search
//   queries). Range failures include one field detail for callers that report field paths.
// - Transaction, opening-balance and report dates range from 2000-01-01 to the user's local
//   today in their IANA time zone (UTC when no zone is supplied).
// - Exchange-rate dates range from 2000-01-01 to server-UTC current_date + 1 day.
// - Budget/dashboard month values are the first day of their calendar month.
//
// Time-zone support was verified on Node v26.15.1 (ICU 79.1, tzdata 2026e):
// Intl.DateTimeFormat supports UTC and the IANA zone set (Intl.supportedValuesOf('timeZone')
// returns 418 canonical IDs, and legacy aliases such as Asia/Calcutta resolve through ICU).
// SupportedValuesOf omits UTC/GMT and aliases, so validation accepts any zone Intl accepts
// (excluding explicit numeric offsets, matching the settings validation in M1). An invalid
// stored zone throws RangeError rather than silently using UTC.

import { SeerError, type ErrorField } from './errors/index.js';

export const MIN_DATE = '2000-01-01';
export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const CALENDAR_DAY_MS = 24 * 60 * 60 * 1000;

export type IsoDate = string;

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

// Strict YYYY-MM-DD shape plus real calendar date check. No trimming or normalization.
export function isValidIsoDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

export function parseIsoDate(value: unknown): IsoDate | null {
  return isValidIsoDate(value) ? value : null;
}

export function isSupportedTimeZone(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (/^[+-]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function localDateFormatter(timeZone: string): Intl.DateTimeFormat {
  if (!isSupportedTimeZone(timeZone)) {
    throw new RangeError('Invalid or unsupported IANA time zone');
  }
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatterCache.set(timeZone, formatter);
  }
  return formatter;
}

function toDate(now: Date | number): Date {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid date instant');
  return date;
}

// Calendar date in the given IANA time zone at the instant `now` (defaults to the current time).
export function localToday(
  timeZone: string = 'UTC',
  now: Date | number = new Date(),
): IsoDate {
  const formatter = localDateFormatter(timeZone);
  const parts = formatter.formatToParts(toDate(now));
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  if (year === '' || month === '' || day === '') {
    throw new RangeError('Unable to determine local date');
  }
  return `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

// Current date in server UTC.
export function serverToday(now: Date | number = new Date()): IsoDate {
  return toDate(now).toISOString().slice(0, 10);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  if (!isValidIsoDate(date)) throw new RangeError('Invalid ISO date');
  if (!Number.isInteger(days)) throw new RangeError('days must be an integer');
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const ms = Date.UTC(year, month - 1, day) + days * CALENDAR_DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

export function compareDates(a: IsoDate, b: IsoDate): -1 | 0 | 1 {
  if (!isValidIsoDate(a) || !isValidIsoDate(b)) throw new RangeError('Invalid ISO date');
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export interface UserDateRange {
  readonly min: IsoDate;
  readonly max: IsoDate;
}

export function userDateRange(
  timeZone: string = 'UTC',
  now: Date | number = new Date(),
): UserDateRange {
  return { min: MIN_DATE, max: localToday(timeZone, now) };
}

export function rateDateRange(now: Date | number = new Date()): UserDateRange {
  return { min: MIN_DATE, max: addDays(serverToday(now), 1) };
}

// First day of the user's current local month.
export function currentMonth(
  timeZone: string = 'UTC',
  now: Date | number = new Date(),
): IsoDate {
  return `${localToday(timeZone, now).slice(0, 7)}-01`;
}

export type DateValidationFailureKind = 'VALIDATION_FAILED' | 'DATE_OUT_OF_RANGE';

export interface DateValidationSuccess {
  readonly ok: true;
  readonly value: IsoDate;
}

export interface DateValidationFailure {
  readonly ok: false;
  readonly kind: DateValidationFailureKind;
  readonly field: ErrorField;
}

export type DateValidationResult = DateValidationSuccess | DateValidationFailure;

export interface UserDateValidationOptions {
  readonly timeZone?: string;
  readonly now?: Date | number;
}

function invalidDateFormat(value: unknown, path: string): DateValidationFailure {
  if (value === undefined) {
    return {
      ok: false,
      kind: 'VALIDATION_FAILED',
      field: { path, code: 'REQUIRED', message: 'This field is required.' },
    };
  }
  if (typeof value !== 'string') {
    return {
      ok: false,
      kind: 'VALIDATION_FAILED',
      field: { path, code: 'INVALID_TYPE', message: 'This field must be a string.' },
    };
  }
  return {
    ok: false,
    kind: 'VALIDATION_FAILED',
    field: {
      path,
      code: 'INVALID_FORMAT',
      message: 'Enter a valid date in YYYY-MM-DD format.',
    },
  };
}

function outOfRange(path: string, min: IsoDate, max: IsoDate): DateValidationFailure {
  return {
    ok: false,
    kind: 'DATE_OUT_OF_RANGE',
    field: {
      path,
      code: 'OUT_OF_RANGE',
      message: `Date must be between ${min} and ${max}.`,
    },
  };
}

function validateStrictDate(value: unknown, path: string): DateValidationResult {
  if (!isValidIsoDate(value)) return invalidDateFormat(value, path);
  return { ok: true, value };
}

// Transaction / opening-balance / report date: 2000-01-01..localToday(user time zone).
export function validateUserDate(
  value: unknown,
  path: string,
  options: UserDateValidationOptions = {},
): DateValidationResult {
  const parsed = validateStrictDate(value, path);
  if (!parsed.ok) return parsed;
  const range = userDateRange(options.timeZone ?? 'UTC', options.now ?? new Date());
  if (parsed.value < range.min || parsed.value > range.max) {
    return outOfRange(path, range.min, range.max);
  }
  return parsed;
}

// Exchange-rate date: 2000-01-01..server UTC current_date + 1 day.
export function validateRateDate(
  value: unknown,
  path: string,
  options: { readonly now?: Date | number } = {},
): DateValidationResult {
  const parsed = validateStrictDate(value, path);
  if (!parsed.ok) return parsed;
  const range = rateDateRange(options.now ?? new Date());
  if (parsed.value < range.min || parsed.value > range.max) {
    return outOfRange(path, range.min, range.max);
  }
  return parsed;
}

// Budget/dashboard month: strict date whose day must be 01.
export function validateMonth(value: unknown, path: string): DateValidationResult {
  const parsed = validateStrictDate(value, path);
  if (!parsed.ok) return parsed;
  if (parsed.value.slice(8, 10) !== '01') {
    return {
      ok: false,
      kind: 'VALIDATION_FAILED',
      field: {
        path,
        code: 'INVALID_MONTH',
        message: 'Month must be the first day of a calendar month.',
      },
    };
  }
  return parsed;
}

export function dateFailureToSeerError(failure: DateValidationFailure): SeerError {
  return new SeerError(422, failure.kind, undefined, { fields: [failure.field] });
}

export function assertUserDate(
  value: unknown,
  path: string,
  options: UserDateValidationOptions = {},
): IsoDate {
  const result = validateUserDate(value, path, options);
  if (!result.ok) throw dateFailureToSeerError(result);
  return result.value;
}

export function assertRateDate(
  value: unknown,
  path: string,
  options: { readonly now?: Date | number } = {},
): IsoDate {
  const result = validateRateDate(value, path, options);
  if (!result.ok) throw dateFailureToSeerError(result);
  return result.value;
}

export function assertMonth(value: unknown, path: string): IsoDate {
  const result = validateMonth(value, path);
  if (!result.ok) throw dateFailureToSeerError(result);
  return result.value;
}
