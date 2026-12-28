// Display and error helpers for the security settings screen.
import { apiErrorMessage, describeRateLimit, isApiError } from '../../../lib/api-client';
import { formatDate } from '../../../lib/format';
import type { DateFormat } from '../../../lib/types';

export const WRONG_CURRENT_PASSWORD_MESSAGE =
  'Current password is not correct. Check it and try again.';

export function securityErrorMessage(error: unknown, fallback: string): string {
  if (isApiError(error) && (error.status === 429 || error.code === 'RATE_LIMITED')) {
    return describeRateLimit(error);
  }
  return apiErrorMessage(error, fallback);
}

/** Formats a UTC ISO timestamp in the user's time zone with their date format. */
export function formatTimestamp(value: string, dateFormat: DateFormat, timeZone: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((entry) => entry.type === type)?.value ?? '';
  const isoDate = `${part('year')}-${part('month')}-${part('day')}`;
  return `${formatDate(isoDate, dateFormat)} ${part('hour').padStart(2, '0')}:${part('minute').padStart(2, '0')}`;
}

/** Short display form of a UUID for inline labels. */
export function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}
