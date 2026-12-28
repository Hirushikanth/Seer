// Display formatting helpers. Money is handled as decimal STRINGS end to end: grouping,
// separator conversion, padding and display rounding all use string manipulation only, never
// floating point. Values passed back to the API are never produced here.
import type { DateFormat, NumberFormat, ThemePreference } from './types';

export type ResolvedTheme = 'light' | 'dark';

// --- Dates ---------------------------------------------------------------------------------

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

// Strict YYYY-MM-DD check including real calendar dates (rejects 2025-02-30, 2025-13-01, ...).
export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(year, month);
}

// Formats a stored YYYY-MM-DD calendar date per the user's dateFormat preference. Invalid
// input is returned unchanged so a display helper never hides bad data or throws.
export function formatDate(value: string, dateFormat: DateFormat = 'YYYY-MM-DD'): string {
  if (!isValidIsoDate(value)) return value;
  if (dateFormat === 'YYYY-MM-DD') return value;
  const [year = '', month = '', day = ''] = value.split('-');
  if (dateFormat === 'DD/MM/YYYY') return `${day}/${month}/${year}`;
  return `${month}/${day}/${year}`;
}

// Formats a UTC ISO timestamp in the user's time zone with their date format (YYYY-MM-DD,
// DD/MM/YYYY or MM/DD/YYYY plus 24-hour HH:mm). Invalid input is returned unchanged.
export function formatTimestamp(
  value: string,
  dateFormat: DateFormat = 'YYYY-MM-DD',
  timeZone = 'UTC',
): string {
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

// Today's calendar date (YYYY-MM-DD) in a time zone, using Intl (no manual offset math).
export function todayIsoDate(timeZone = 'UTC', now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((entry) => entry.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export { ISO_DATE_SHAPE };

// --- Money (display only) ------------------------------------------------------------------

interface NumberSeparators {
  readonly group: string;
  readonly decimal: string;
}

export const NUMBER_FORMAT_SEPARATORS: Readonly<Record<NumberFormat, NumberSeparators>> = {
  '1,234.56': { group: ',', decimal: '.' },
  '1.234,56': { group: '.', decimal: ',' },
  '1 234,56': { group: ' ', decimal: ',' },
};

const DISPLAY_DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/;

function incrementDigits(digits: string): string {
  const chars = [...digits];
  let carry = 1;
  for (let index = chars.length - 1; index >= 0 && carry === 1; index -= 1) {
    const next = (chars[index] ?? '0').charCodeAt(0) - 48 + carry;
    if (next === 10) {
      chars[index] = '0';
    } else {
      chars[index] = String.fromCharCode(48 + next);
      carry = 0;
    }
  }
  return (carry === 1 ? '1' : '') + chars.join('');
}

function groupDigits(digits: string, separator: string): string {
  let grouped = '';
  for (let index = 0; index < digits.length; index += 1) {
    if (index > 0 && (digits.length - index) % 3 === 0) grouped += separator;
    grouped += digits[index] ?? '';
  }
  return grouped;
}

// Rounds a decimal string half-up to at most `decimalPlaces` fractional digits and pads with
// zeros to exactly that many places. String-only (used for DISPLAY; never for API payloads).
export function roundMoneyString(value: string, decimalPlaces: number): string {
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 10) {
    throw new RangeError('decimalPlaces must be an integer between 0 and 10');
  }
  if (!DISPLAY_DECIMAL_PATTERN.test(value)) {
    throw new RangeError('Invalid decimal string');
  }
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [integerRaw = '0', fractionRaw = ''] = unsigned.split('.');
  let integerPart = integerRaw;
  let fractionPart = fractionRaw;

  if (fractionPart.length <= decimalPlaces) {
    fractionPart = fractionPart.padEnd(decimalPlaces, '0');
  } else {
    const roundUp = (fractionPart[decimalPlaces] ?? '0') >= '5';
    fractionPart = fractionPart.slice(0, decimalPlaces);
    if (roundUp) {
      const combined = incrementDigits(integerPart + fractionPart);
      const splitAt = combined.length - decimalPlaces;
      integerPart = combined.slice(0, splitAt);
      fractionPart = combined.slice(splitAt);
    }
  }

  const magnitude = decimalPlaces === 0 ? integerPart : `${integerPart}.${fractionPart}`;
  const isZero = /^0+(\.0*)?$/.test(magnitude);
  return `${negative && !isZero ? '-' : ''}${magnitude}`;
}

export interface FormatMoneyOptions {
  /** Currency code shown as a prefix, e.g. "LKR 1,234.56". */
  readonly currency?: string;
  /** Currency decimal places. When given, the display value is padded/rounded to this scale. */
  readonly decimalPlaces?: number;
}

// Groups and re-separates a decimal money string per the user's numberFormat preference.
// The fraction is preserved exactly as supplied unless decimalPlaces is given. Unparseable
// input is returned unchanged.
export function formatMoney(
  value: string,
  numberFormat: NumberFormat,
  options: FormatMoneyOptions = {},
): string {
  const trimmed = value.trim();
  if (!DISPLAY_DECIMAL_PATTERN.test(trimmed)) return value;
  const normalized =
    options.decimalPlaces === undefined
      ? trimmed
      : roundMoneyString(trimmed, options.decimalPlaces);
  const separators = NUMBER_FORMAT_SEPARATORS[numberFormat];
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(normalized);
  if (match === null) return value;
  const sign = match[1] ?? '';
  const integerPart = groupDigits(match[2] ?? '0', separators.group);
  const fractionPart = match[3] === undefined ? '' : `${separators.decimal}${match[3]}`;
  const formatted = `${sign}${integerPart}${fractionPart}`;
  return options.currency === undefined ? formatted : `${options.currency} ${formatted}`;
}

// --- Theme ---------------------------------------------------------------------------------

// Resolves the stored theme preference against the OS colour-scheme preference.
export function resolveTheme(
  preference: ThemePreference | undefined | null,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === 'light' || preference === 'dark') return preference;
  return systemPrefersDark ? 'dark' : 'light';
}

// Applies the resolved theme to the root element as data-theme. Tailwind's dark variant is
// bound to [data-theme="dark"] in src/index.css, so no inline styles are needed.
export function applyTheme(
  theme: ResolvedTheme,
  root: HTMLElement = document.documentElement,
): void {
  root.dataset['theme'] = theme;
}
