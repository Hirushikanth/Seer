import { addMoney, divideToRate, subtractMoney, sumMoney } from './decimal.js';

describe('decimal helpers', () => {
  it('adds and subtracts exact decimal strings without JavaScript numbers', () => {
    expect(addMoney('1000.00', '5.00')).toBe('1005.00');
    expect(addMoney('1000', '5.5')).toBe('1005.5');
    expect(addMoney('0', '-0.00')).toBe('0.00');
    expect(addMoney('-1.25', '1.25')).toBe('0.00');
    expect(subtractMoney('30005.00', '5.00')).toBe('30000.00');
    expect(subtractMoney('0.01', '0.02')).toBe('-0.01');
    expect(sumMoney(['600.00', '400.00'])).toBe('1000.00');
    expect(sumMoney(['0.1', '0.2'])).toBe('0.3');
  });

  it('computes the cross-currency effective rate rounded half-up to at most 10 decimals', () => {
    expect(divideToRate('100.00', '30000.00')).toBe('0.0033333333');
    expect(divideToRate('1', '3')).toBe('0.3333333333');
    expect(divideToRate('2', '3')).toBe('0.6666666667');
    expect(divideToRate('200', '100')).toBe('2');
    expect(divideToRate('0.01', '200000000.00')).toBe('0.0000000001');
    expect(divideToRate('1', '20000000000')).toBe('0.0000000001');
  });

  it('rejects zero, negative and out-of-range rate operands', () => {
    expect(() => divideToRate('0', '10')).toThrow(RangeError);
    expect(() => divideToRate('10', '0')).toThrow(RangeError);
    expect(() => divideToRate('-1', '10')).toThrow(RangeError);
    expect(() => divideToRate('999999999999999', '0.01')).toThrow(RangeError);
  });
});
