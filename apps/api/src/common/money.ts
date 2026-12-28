// Decimal money and rate validation helpers
// (docs/planning/07-API-Contract.md section 1 "Money and rates", section 8 DTO types).
//
// Money NEVER becomes a JavaScript number in this module: values stay decimal strings and
// comparison/negation use string/BigInt arithmetic only. Validation is pure and synchronous;
// callers fetch the currency's decimal_places (0-4) from `currencies` and pass it in.
//
// Contract rules implemented here:
// - Decimal string shape: ^-?(0|[1-9][0-9]{0,14})(\.[0-9]+)?$ (the 15-digit integer bound keeps
//   every valid value below 1,000,000,000,000,000; no '+', spaces or exponent).
// - Amounts have no more decimal places than the currency allows; excess decimals are rejected,
//   never rounded.
// - Rates are positive, at most 10 decimal places and use the same integer bound.
// - Entry amounts are positive and the transaction type carries direction; postings/balances are
//   signed. applyMoneySign() is the sign-application helper for callers.
// - Failure codes in FieldError are stable server-side field detail codes; request values are
//   never echoed in messages.

export const MONEY_PATTERN = /^-?(0|[1-9][0-9]{0,14})(\.[0-9]+)?$/;
export const MONEY_MAX_INTEGER_DIGITS = 15;
export const MONEY_ABSOLUTE_LIMIT_EXCLUSIVE = 1_000_000_000_000_000n;
export const MAX_RATE_DECIMAL_PLACES = 10;
export const MAX_CURRENCY_DECIMAL_PLACES = 4;

export type MoneyMode = 'SIGNED' | 'POSITIVE' | 'NON_NEGATIVE';

export type MoneyValidationErrorCode =
  | 'REQUIRED'
  | 'INVALID_TYPE'
  | 'INVALID_FORMAT'
  | 'TOO_MANY_DECIMALS'
  | 'NOT_POSITIVE'
  | 'NEGATIVE_NOT_ALLOWED';

export interface MoneyValidationFailure {
  readonly ok: false;
  readonly code: MoneyValidationErrorCode;
  readonly message: string;
}

export interface MoneyValidationSuccess {
  readonly ok: true;
  readonly value: string;
}

export type MoneyValidationResult = MoneyValidationSuccess | MoneyValidationFailure;

export interface MoneyValidationOptions {
  readonly decimalPlaces: number;
  readonly mode?: MoneyMode;
  // Optional currency code used only to build the generic TOO_MANY_DECIMALS message.
  readonly currency?: string;
}

