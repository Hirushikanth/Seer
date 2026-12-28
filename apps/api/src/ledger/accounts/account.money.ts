// Money string formatting and valuation arithmetic for the accounts module. Never converts a
// money value to a JavaScript number; all arithmetic is exact BigInt decimal work on decimal
// strings (docs/planning/07-API-Contract.md section 1 "Money and rates").

const DECIMAL_PATTERN = /^-?(0|[1-9][0-9]{0,14})(\.[0-9]+)?$/;

interface ParsedDecimal {
  readonly negative: boolean;
  readonly digits: bigint;
  readonly scale: number;
}

function parseDecimal(value: string): ParsedDecimal {
  if (!DECIMAL_PATTERN.test(value)) throw new RangeError('Invalid decimal string');
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const dot = unsigned.indexOf('.');
  const integerPart = dot < 0 ? unsigned : unsigned.slice(0, dot);
  const fractionPart = dot < 0 ? '' : unsigned.slice(dot + 1);
  return {
    negative,
    digits: BigInt(integerPart + fractionPart),
    scale: fractionPart.length,
  };
}

function pow10(exponent: number): bigint {
  return 10n ** BigInt(exponent);
}

function formatSigned(negative: boolean, magnitude: bigint, scale: number): string {
  const digits = magnitude.toString();
  let body: string;
  if (scale === 0) {
    body = digits;
  } else {
    const padded = digits.padStart(scale + 1, '0');
    body = `${padded.slice(0, padded.length - scale)}.${padded.slice(padded.length - scale)}`;
  }
  return negative && magnitude !== 0n ? `-${body}` : body;
}

// Rounds the magnitude half-up (away from zero on a tie) to the target scale.
function roundMagnitude(magnitude: bigint, fromScale: number, toScale: number): bigint {
  if (toScale === fromScale) return magnitude;
  if (toScale > fromScale) return magnitude * pow10(toScale - fromScale);
  const divisor = pow10(fromScale - toScale);
  const quotient = magnitude / divisor;
  const remainder = magnitude % divisor;
  const half = divisor / 2n;
  return remainder >= half ? quotient + 1n : quotient;
}

function signedMinor(parsed: ParsedDecimal, scale: number): bigint {
  const magnitude = roundMagnitude(parsed.digits, parsed.scale, scale);
  return parsed.negative ? -magnitude : magnitude;
}

// Formats a PostgreSQL numeric text representation to the currency's fixed decimal scale.
export function formatMoneyToScale(value: string, scale: number): string {
  const parsed = parseDecimal(value);
  const magnitude = roundMagnitude(parsed.digits, parsed.scale, scale);
  return formatSigned(parsed.negative, magnitude, scale);
}

// Multiplies a signed money string by a positive rate string and rounds half-up to targetScale.
export function multiplyMoneyByRate(
  balance: string,
  rate: string,
  targetScale: number,
): string {
  const money = parseDecimal(balance);
  const rateParsed = parseDecimal(rate);
  if (rateParsed.negative || rateParsed.digits <= 0n) {
    throw new RangeError('Rate must be positive');
  }
  const product = money.digits * rateParsed.digits;
  const magnitude = roundMagnitude(product, money.scale + rateParsed.scale, targetScale);
  return formatSigned(money.negative, magnitude, targetScale);
}

// Computes left - right at a fixed scale (used for card available credit).
export function subtractMoneyAtScale(left: string, right: string, scale: number): string {
  const result = signedMinor(parseDecimal(left), scale) - signedMinor(parseDecimal(right), scale);
  const negative = result < 0n;
  return formatSigned(negative, negative ? -result : result, scale);
}

// Normalizes a stored rate string by dropping insignificant trailing fractional zeros.
export function normalizeRateString(value: string): string {
  parseDecimal(value);
  const dot = value.indexOf('.');
  if (dot < 0) return value;
  const integerPart = value.slice(0, dot);
  const fraction = value.slice(dot + 1).replace(/0+$/, '');
  return fraction.length === 0 ? integerPart : `${integerPart}.${fraction}`;
}
