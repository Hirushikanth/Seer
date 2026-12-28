import {
  absMoney,
  applyMoneySign,
  compareMoney,
  isZeroMoney,
  moneyDecimalPlaces,
  moneyEquals,
  negateMoney,
  toMoneyFieldError,
  validateMoney,
  validateNonNegativeMoney,
  validatePositiveMoney,
  validateRate,
  validateSignedMoney,
} from './money.js';

function expectInvalid(
  result: ReturnType<typeof validateMoney>,
  code: string,
): asserts result is Extract<ReturnType<typeof validateMoney>, { ok: false }> {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.code).toBe(code);
}

describe('money validation', () => {
  it('accepts signed decimal strings matching the contract pattern and currency scale', () => {
    for (const value of [
      '0',
      '0.0',
      '0.00',
      '-0',
      '-0.00',
      '1',
      '12.34',
      '-12.34',
      '999999999999999',
      '999999999999999.99',
      '-999999999999999.99',
    ]) {
      expect(validateSignedMoney(value, 2)).toEqual({ ok: true, value });
    }
    expect(validatePositiveMoney('0.01', 2)).toEqual({ ok: true, value: '0.01' });
    expect(validateNonNegativeMoney('0.00', 2)).toEqual({ ok: true, value: '0.00' });
  });

  it('rejects non-pattern strings: plus, spaces, exponent, leading zeros and out-of-bound integers', () => {
    for (const value of [
      '+1',
      ' 1',
      '1 ',
      '1e3',
      '1E3',
      '01',
      '.5',
      '1.',
      '-',
      '',
      '1,000',
      '1000000000000000',
      '9999999999999999',
      '1.2.3',
      '0x10',
      'NaN',
    ]) {
      expectInvalid(validateSignedMoney(value, 2), 'INVALID_FORMAT');
    }
    expectInvalid(validateSignedMoney(12, 2), 'INVALID_TYPE');
    expectInvalid(validateSignedMoney(undefined, 2), 'REQUIRED');
  });

  it('rejects excess decimal places instead of rounding', () => {
    const tooMany = validateSignedMoney('1.234', 2);
    expectInvalid(tooMany, 'TOO_MANY_DECIMALS');
    expect(tooMany.message).toBe('The currency allows 2 decimal places.');
    const lkr = validateSignedMoney('1.234', 2, 'LKR');
    expectInvalid(lkr, 'TOO_MANY_DECIMALS');
    expect(lkr.message).toBe('LKR allows 2 decimal places.');
    // Trailing zero is still an excess decimal place and is rejected.
    expectInvalid(validateSignedMoney('1.230', 2), 'TOO_MANY_DECIMALS');
    expect(validateSignedMoney('1', 0)).toEqual({ ok: true, value: '1' });
    expectInvalid(validateSignedMoney('1.0', 0), 'TOO_MANY_DECIMALS');
    expect(validateSignedMoney('1.2345', 4)).toEqual({ ok: true, value: '1.2345' });
  });

  it('enforces signed, positive and non-negative modes', () => {
    expect(validatePositiveMoney('-1', 2)).toMatchObject({ ok: false, code: 'NOT_POSITIVE' });
    expect(validatePositiveMoney('0', 2)).toMatchObject({ ok: false, code: 'NOT_POSITIVE' });
    expect(validatePositiveMoney('0.00', 2)).toMatchObject({ ok: false, code: 'NOT_POSITIVE' });
    expect(validatePositiveMoney('-0.00', 2)).toMatchObject({ ok: false, code: 'NOT_POSITIVE' });
    expect(validateNonNegativeMoney('-0.01', 2)).toMatchObject({
      ok: false,
      code: 'NEGATIVE_NOT_ALLOWED',
    });
    expect(validateNonNegativeMoney('0.01', 2)).toEqual({ ok: true, value: '0.01' });
    expect(
      validateMoney('1.5', { decimalPlaces: 2, mode: 'POSITIVE', currency: 'USD' }),
    ).toEqual({ ok: true, value: '1.5' });
  });

  it('validates rates: positive, at most 10 decimal places, same integer bound', () => {
    expect(validateRate('0.0000000001')).toEqual({ ok: true, value: '0.0000000001' });
    expectInvalid(validateRate('0.00000000001'), 'TOO_MANY_DECIMALS');
    expect(validateRate('999999999999999')).toEqual({ ok: true, value: '999999999999999' });
    expectInvalid(validateRate('1000000000000000'), 'INVALID_FORMAT');
    expectInvalid(validateRate('0'), 'NOT_POSITIVE');
    expectInvalid(validateRate('0.0'), 'NOT_POSITIVE');
    expectInvalid(validateRate('-1.5'), 'NOT_POSITIVE');
    expectInvalid(validateRate('+1'), 'INVALID_FORMAT');
    expectInvalid(validateRate(1), 'INVALID_TYPE');
  });

  it('throws for invalid decimalPlaces programmer input', () => {
    expect(() => validateSignedMoney('1', -1)).toThrow(RangeError);
    expect(() => validateSignedMoney('1', 5)).toThrow(RangeError);
    expect(() => validateSignedMoney('1', 1.5)).toThrow(RangeError);
  });

  it('formats field errors without echoing the request value', () => {
    const result = validateSignedMoney('1.234', 2, 'LKR');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const field = toMoneyFieldError('amount', result);
      expect(field).toEqual({
        path: 'amount',
        code: 'TOO_MANY_DECIMALS',
        message: 'LKR allows 2 decimal places.',
      });
      expect(JSON.stringify(field)).not.toContain('1.234');
    }
  });

  it('compares, equalizes and negates decimal strings without JavaScript numbers', () => {
    expect(compareMoney('1.5', '1.50')).toBe(0);
    expect(compareMoney('0.1', '0.09')).toBe(1);
    expect(compareMoney('-0.1', '-0.09')).toBe(-1);
    expect(compareMoney('-1', '1')).toBe(-1);
    expect(compareMoney('999999999999999.99', '999999999999999.98')).toBe(1);
    expect(compareMoney('0', '-0.00')).toBe(0);
    expect(moneyEquals('0', '-0')).toBe(true);
    expect(moneyEquals('1.0', '1')).toBe(true);
    expect(moneyEquals('1.0', '1.01')).toBe(false);
    expect(() => compareMoney('1e3', '1')).toThrow(RangeError);

    expect(negateMoney('12.50')).toBe('-12.50');
    expect(negateMoney('-12.50')).toBe('12.50');
    expect(negateMoney('0.00')).toBe('0.00');
    expect(negateMoney('-0.00')).toBe('0.00');
    expect(absMoney('-12.50')).toBe('12.50');
    expect(isZeroMoney('0.000')).toBe(true);
    expect(isZeroMoney('-0.000')).toBe(true);
    expect(isZeroMoney('0.001')).toBe(false);
    expect(moneyDecimalPlaces('12.340')).toBe(3);
  });

  it('applies a sign to positive entry amounts and zero never becomes -0', () => {
    expect(applyMoneySign('10.50', 1)).toBe('10.50');
    expect(applyMoneySign('10.50', -1)).toBe('-10.50');
    expect(applyMoneySign('-10.50', 1)).toBe('-10.50');
    expect(applyMoneySign('-10.50', -1)).toBe('10.50');
    expect(applyMoneySign('0.00', -1)).toBe('0.00');
    expect(applyMoneySign('-0.00', 1)).toBe('0.00');
    expect(() => applyMoneySign('10', 2 as 1 | -1)).toThrow(RangeError);
  });
});
