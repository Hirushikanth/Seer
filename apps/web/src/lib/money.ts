// Client-side money string validation mirroring the API rules
// (apps/api/src/common/money.ts; docs/planning/07-API-Contract.md section 1 "Money and rates").
// Inputs and outputs are strings; nothing here converts money to a JavaScript number.
// Client checks are advisory: the API stays authoritative.

export const MONEY_PATTERN = /^-?(0|[1-9][0-9]{0,14})(\.[0-9]+)?$/;
export const MONEY_MAX_INTEGER_DIGITS = 15;
export const MAX_CURRENCY_DECIMAL_PLACES = 4;

export type MoneyMode = 'SIGNED' | 'POSITIVE' | 'NON_NEGATIVE';

export type MoneyValidationErrorCode =
  | 'REQUIRED'
  | 'INVALID_FORMAT'
  | 'TOO_MANY_DECIMALS'
  | 'NOT_POSITIVE'
  | 'NEGATIVE_NOT_ALLOWED';

export interface MoneyValidationOptions {
  readonly decimalPlaces: number;
  readonly mode?: MoneyMode;
  /** Currency code used only to build the "LKR allows 2 decimal places." message. */
  readonly currency?: string;
}

export type MoneyValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: MoneyValidationErrorCode; readonly message: string };

function failure(code: MoneyValidationErrorCode, message: string): MoneyValidationResult {
  return { ok: false, code, message };
}

function decimalPlacesOf(value: string): number {
  const dot = value.indexOf('.');
  return dot < 0 ? 0 : value.length - dot - 1;
}

function hasOnlyZeroDigits(value: string): boolean {
  for (const char of value) {
    if (char !== '0' && char !== '.' && char !== '-') return false;
  }
  return value.includes('0');
}

export function validateMoneyString(
  value: string,
  options: MoneyValidationOptions,
): MoneyValidationResult {
  const { decimalPlaces } = options;
  if (
    !Number.isInteger(decimalPlaces) ||
    decimalPlaces < 0 ||
    decimalPlaces > MAX_CURRENCY_DECIMAL_PLACES
  ) {
    throw new RangeError('currency decimalPlaces must be an integer between 0 and 4');
  }
  const mode = options.mode ?? 'SIGNED';
  const currencyLabel = options.currency ?? 'The currency';
  const placesLabel = `${String(decimalPlaces)} decimal place${decimalPlaces === 1 ? '' : 's'}`;

  if (value === '') return failure('REQUIRED', 'This field is required.');
  if (!MONEY_PATTERN.test(value)) {
    return failure(
      'INVALID_FORMAT',
      'Enter a decimal amount as a string (no exponent, spaces or leading plus).',
    );
  }
  if (decimalPlacesOf(value) > decimalPlaces) {
    return failure('TOO_MANY_DECIMALS', `${currencyLabel} allows ${placesLabel}.`);
  }
  if (mode === 'POSITIVE' || mode === 'NON_NEGATIVE') {
    if (hasOnlyZeroDigits(value)) {
      if (mode === 'POSITIVE') return failure('NOT_POSITIVE', 'Amount must be greater than zero.');
      return { ok: true };
    }
    if (value.startsWith('-')) {
      if (mode === 'POSITIVE') return failure('NOT_POSITIVE', 'Amount must be greater than zero.');
      return failure('NEGATIVE_NOT_ALLOWED', 'Amount must not be negative.');
    }
  }
  return { ok: true };
}
