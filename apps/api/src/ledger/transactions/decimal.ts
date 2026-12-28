// Exact decimal-string arithmetic for posting templates and FX rate calculation.
// Money never becomes a JavaScript number: parsing uses BigInt over the exact decimal digits.
import { MONEY_PATTERN, negateMoney } from '../../common/index.js';

interface ParsedDecimal {
  readonly negative: boolean;
  readonly integer: string;
  readonly fraction: string;
}

function parseDecimal(value: string): ParsedDecimal {
  if (!MONEY_PATTERN.test(value)) throw new RangeError('Invalid decimal string');
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const dot = unsigned.indexOf('.');
  const integer = dot < 0 ? unsigned : unsigned.slice(0, dot);
  const fraction = dot < 0 ? '' : unsigned.slice(dot + 1);
  return { negative, integer, fraction };
}

function scaledMagnitude(parsed: ParsedDecimal, scale: number): bigint {
  const magnitude = BigInt(parsed.integer + parsed.fraction.padEnd(scale, '0'));
  return parsed.negative && magnitude !== 0n ? -magnitude : magnitude;
}

function formatScaled(value: bigint, scale: number, trimFraction: boolean): string {
  const negative = value < 0n;
  const magnitude = negative ? -value : value;
  if (scale === 0) return negative && magnitude !== 0n ? `-${magnitude.toString()}` : magnitude.toString();
  let digits = magnitude.toString();
  if (digits.length <= scale) digits = digits.padStart(scale + 1, '0');
  const integerPart = digits.slice(0, digits.length - scale);
  let fractionPart = digits.slice(digits.length - scale);
  if (trimFraction) fractionPart = fractionPart.replace(/0+$/, '');
  const text = fractionPart.length > 0 ? `${integerPart}.${fractionPart}` : integerPart;
  return negative && magnitude !== 0n ? `-${text}` : text;
}

export function addMoney(a: string, b: string): string {
  const left = parseDecimal(a);
  const right = parseDecimal(b);
  const scale = Math.max(left.fraction.length, right.fraction.length);
  const sum = scaledMagnitude(left, scale) + scaledMagnitude(right, scale);
  return formatScaled(sum, scale, false);
}

export function subtractMoney(a: string, b: string): string {
  return addMoney(a, negateMoney(b));
}

export function sumMoney(values: readonly string[]): string {
  let total = '0';
  for (const value of values) total = addMoney(total, value);
  return total;
}

const RATE_SCALE = 10;
// Rates must fit the contract's 15-digit integer bound scaled by 10 decimal places.
const RATE_LIMIT_EXCLUSIVE = 10n ** 25n;

// Computes amountReceived / clearedAmount rounded half-up to at most 10 decimal places.
// Both inputs must be positive decimal strings. Throws RangeError if the rounded rate is not a
// positive rate below the contract's integer bound.
export function divideToRate(amountReceived: string, clearedAmount: string): string {
  const numeratorValue = parseDecimal(amountReceived);
  const denominatorValue = parseDecimal(clearedAmount);
  if (numeratorValue.negative || denominatorValue.negative) {
    throw new RangeError('Rate operands must be positive');
  }
  const numeratorMagnitude = scaledMagnitude(numeratorValue, numeratorValue.fraction.length);
  const denominatorMagnitude = scaledMagnitude(
    denominatorValue,
    denominatorValue.fraction.length,
  );
  if (numeratorMagnitude <= 0n || denominatorMagnitude <= 0n) {
    throw new RangeError('Rate operands must be positive');
  }
  let numerator = numeratorMagnitude;
  let denominator = denominatorMagnitude;
  const exponent =
    denominatorValue.fraction.length + RATE_SCALE - numeratorValue.fraction.length;
  if (exponent >= 0) {
    numerator *= 10n ** BigInt(exponent);
  } else {
    denominator *= 10n ** BigInt(-exponent);
  }
  let quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n >= denominator) quotient += 1n;
  if (quotient <= 0n || quotient >= RATE_LIMIT_EXCLUSIVE) {
    throw new RangeError('Rate out of range');
  }
  return formatScaled(quotient, RATE_SCALE, true);
}
