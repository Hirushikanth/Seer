import { describe, expect, it } from 'vitest';
import {
  absDecimal,
  addDecimals,
  compareDecimals,
  deriveRate,
  isDecimalString,
  subtractDecimals,
  sumDecimals,
} from './decimal';

describe('decimal string helpers', () => {
  it('adds and subtracts exact decimal strings without floating point', () => {
    expect(addDecimals('0.1', '0.2')).toBe('0.3');
    expect(addDecimals('100.00', '30.5')).toBe('130.5');
    expect(subtractDecimals('100.00', '30.5')).toBe('69.5');
    expect(subtractDecimals('100.00', '100.00')).toBe('0');
    expect(subtractDecimals('0.3', '0.1')).toBe('0.2');
    expect(sumDecimals(['10.10', '20.20', '0.70'])).toBe('31');
    expect(addDecimals('999999999999999.99', '0.01')).toBe('1000000000000000');
  });

  it('compares values exactly across scales and signs', () => {
    expect(compareDecimals('10.50', '10.5')).toBe(0);
    expect(compareDecimals('10.50', '10.51')).toBe(-1);
    expect(compareDecimals('10.51', '10.50')).toBe(1);
    expect(compareDecimals('0.10', '0.1')).toBe(0);
    expect(compareDecimals('-1', '1')).toBe(-1);
    expect(compareDecimals('0', '-0.01')).toBe(1);
    expect(absDecimal('-12.30')).toBe('12.30');
  });

  it('validates decimal strings and rejects malformed input', () => {
    expect(isDecimalString('12.30')).toBe(true);
    expect(isDecimalString('-3')).toBe(true);
    expect(isDecimalString('1e3')).toBe(false);
    expect(isDecimalString('')).toBe(false);
    expect(isDecimalString('+1')).toBe(false);
    expect(() => addDecimals('1,000', '1')).toThrow(RangeError);
  });

  it('derives the cross-currency rate half-up to at most 10 decimal places', () => {
    expect(deriveRate('100.50', '30000', '100')).toBe('0.003361204');
    expect(deriveRate('1', '3', '0')).toBe('0.3333333333');
    expect(deriveRate('2', '3', '0')).toBe('0.6666666667');
    expect(deriveRate('100', '30000', '0')).toBe('0.0033333333');
    expect(deriveRate('1', '2', '0')).toBe('0.5');
    expect(deriveRate('305.1234567891', '1', '0')).toBe('305.1234567891');
  });

  it('returns null for rates that cannot be computed safely', () => {
    expect(deriveRate('100', '100', '100')).toBeNull();
    expect(deriveRate('100', '50', '60')).toBeNull();
    expect(deriveRate('0', '100', '0')).toBeNull();
    expect(deriveRate('100', '0', '0')).toBeNull();
    expect(deriveRate('100', '100', '-1')).toBeNull();
    expect(deriveRate('abc', '100', '0')).toBeNull();
    expect(deriveRate('', '100', '0')).toBeNull();
  });
});
