// Report query validation, date-range checking and interval bucketing
// (docs/planning/07-API-Contract.md section 7 "Reports", section 8 Period/BalancePoint).
//
// Rules:
// - `from` and `to` are required inclusive dates in 2000-01-01..the user's local today, with
//   `from <= to`. Malformed values and `from > to` fail 422 VALIDATION_FAILED; a well-formed
//   date outside the range fails 422 DATE_OUT_OF_RANGE.
// - `interval` is `day`, `week` (ISO week starting Monday), `month` or `year`; default `month`.
// - Periods are chronological and clipped to the requested range. A week boundary is always a
//   Monday, so a range starting mid-week yields a clipped first week ending on its Sunday.
import {
  addDays,
  dateFailureToSeerError,
  isValidIsoDate,
  validateUserDate,
  type DateValidationFailure,
  type ErrorField,
} from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import type { PeriodRange } from './reports.types.js';

export const VALIDATION_MESSAGE = 'Check the highlighted fields.';
export const REPORT_INTERVALS = ['day', 'week', 'month', 'year'] as const;
export type ReportInterval = (typeof REPORT_INTERVALS)[number];

const RANGE_FIELDS = ['from', 'to'] as const;
const INTERVAL_RANGE_FIELDS = ['from', 'to', 'interval'] as const;

export function validationFailed(fields: readonly ErrorField[]): SeerError {
  return new SeerError(422, 'VALIDATION_FAILED', VALIDATION_MESSAGE, { fields });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ensureQueryObject(query: unknown, fields: ErrorField[]): Record<string, unknown> {
  if (query === undefined) return {};
  if (!isPlainObject(query)) {
    fields.push({
      path: 'query',
      code: 'INVALID_TYPE',
      message: 'Query parameters must be an object.',
    });
    return {};
  }
  return query;
}

function rejectUnknownFields(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  fields: ErrorField[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      fields.push({ path: key, code: 'UNKNOWN_FIELD', message: 'Unknown field.' });
    }
  }
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function lastDayOfMonth(date: string): string {
  if (!isValidIsoDate(date)) throw new RangeError('Invalid ISO date');
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return formatYmd(year, month, daysInMonth(year, month));
}

function isoWeekday(date: string): number {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

// Buckets [from, to] into chronological periods clipped to the range. Returns [] when the range
// is reversed or empty; callers validate dates first.
export function buildPeriods(
  from: string,
  to: string,
  interval: ReportInterval,
): PeriodRange[] {
  if (!isValidIsoDate(from) || !isValidIsoDate(to)) throw new RangeError('Invalid ISO date');
  if (from > to) return [];
  const periods: PeriodRange[] = [];
  let cursor = from;
  while (cursor <= to) {
    let end: string;
    switch (interval) {
      case 'day':
        end = cursor;
        break;
      case 'week':
        end = addDays(cursor, 7 - isoWeekday(cursor));
        break;
      case 'month':
        end = lastDayOfMonth(cursor);
        break;
      case 'year':
        end = `${cursor.slice(0, 4)}-12-31`;
        break;
    }
    if (end > to) end = to;
    periods.push({ from: cursor, to: end });
    if (end >= to) break;
    cursor = addDays(end, 1);
  }
  return periods;
}

export type RangeQueryOptions = {
  readonly timeZone: string;
  readonly now?: Date | number;
};

export type ParsedRangeQuery = {
  from: string;
  to: string;
};

export type ParsedIntervalReportQuery = ParsedRangeQuery & {
  interval: ReportInterval;
};

function parseRangeQuery(
  query: unknown,
  options: RangeQueryOptions,
  withInterval: boolean,
): ParsedRangeQuery | ParsedIntervalReportQuery {
  const fields: ErrorField[] = [];
  const obj = ensureQueryObject(query, fields);
  rejectUnknownFields(obj, withInterval ? INTERVAL_RANGE_FIELDS : RANGE_FIELDS, fields);

  let rangeFailure: DateValidationFailure | null = null;
  let from: string | null = null;
  let to: string | null = null;
  for (const key of RANGE_FIELDS) {
    const result = validateUserDate(obj[key], key, {
      timeZone: options.timeZone,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    if (result.ok) {
      if (key === 'from') from = result.value;
      else to = result.value;
    } else if (result.kind === 'DATE_OUT_OF_RANGE') {
      rangeFailure ??= result;
    } else {
      fields.push(result.field);
    }
  }
  if (from !== null && to !== null && from > to) {
    fields.push({
      path: 'to',
      code: 'RANGE',
      message: 'The end date must not be before the start date.',
    });
  }

  let interval: ReportInterval = 'month';
  if (withInterval && obj['interval'] !== undefined) {
    const raw = obj['interval'];
    if (typeof raw !== 'string') {
      fields.push({
        path: 'interval',
        code: 'INVALID_TYPE',
        message: 'This query parameter must be a string.',
      });
    } else if (!(REPORT_INTERVALS as readonly string[]).includes(raw)) {
      fields.push({
        path: 'interval',
        code: 'INVALID_VALUE',
        message: 'Choose a valid interval.',
      });
    } else {
      interval = raw as ReportInterval;
    }
  }

  if (fields.length > 0) throw validationFailed(fields);
  if (rangeFailure !== null) throw dateFailureToSeerError(rangeFailure);
  if (withInterval) {
    return { from: from as string, to: to as string, interval };
  }
  return { from: from as string, to: to as string };
}

export function parseIncomeExpenseQuery(
  query: unknown,
  options: RangeQueryOptions,
): ParsedIntervalReportQuery {
  return parseRangeQuery(query, options, true) as ParsedIntervalReportQuery;
}

export function parseBalanceHistoryQuery(
  query: unknown,
  options: RangeQueryOptions,
): ParsedIntervalReportQuery {
  return parseRangeQuery(query, options, true) as ParsedIntervalReportQuery;
}

export function parseCategoryReportQuery(
  query: unknown,
  options: RangeQueryOptions,
): ParsedRangeQuery {
  return parseRangeQuery(query, options, false) as ParsedRangeQuery;
}
