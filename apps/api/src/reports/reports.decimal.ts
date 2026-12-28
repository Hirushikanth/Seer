// Exact decimal-string arithmetic for report aggregation (PRD FX-7: converted totals are summed
// without intermediate rounding and rounded half-up to the reporting currency's scale only at
// the end). Money never becomes a JavaScript number; all operations use BigInt digit strings.
// This module also handles exact products (money * rate) which can carry more fractional digits
// than either operand.

const DECIMAL_PATTERN = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

interface ParsedDecimal {
  readonly negative: boolean;
  readonly digits: bigint;
  readonly scale: number;
}

function parseDecimal(value: string): ParsedDecimal {
  if (typeof value !== 'string' || !DECIMAL_PATTERN.test(value)) {
    throw new RangeError('Invalid decimal string');
  }
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const dot = unsigned.indexOf('.');
  const integer = dot < 0 ? unsigned : unsigned.slice(0, dot);
  const fraction = dot < 0 ? '' : unsigned.slice(dot + 1);
  const magnitude = BigInt(integer + fraction);
  return { negative: negative && magnitude !== 0n, digits: magnitude, scale: fraction.length };
}

function formatFixed(negative: boolean, digits: bigint, scale: number): string {
  let text = digits.toString();
  if (scale === 0) return negative && digits !== 0n ? `-${text}` : text;
  text = text.padStart(scale + 1, '0');
  const integerPart = text.slice(0, text.length - scale);
  const fractionPart = text.slice(text.length - scale);
  const body = `${integerPart}.${fractionPart}`;
  return negative && digits !== 0n ? `-${body}` : body;
}

function addParsed(left: ParsedDecimal, right: ParsedDecimal): string {
  const scale = Math.max(left.scale, right.scale);
  const leftDigits = left.digits * 10n ** BigInt(scale - left.scale);
  const rightDigits = right.digits * 10n ** BigInt(scale - right.scale);
  const signedLeft = left.negative ? -leftDigits : leftDigits;
  const signedRight = right.negative ? -rightDigits : rightDigits;
  const sum = signedLeft + signedRight;
  return formatFixed(sum < 0n, sum < 0n ? -sum : sum, scale);
}

export function addExact(a: string, b: string): string {
  return addParsed(parseDecimal(a), parseDecimal(b));
}

export function subtractExact(a: string, b: string): string {
  const right = parseDecimal(b);
  return addParsed(parseDecimal(a), {
    negative: !right.negative && right.digits !== 0n,
    digits: right.digits,
    scale: right.scale,
  });
}

export function multiplyExact(a: string, b: string): string {
  const left = parseDecimal(a);
  const right = parseDecimal(b);
  const digits = left.digits * right.digits;
  return formatFixed(left.negative !== right.negative, digits, left.scale + right.scale);
}

export function isZeroExact(value: string): boolean {
  return parseDecimal(value).digits === 0n;
}

// Rounds to a fixed number of decimal places, half-up (away from zero on a tie), matching the
// SQL round(numeric, scale) behaviour used by the existing budget progress calculation.
export function roundHalfUpToScale(value: string, scale: number): string {
  if (!Number.isInteger(scale) || scale < 0) {
    throw new RangeError('scale must be a non-negative integer');
  }
  const parsed = parseDecimal(value);
  let digits: bigint;
  if (scale >= parsed.scale) {
    digits = parsed.digits * 10n ** BigInt(scale - parsed.scale);
  } else {
    const divisor = 10n ** BigInt(parsed.scale - scale);
    const quotient = parsed.digits / divisor;
    const remainder = parsed.digits % divisor;
    digits = remainder * 2n >= divisor ? quotient + 1n : quotient;
  }
  return formatFixed(parsed.negative, digits, scale);
}
