import { describe, expect, it } from 'vitest';
import {
  applyTheme,
  daysInMonth,
  formatDate,
  formatMoney,
  isValidIsoDate,
  resolveTheme,
  roundMoneyString,
  todayIsoDate,
} from './format';

describe('formatDate', () => {
  it('formats YYYY-MM-DD unchanged', () => {
    expect(formatDate('2026-03-07', 'YYYY-MM-DD')).toBe('2026-03-07');
  });

  it('formats DD/MM/YYYY', () => {
    expect(formatDate('2026-03-07', 'DD/MM/YYYY')).toBe('07/03/2026');
    expect(formatDate('2026-12-31', 'DD/MM/YYYY')).toBe('31/12/2026');
  });

  it('formats MM/DD/YYYY', () => {
    expect(formatDate('2026-03-07', 'MM/DD/YYYY')).toBe('03/07/2026');
    expect(formatDate('2026-12-31', 'MM/DD/YYYY')).toBe('12/31/2026');
  });

  it('defaults to YYYY-MM-DD', () => {
    expect(formatDate('2026-03-07')).toBe('2026-03-07');
  });

  it('returns invalid input unchanged', () => {
    expect(formatDate('not-a-date', 'DD/MM/YYYY')).toBe('not-a-date');
    expect(formatDate('2025-02-30', 'DD/MM/YYYY')).toBe('2025-02-30');
  });
});

describe('isValidIsoDate', () => {
  it('accepts real calendar dates including leap days', () => {
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-01-01')).toBe(true);
    expect(isValidIsoDate('2026-12-31')).toBe(true);
  });

  it('rejects impossible dates and malformed shapes', () => {
    expect(isValidIsoDate('2025-02-29')).toBe(false);
    expect(isValidIsoDate('2026-02-30')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-00-10')).toBe(false);
    expect(isValidIsoDate('2026-04-31')).toBe(false);
    expect(isValidIsoDate('2026-4-1')).toBe(false);
    expect(isValidIsoDate('2026-04-01T00:00:00Z')).toBe(false);
    expect(isValidIsoDate('')).toBe(false);
  });

  it('handles century leap rules', () => {
    expect(isValidIsoDate('1900-02-29')).toBe(false);
    expect(isValidIsoDate('2000-02-29')).toBe(true);
    expect(daysInMonth(2100, 2)).toBe(28);
  });
});

describe('todayIsoDate', () => {
  it('uses the supplied time zone', () => {
    const instant = new Date('2026-12-31T20:30:00Z');
    expect(todayIsoDate('UTC', instant)).toBe('2026-12-31');
    expect(todayIsoDate('Asia/Colombo', instant)).toBe('2027-01-01');
    expect(todayIsoDate('America/New_York', instant)).toBe('2026-12-31');
  });
});

describe('roundMoneyString', () => {
  it('pads to the requested decimal places', () => {
    expect(roundMoneyString('12', 2)).toBe('12.00');
    expect(roundMoneyString('12.5', 2)).toBe('12.50');
    expect(roundMoneyString('12.50', 0)).toBe('13');
    expect(roundMoneyString('12', 0)).toBe('12');
  });

  it('rounds half up on the magnitude without floating point', () => {
    expect(roundMoneyString('1.005', 2)).toBe('1.01');
    expect(roundMoneyString('1.004', 2)).toBe('1.00');
    expect(roundMoneyString('0.995', 2)).toBe('1.00');
    expect(roundMoneyString('9.999', 2)).toBe('10.00');
    expect(roundMoneyString('-1.005', 2)).toBe('-1.01');
    expect(roundMoneyString('999999999999999.99', 2)).toBe('999999999999999.99');
  });

  it('never produces negative zero', () => {
    expect(roundMoneyString('-0.0001', 2)).toBe('0.00');
    expect(roundMoneyString('-0', 2)).toBe('0.00');
  });

  it('rejects malformed input', () => {
    expect(() => roundMoneyString('abc', 2)).toThrow(RangeError);
    expect(() => roundMoneyString('1.23', -1)).toThrow(RangeError);
    expect(() => roundMoneyString('1.23', 1.5)).toThrow(RangeError);
  });
});

describe('formatMoney', () => {
  it('formats 1,234.56 grouping', () => {
    expect(formatMoney('1234.56', '1,234.56')).toBe('1,234.56');
    expect(formatMoney('1234567.8', '1,234.56')).toBe('1,234,567.8');
    expect(formatMoney('123', '1,234.56')).toBe('123');
    expect(formatMoney('1000', '1,234.56')).toBe('1,000');
  });

  it('formats 1.234,56 grouping', () => {
    expect(formatMoney('1234.56', '1.234,56')).toBe('1.234,56');
    expect(formatMoney('9876543.21', '1.234,56')).toBe('9.876.543,21');
  });

  it('formats 1 234,56 grouping', () => {
    expect(formatMoney('1234.56', '1 234,56')).toBe('1 234,56');
    expect(formatMoney('1234567.89', '1 234,56')).toBe('1 234 567,89');
  });

  it('preserves sign and negative values', () => {
    expect(formatMoney('-1234.56', '1,234.56')).toBe('-1,234.56');
    expect(formatMoney('-1234.56', '1.234,56')).toBe('-1.234,56');
    expect(formatMoney('-0.5', '1 234,56')).toBe('-0,5');
  });

  it('supports zero-decimal currencies such as JPY', () => {
    expect(formatMoney('123456', '1,234.56', { currency: 'JPY', decimalPlaces: 0 })).toBe(
      'JPY 123,456',
    );
    expect(formatMoney('123456', '1.234,56', { currency: 'JPY', decimalPlaces: 0 })).toBe(
      'JPY 123.456',
    );
    expect(formatMoney('123456', '1 234,56', { currency: 'JPY', decimalPlaces: 0 })).toBe(
      'JPY 123 456',
    );
  });

  it('pads and rounds when decimalPlaces is supplied', () => {
    expect(formatMoney('1234.5', '1,234.56', { decimalPlaces: 2 })).toBe('1,234.50');
    expect(formatMoney('1234.567', '1,234.56', { decimalPlaces: 2 })).toBe('1,234.57');
    expect(formatMoney('1234', '1,234.56', { currency: 'LKR', decimalPlaces: 2 })).toBe(
      'LKR 1,234.00',
    );
  });

  it('keeps string precision beyond JavaScript safe integers', () => {
    expect(formatMoney('999999999999999.99', '1,234.56')).toBe('999,999,999,999,999.99');
  });

  it('returns unparseable input unchanged', () => {
    expect(formatMoney('12,34', '1,234.56')).toBe('12,34');
    expect(formatMoney('', '1,234.56')).toBe('');
  });
});

describe('theme resolution', () => {
  it('resolves explicit preferences', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('follows the system preference when unset or system', () => {
    expect(resolveTheme(undefined, true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme(null, true)).toBe('dark');
  });

  it('applies data-theme to the root element', () => {
    const root = document.createElement('html');
    applyTheme('dark', root);
    expect(root.dataset['theme']).toBe('dark');
    applyTheme('light', root);
    expect(root.dataset['theme']).toBe('light');
  });
});
