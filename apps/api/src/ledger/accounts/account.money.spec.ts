import { nextDueDateForMonth } from './account.dates.js';
import {
  formatMoneyToScale,
  multiplyMoneyByRate,
  normalizeRateString,
  subtractMoneyAtScale,
} from './account.money.js';

describe('account money helpers', () => {
  it('formats decimal strings to currency scale without floats', () => {
    expect(formatMoneyToScale('0', 2)).toBe('0.00');
    expect(formatMoneyToScale('-0.00', 2)).toBe('0.00');
    expect(formatMoneyToScale('45000', 2)).toBe('45000.00');
    expect(formatMoneyToScale('-250.5', 2)).toBe('-250.50');
    expect(formatMoneyToScale('1234', 0)).toBe('1234');
    expect(formatMoneyToScale('-12.3456', 2)).toBe('-12.35');
  });

  it('multiplies money by a rate with half-up rounding', () => {
    expect(multiplyMoneyByRate('100.00', '310.0000000000', 2)).toBe('31000.00');
    expect(multiplyMoneyByRate('-100.00', '310', 2)).toBe('-31000.00');
    expect(multiplyMoneyByRate('10.00', '0.12345', 2)).toBe('1.23');
    expect(multiplyMoneyByRate('1.00', '0.005', 2)).toBe('0.01');
    expect(multiplyMoneyByRate('-1.00', '0.005', 2)).toBe('-0.01');
    expect(multiplyMoneyByRate('0.00', '310', 2)).toBe('0.00');
  });

  it('subtracts money at a fixed scale for available credit', () => {
    expect(subtractMoneyAtScale('5000.00', '1000.00', 2)).toBe('4000.00');
    expect(subtractMoneyAtScale('500.00', '-50.00', 2)).toBe('550.00');
    expect(subtractMoneyAtScale('100.00', '100.00', 2)).toBe('0.00');
    expect(subtractMoneyAtScale('100.00', '150.00', 2)).toBe('-50.00');
  });

  it('normalizes rates by dropping insignificant trailing zeros', () => {
    expect(normalizeRateString('310.0000000000')).toBe('310');
    expect(normalizeRateString('0.0033333333')).toBe('0.0033333333');
    expect(normalizeRateString('1.0')).toBe('1');
    expect(normalizeRateString('1')).toBe('1');
  });

  it('clamps the card due day to the end of the current month', () => {
    expect(nextDueDateForMonth(31, '2026-12-28')).toBe('2026-12-31');
    expect(nextDueDateForMonth(31, '2026-02-10')).toBe('2026-02-28');
    expect(nextDueDateForMonth(31, '2028-02-10')).toBe('2028-02-29');
    expect(nextDueDateForMonth(15, '2026-04-01')).toBe('2026-04-15');
    expect(nextDueDateForMonth(31, '2026-04-30')).toBe('2026-04-30');
  });
});
