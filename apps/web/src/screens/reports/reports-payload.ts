// Pure range, validation and error-mapping helpers for the Reports screen. Dates are YYYY-MM-DD
// calendar strings; from and to are inclusive and from must be on or before to.
import { apiErrorMessage, describeRateLimit, isApiError } from '../../lib/api-client';
import { formatDate, todayIsoDate } from '../../lib/format';
import { validateDateString } from '../../lib/validation';
import type { DateFormat } from '../../lib/types';
import type { ReportInterval, ReportRange, ReportView } from './reports-api';

export const REPORT_MIN_DATE = '2000-01-01';

export const REPORT_INTERVALS: readonly ReportInterval[] = ['day', 'week', 'month', 'year'];

export const INTERVAL_LABELS: Readonly<Record<ReportInterval, string>> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
  year: 'Year',
};

export const REPORT_VIEWS: readonly { readonly id: ReportView; readonly label: string }[] = [
  { id: 'income-expense', label: 'Income vs expense' },
  { id: 'categories', label: 'Category breakdown' },
  { id: 'balance-history', label: 'Balance history' },
];

export type ReportField = 'from' | 'to' | 'interval';
export type ReportFieldErrors = Partial<Record<ReportField, string>>;

export function isReportInterval(value: string | null): value is ReportInterval {
  return value !== null && (REPORT_INTERVALS as readonly string[]).includes(value);
}

export function defaultReportRange(timeZone: string, now: Date = new Date()): ReportRange {
  const today = todayIsoDate(timeZone, now);
  return { from: `${today.slice(0, 7)}-01`, to: today, interval: 'month' };
}

/** Resolves the applied range from URL query params, falling back to the current month. */
export function resolveReportRange(
  query: URLSearchParams,
  options: { readonly timeZone: string; readonly today: string },
): ReportRange {
  const defaults = defaultReportRange(options.timeZone);
  const rawInterval = query.get('interval');
  const interval = isReportInterval(rawInterval) ? rawInterval : defaults.interval;
  const from = query.get('from');
  const to = query.get('to');
  const dateOk = (value: string | null): value is string =>
    value !== null &&
    validateDateString(value, { minDate: REPORT_MIN_DATE, maxDate: options.today }).ok;
  if (dateOk(from) && dateOk(to) && from <= to) {
    return { from, to, interval };
  }
  return { ...defaults, interval };
}

export function validateReportRange(values: ReportRange, today: string): ReportFieldErrors {
  const errors: ReportFieldErrors = {};
  const fromCheck = validateDateString(values.from, { minDate: REPORT_MIN_DATE, maxDate: today });
  if (!fromCheck.ok) errors.from = fromCheck.message;
  const toCheck = validateDateString(values.to, { minDate: REPORT_MIN_DATE, maxDate: today });
  if (!toCheck.ok) errors.to = toCheck.message;
  if (errors.from === undefined && errors.to === undefined && values.from > values.to) {
    errors.to = 'The end date must not be before the start date.';
  }
  if (!isReportInterval(values.interval)) {
    errors.interval = 'Choose a valid interval.';
  }
  return errors;
}

/** Maps server 422 field errors from a report query onto the range controls. */
export function reportFieldErrorsFromApi(error: unknown): ReportFieldErrors {
  if (!isApiError(error) || error.status !== 422) return {};
  const errors: ReportFieldErrors = {};
  for (const field of error.fields) {
    if (field.path === 'from' || field.path === 'to' || field.path === 'interval') {
      if (errors[field.path] === undefined) errors[field.path] = field.message;
    }
  }
  return errors;
}

export function reportErrorMessage(error: unknown): string {
  if (isApiError(error) && error.status === 429) return describeRateLimit(error);
  return apiErrorMessage(error, 'Could not load the report. Please try again.');
}

export function periodLabel(from: string, to: string, dateFormat: DateFormat): string {
  return `${formatDate(from, dateFormat)} – ${formatDate(to, dateFormat)}`;
}
