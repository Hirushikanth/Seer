import { describe, expect, it } from 'vitest';
import { MONEY_PATTERN, validateMoneyString } from './money';

describe('validateMoneyString', () => {
  it('requires a value', () => {
    expect(validateMoneyString('', { decimalPlaces: 2 })).toMatchObject({
      ok: false,
      code: 'REQUIRED',
    });
  });

  it('accepts valid decimal strings', () => {
    expect(validateMoneyString('0', { decimalPlaces: 0 })).toEqual({ ok: true });
    expect(validateMoneyString('1234.56', { decimalPlaces: 2 })).toEqual({ ok: true });
    expect(validateMoneyString('-12.5', { decimalPlaces: 2 })).toEqual({ ok: true });
    expect(validateMoneyString('999999999999999', { decimalPlaces: 0 })).toEqual({ ok: true });
  });

  it('rejects formats the API pattern rejects', () => {
    for (const bad of ['+12', '1,234.56', '1e3', '01', '.5', '5.', ' 5', '5 ', '12.34.5', '1 000']) {
      expect(MONEY_PATTERN.test(bad)).toBe(false);
      expect(validateMoneyString(bad, { decimalPlaces: 2 })).toMatchObject({
        ok: false,
        code: 'INVALID_FORMAT',
      });
    }
    expect(validateMoneyString('1000000000000000', { decimalPlaces: 2 })).toMatchObject({
      ok: false,
      code: 'INVALID_FORMAT',
    });
  });

  it('enforces decimal places per currency, including zero-decimal JPY', () => {
    expect(validateMoneyString('12.345', { decimalPlaces: 2, currency: 'LKR' })).toEqual({
      ok: false,
      code: 'TOO_MANY_DECIMALS',
      message: 'LKR allows 2 decimal places.',
    });
    expect(validateMoneyString('12.5', { decimalPlaces: 0, currency: 'JPY' })).toEqual({
      ok: false,
      code: 'TOO_MANY_DECIMALS',
      message: 'JPY allows 0 decimal places.',
    });
    expect(validateMoneyString('12', { decimalPlaces: 0, currency: 'JPY' })).toEqual({ ok: true });
    expect(validateMoneyString('12.5', { decimalPlaces: 1, currency: 'X' })).toEqual({ ok: true });
  });

  it('applies POSITIVE mode', () => {
    expect(validateMoneyString('0', { decimalPlaces: 2, mode: 'POSITIVE' })).toMatchObject({
      ok: false,
      code: 'NOT_POSITIVE',
    });
    expect(validateMoneyString('0.00', { decimalPlaces: 2, mode: 'POSITIVE' })).toMatchObject({
      ok: false,
      code: 'NOT_POSITIVE',
    });
    expect(validateMoneyString('-5', { decimalPlaces: 2, mode: 'POSITIVE' })).toMatchObject({
      ok: false,
      code: 'NOT_POSITIVE',
    });
    expect(validateMoneyString('0.01', { decimalPlaces: 2, mode: 'POSITIVE' })).toEqual({
      ok: true,
    });
  });

  it('applies NON_NEGATIVE mode', () => {
    expect(validateMoneyString('0', { decimalPlaces: 2, mode: 'NON_NEGATIVE' })).toEqual({
      ok: true,
    });
    expect(validateMoneyString('0.00', { decimalPlaces: 2, mode: 'NON_NEGATIVE' })).toEqual({
      ok: true,
    });
    expect(validateMoneyString('-0.01', { decimalPlaces: 2, mode: 'NON_NEGATIVE' })).toEqual({
      ok: false,
      code: 'NEGATIVE_NOT_ALLOWED',
      message: 'Amount must not be negative.',
    });
  });

  it('rejects invalid decimal places configuration', () => {
    expect(() => validateMoneyString('1', { decimalPlaces: 5 })).toThrow(RangeError);
    expect(() => validateMoneyString('1', { decimalPlaces: 1.5 })).toThrow(RangeError);
  });
});