function assertDecimalPlaces(decimalPlaces: number): void {
  if (
    !Number.isInteger(decimalPlaces) ||
    decimalPlaces < 0 ||
    decimalPlaces > MAX_CURRENCY_DECIMAL_PLACES
  ) {
    throw new RangeError('currency decimalPlaces must be an integer between 0 and 4');
  }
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

function failure(code: MoneyValidationErrorCode, message: string): MoneyValidationFailure {
  return { ok: false, code, message };
}

function validateDecimalString(
  value: unknown,
  maxDecimalPlaces: number,
  mode: MoneyMode,
  formatMessage: string,
  tooManyDecimalsMessage: string,
  positiveMessage: string,
  negativeMessage: string,
): MoneyValidationResult {
  if (value === undefined) return failure('REQUIRED', 'This field is required.');
  if (typeof value !== 'string') {
    return failure('INVALID_TYPE', 'This field must be a string.');
  }
  if (!MONEY_PATTERN.test(value)) {
    return failure('INVALID_FORMAT', formatMessage);
  }
  const places = decimalPlacesOf(value);
  if (places > maxDecimalPlaces) {
    return failure('TOO_MANY_DECIMALS', tooManyDecimalsMessage);
  }
  if (mode === 'POSITIVE' || mode === 'NON_NEGATIVE') {
    if (hasOnlyZeroDigits(value)) {
      if (mode === 'POSITIVE') return failure('NOT_POSITIVE', positiveMessage);
      return { ok: true, value };
    }
    if (value.startsWith('-')) {
      if (mode === 'POSITIVE') return failure('NOT_POSITIVE', positiveMessage);
      return failure('NEGATIVE_NOT_ALLOWED', negativeMessage);
    }
  }
  return { ok: true, value };
}

// Validates a signed or positive money string against the currency's allowed decimal places.
// Default mode is SIGNED (postings/balances); entry amounts use POSITIVE and fees use
// NON_NEGATIVE.
export function validateMoney(
  value: unknown,
  options: MoneyValidationOptions,
): MoneyValidationResult {
  assertDecimalPlaces(options.decimalPlaces);
  const mode = options.mode ?? 'SIGNED';
  const currencyLabel = options.currency ?? 'The currency';
  const places = options.decimalPlaces;
  const placesLabel = `${String(places)} decimal place${places === 1 ? '' : 's'}`;
  return validateDecimalString(
    value,
    places,
    mode,
    'Enter a decimal amount as a string (no exponent, spaces or leading plus).',
    `${currencyLabel} allows ${placesLabel}.`,
    'Amount must be greater than zero.',
    'Amount must not be negative.',
  );
}

// Validates a money string constrained by a specific mode without repeating options.
export function validateSignedMoney(
  value: unknown,
  decimalPlaces: number,
  currency?: string,
): MoneyValidationResult {
  return validateMoney(value, optionalCurrency({ decimalPlaces, mode: 'SIGNED' }, currency));
}

export function validatePositiveMoney(
  value: unknown,
  decimalPlaces: number,
  currency?: string,
): MoneyValidationResult {
  return validateMoney(value, optionalCurrency({ decimalPlaces, mode: 'POSITIVE' }, currency));
}

export function validateNonNegativeMoney(
  value: unknown,
  decimalPlaces: number,
  currency?: string,
): MoneyValidationResult {
  return validateMoney(value, optionalCurrency({ decimalPlaces, mode: 'NON_NEGATIVE' }, currency));
}

function optionalCurrency(
  base: MoneyValidationOptions,
  currency: string | undefined,
): MoneyValidationOptions {
  return currency === undefined ? base : { ...base, currency };
}

// Validates an exchange rate: same decimal string shape, positive, at most 10 decimal places,
// same 15-digit integer bound.
export function validateRate(value: unknown): MoneyValidationResult {
  return validateDecimalString(
    value,
    MAX_RATE_DECIMAL_PLACES,
    'POSITIVE',
    'Enter a positive decimal rate as a string (no exponent, spaces or leading plus).',
    `Rate allows at most ${String(MAX_RATE_DECIMAL_PLACES)} decimal places.`,
    'Rate must be greater than zero.',
    'Rate must be greater than zero.',
  );
}

export function toMoneyFieldError(
  path: string,
  failure: MoneyValidationFailure,
): { path: string; code: string; message: string } {
  return { path, code: failure.code, message: failure.message };
}

function assertValidMoneyString(value: string): void {
  if (typeof value !== 'string' || !MONEY_PATTERN.test(value)) {
    throw new RangeError('Invalid money string');
  }
}

function fractionLength(value: string): number {
  const dot = value.indexOf('.');
  return dot < 0 ? 0 : value.length - dot - 1;
}

function scaledBigInt(value: string, scale: number): bigint {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const dot = unsigned.indexOf('.');
  const integer = dot < 0 ? unsigned : unsigned.slice(0, dot);
  const fraction = dot < 0 ? '' : unsigned.slice(dot + 1);
  const magnitude = BigInt(integer + fraction.padEnd(scale, '0'));
  return negative && magnitude !== 0n ? -magnitude : magnitude;
}

export function moneyEquals(a: string, b: string): boolean {
  assertValidMoneyString(a);
  assertValidMoneyString(b);
  return compareMoney(a, b) === 0;
}

// Numeric comparison without floats; returns -1, 0 or 1.
export function compareMoney(a: string, b: string): -1 | 0 | 1 {
  assertValidMoneyString(a);
  assertValidMoneyString(b);
  const scale = Math.max(fractionLength(a), fractionLength(b));
  const left = scaledBigInt(a, scale);
  const right = scaledBigInt(b, scale);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function isZeroMoney(value: string): boolean {
  assertValidMoneyString(value);
  const unsigned = value.startsWith('-') ? value.slice(1) : value;
  return hasOnlyZeroDigits(unsigned);
}

function stripLeadingMinus(value: string): string {
  return value.startsWith('-') ? value.slice(1) : value;
}

export function negateMoney(value: string): string {
  assertValidMoneyString(value);
  const unsigned = stripLeadingMinus(value);
  if (isZeroMoney(unsigned)) return unsigned;
  return value.startsWith('-') ? unsigned : `-${unsigned}`;
}

export function absMoney(value: string): string {
  assertValidMoneyString(value);
  return stripLeadingMinus(value);
}

// Multiplies a money string by +1 or -1 without changing its decimal places. Zero stays positive
// (no "-0"). The input must already satisfy MONEY_PATTERN; negative inputs are flipped, so
// applyMoneySign('10.50', -1) === '-10.50' and applyMoneySign('-10.50', -1) === '10.50'.
export function applyMoneySign(amount: string, sign: 1 | -1): string {
  assertValidMoneyString(amount);
  if (sign !== 1 && sign !== -1) throw new RangeError('sign must be 1 or -1');
  const unsigned = stripLeadingMinus(amount);
  if (isZeroMoney(unsigned)) return unsigned;
  const currentlyNegative = amount.startsWith('-');
  const shouldBeNegative = sign === -1 ? !currentlyNegative : currentlyNegative;
  return shouldBeNegative ? `-${unsigned}` : unsigned;
}

export function moneyDecimalPlaces(value: string): number {
  assertValidMoneyString(value);
  return fractionLength(value);
}
