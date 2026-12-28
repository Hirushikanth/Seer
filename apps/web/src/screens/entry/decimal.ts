// String-only decimal arithmetic for the entry form: split sums, remaining refundable caps and
// the derived cross-currency rate. Mirrors apps/api/src/ledger/transactions/decimal.ts so the
// advisory client-side calculations agree with the server without ever using Number/parseFloat.

const DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/;
const RATE_SCALE = 10;

interface ParsedDecimal {
  readonly negative: boolean;
  readonly integer: string;
  readonly fraction: string;
}

function parseDecimal(value: string): ParsedDecimal {
  const trimmed = value.trim();
  if (!DECIMAL_PATTERN.test(trimmed)) throw new RangeError('Invalid decimal string');
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const dot = unsigned.indexOf('.');
  const integer = dot < 0 ? unsigned : unsigned.slice(0, dot);
  const fraction = dot < 0 ? '' : unsigned.slice(dot + 1);
  return { negative, integer, fraction };
}

export function isDecimalString(value: string): boolean {
  return DECIMAL_PATTERN.test(value.trim());
}

function scaledMagnitude(parsed: ParsedDecimal, scale: number): bigint {
  const magnitude = BigInt(parsed.integer + parsed.fraction.padEnd(scale, '0'));
  return parsed.negative && magnitude !== 0n ? -magnitude : magnitude;
}

function formatScaled(value: bigint, scale: number, trimFraction: boolean): string {
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  if (scale === 0) {
    return negative && magnitude !== 0n ? `-${magnitude.toString()}` : magnitude.toString();
  }
  let digits = magnitude.toString();
  if (digits.length <= scale) digits = digits.padStart(scale + 1, '0');
  const integerPart = digits.slice(0, digits.length - scale);
  let fractionPart = digits.slice(digits.length - scale);
  if (trimFraction) fractionPart = fractionPart.replace(/0+$/, '');
  const text = fractionPart.length > 0 ? `${integerPart}.${fractionPart}` : integerPart;
  return negative && magnitude !== 0n ? `-${text}` : text;
}

export function addDecimals(a: string, b: string): string {
  const left = parseDecimal(a);
  const right = parseDecimal(b);
  const scale = Math.max(left.fraction.length, right.fraction.length);
  const sum = scaledMagnitude(left, scale) + scaledMagnitude(right, scale);
  return formatScaled(sum, scale, true);
}

export function subtractDecimals(a: string, b: string): string {
  const left = parseDecimal(a);
  const right = parseDecimal(b);
  const scale = Math.max(left.fraction.length, right.fraction.length);
  const difference = scaledMagnitude(left, scale) - scaledMagnitude(right, scale);
  return formatScaled(difference, scale, true);
}

export function sumDecimals(values: readonly string[]): string {
  let total = '0';
  for (const value of values) total = addDecimals(total, value);
  return total;
}

/** Returns -1, 0 or 1 comparing exact decimal values. */
export function compareDecimals(a: string, b: string): number {
  const left = parseDecimal(a);
  const right = parseDecimal(b);
  const scale = Math.max(left.fraction.length, right.fraction.length);
  const leftValue = scaledMagnitude(left, scale);
  const rightValue = scaledMagnitude(right, scale);
  if (leftValue < rightValue) return -1;
  if (leftValue > rightValue) return 1;
  return 0;
}

export function absDecimal(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('-') ? trimmed.slice(1) : trimmed;
}

// amountReceived / (amountSent - fee), rounded half-up to at most 10 decimal places and
// trimmed. Returns null when the inputs are missing, malformed or cannot produce a positive rate.
export function deriveRate(amountReceived: string, amountSent: string, fee: string): string | null {
  if (!isDecimalString(amountReceived) || !isDecimalString(amountSent) || !isDecimalString(fee)) {
    return null;
  }
  try {
    if (
      compareDecimals(amountReceived, '0') <= 0 ||
      compareDecimals(amountSent, '0') <= 0 ||
      compareDecimals(fee, '0') < 0
    ) {
      return null;
    }
    const cleared = subtractDecimals(amountSent, fee);
    if (compareDecimals(cleared, '0') <= 0) return null;

    const numeratorValue = parseDecimal(amountReceived);
    const denominatorValue = parseDecimal(cleared);
    const numerator = scaledMagnitude(numeratorValue, numeratorValue.fraction.length);
    const denominator = scaledMagnitude(denominatorValue, denominatorValue.fraction.length);

    // numerator / denominator * 10^RATE_SCALE, exactly, then half-up rounding with BigInt.
    const exponent =
      denominatorValue.fraction.length + RATE_SCALE - numeratorValue.fraction.length;
    let scaledNumerator = numerator;
    let scaledDenominator = denominator;
    if (exponent >= 0) {
      scaledNumerator *= 10n ** BigInt(exponent);
    } else {
      scaledDenominator *= 10n ** BigInt(-exponent);
    }
    let quotient = scaledNumerator / scaledDenominator;
    const remainder = scaledNumerator % scaledDenominator;
    if (remainder * 2n >= scaledDenominator) quotient += 1n;
    if (quotient <= 0n) return null;
    return formatScaled(quotient, RATE_SCALE, true);
  } catch {
    return null;
  }
}
