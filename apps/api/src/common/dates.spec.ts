import { SeerError } from './errors/index.js';
import {
  MIN_DATE,
  addDays,
  assertMonth,
  assertRateDate,
  assertUserDate,
  compareDates,
  currentMonth,
  dateFailureToSeerError,
  isValidIsoDate,
  isSupportedTimeZone,
  localToday,
  parseIsoDate,
  rateDateRange,
  serverToday,
  userDateRange,
  validateMonth,
  validateRateDate,
  validateUserDate,
} from './dates.js';

const NOW = Date.UTC(2026, 11, 28, 18, 30, 0); // 2026-12-28T18:30:00Z

describe('date validation', () => {
  it('parses strict YYYY-MM-DD calendar dates only', () => {
    for (const value of ['2000-01-01', '2024-02-29', '2026-12-31', '9999-12-31']) {
      expect(isValidIsoDate(value)).toBe(true);
      expect(parseIsoDate(value)).toBe(value);
    }
    for (const value of [
      '2026-1-5',
      '2026-01-5',
      '26-01-05',
      '2026-01-32',
      '2026-01-00',
      '2026-13-01',
      '2026-00-10',
      '2026-02-29',
      '2023-02-29',
      '2026-04-31',
      '2026-01-01T00:00:00Z',
      ' 2026-01-01',
      '2026-01-01 ',
      '2026/01/01',
      '',
      20260101,
      null,
      undefined,
    ]) {
      expect(isValidIsoDate(value)).toBe(false);
      expect(parseIsoDate(value)).toBeNull();
    }
  });

  it('computes the user local today from an IANA time zone with Intl', () => {
    expect(localToday('UTC', NOW)).toBe('2026-12-28');
    expect(localToday('Asia/Colombo', NOW)).toBe('2026-12-29'); // UTC+5:30 past midnight
    expect(localToday('Asia/Colombo', Date.UTC(2026, 11, 28, 18, 29, 59))).toBe('2026-12-28');
    expect(localToday('America/New_York', Date.UTC(2026, 11, 29, 4, 59, 59))).toBe('2026-12-28');
    expect(localToday('America/New_York', Date.UTC(2026, 11, 29, 5, 0, 0))).toBe('2026-12-29');
    expect(localToday('Pacific/Kiritimati', Date.UTC(2026, 11, 28, 10, 0, 0))).toBe('2026-12-29');
    expect(localToday('Pacific/Pago_Pago', Date.UTC(2026, 11, 29, 10, 59, 59))).toBe('2026-12-28');
    expect(localToday('UTC', new Date(NOW))).toBe('2026-12-28');
    expect(localToday()).toBe(serverToday());
    expect(serverToday(NOW)).toBe('2026-12-28');
    expect(currentMonth('Asia/Colombo', NOW)).toBe('2026-12-01');
    expect(currentMonth('UTC', Date.UTC(2026, 11, 31, 20, 0, 0))).toBe('2026-12-01');
    expect(currentMonth('Pacific/Kiritimati', Date.UTC(2026, 11, 31, 20, 0, 0))).toBe('2027-01-01');
  });

  it('verifies time-zone support and rejects invalid zones instead of silently using UTC', () => {
    expect(isSupportedTimeZone('UTC')).toBe(true);
    expect(isSupportedTimeZone('Asia/Colombo')).toBe(true);
    expect(isSupportedTimeZone('America/New_York')).toBe(true);
    expect(isSupportedTimeZone('+05:30')).toBe(false);
    expect(isSupportedTimeZone('Not/AZone')).toBe(false);
    expect(isSupportedTimeZone('')).toBe(false);
    expect(() => localToday('Not/AZone', NOW)).toThrow(RangeError);
    // Node ICU exposes the IANA zone list.
    const zones = Intl.supportedValuesOf('timeZone');
    expect(zones).toContain('Asia/Colombo');
    expect(zones).toContain('America/New_York');
  });

  it('adds days and compares calendar dates in UTC arithmetic', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2023-02-28', 1)).toBe('2023-03-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(compareDates('2000-01-01', '2000-01-02')).toBe(-1);
    expect(compareDates('2000-01-02', '2000-01-01')).toBe(1);
    expect(compareDates('2026-01-01', '2026-01-01')).toBe(0);
    expect(() => addDays('2026-02-30', 1)).toThrow(RangeError);
  });

  it('validates transaction/opening/report dates against 2000-01-01..local today', () => {
    expect(userDateRange('Asia/Colombo', NOW)).toEqual({
      min: MIN_DATE,
      max: '2026-12-29',
    });
    expect(validateUserDate('2000-01-01', 'date', { timeZone: 'UTC', now: NOW })).toEqual({
      ok: true,
      value: '2000-01-01',
    });
    expect(validateUserDate('2026-12-28', 'date', { timeZone: 'UTC', now: NOW })).toEqual({
      ok: true,
      value: '2026-12-28',
    });
    // In Colombo the same instant is already 2026-12-29.
    expect(validateUserDate('2026-12-29', 'date', { timeZone: 'Asia/Colombo', now: NOW })).toEqual({
      ok: true,
      value: '2026-12-29',
    });
    expect(
      validateUserDate('2026-12-29', 'date', { timeZone: 'UTC', now: NOW }),
    ).toMatchObject({
      ok: false,
      kind: 'DATE_OUT_OF_RANGE',
      field: { path: 'date', code: 'OUT_OF_RANGE' },
    });
    expect(
      validateUserDate('1999-12-31', 'effectiveDate', { timeZone: 'UTC', now: NOW }),
    ).toMatchObject({ ok: false, kind: 'DATE_OUT_OF_RANGE', field: { path: 'effectiveDate' } });
    expect(validateUserDate('2026-1-5', 'date', { now: NOW })).toMatchObject({
      ok: false,
      kind: 'VALIDATION_FAILED',
      field: { path: 'date', code: 'INVALID_FORMAT' },
    });
    expect(validateUserDate(undefined, 'date', { now: NOW })).toMatchObject({
      ok: false,
      kind: 'VALIDATION_FAILED',
      field: { code: 'REQUIRED' },
    });
    expect(validateUserDate(123, 'date', { now: NOW })).toMatchObject({
      ok: false,
      kind: 'VALIDATION_FAILED',
      field: { code: 'INVALID_TYPE' },
    });
  });

  it('validates exchange-rate dates against 2000-01-01..server UTC today + 1 day', () => {
    expect(rateDateRange(NOW)).toEqual({ min: '2000-01-01', max: '2026-12-29' });
    expect(validateRateDate('2026-12-29', 'date', { now: NOW })).toEqual({
      ok: true,
      value: '2026-12-29',
    });
    expect(validateRateDate('2026-12-30', 'date', { now: NOW })).toMatchObject({
      ok: false,
      kind: 'DATE_OUT_OF_RANGE',
    });
    expect(validateRateDate('1999-12-31', 'date', { now: NOW })).toMatchObject({
      ok: false,
      kind: 'DATE_OUT_OF_RANGE',
    });
    expect(validateRateDate('2026-02-30', 'date', { now: NOW })).toMatchObject({
      ok: false,
      kind: 'VALIDATION_FAILED',
    });
    // Around UTC midnight the server date still governs the rate range.
    expect(rateDateRange(Date.UTC(2026, 11, 31, 23, 59, 59)).max).toBe('2027-01-01');
  });

  it('validates budget/dashboard month values as the first day of a month', () => {
    expect(validateMonth('2026-12-01', 'month')).toEqual({ ok: true, value: '2026-12-01' });
    expect(validateMonth('2026-12-02', 'month')).toMatchObject({
      ok: false,
      kind: 'VALIDATION_FAILED',
      field: { path: 'month', code: 'INVALID_MONTH' },
    });
    expect(validateMonth('2026-13-01', 'month')).toMatchObject({
      ok: false,
      kind: 'VALIDATION_FAILED',
      field: { code: 'INVALID_FORMAT' },
    });
  });

  it('maps failures to contract SeerErrors and assert helpers throw them', () => {
    const format = validateUserDate('2026-1-5', 'date', { now: NOW });
    expect(format.ok).toBe(false);
    if (!format.ok) {
      const error = dateFailureToSeerError(format);
      expect(error).toBeInstanceOf(SeerError);
      expect(error.status).toBe(422);
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.fields).toEqual([format.field]);
    }
    let thrown: unknown;
    try {
      assertUserDate('1999-12-31', 'date', { now: NOW });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SeerError);
    expect(thrown).toMatchObject({ status: 422, code: 'DATE_OUT_OF_RANGE' });

    expect(assertRateDate('2026-12-29', 'date', { now: NOW })).toBe('2026-12-29');
    expect(() => assertRateDate('2026-12-30', 'date', { now: NOW })).toThrow(SeerError);
    expect(assertMonth('2026-01-01', 'month')).toBe('2026-01-01');
    expect(() => assertMonth('2026-01-02', 'month')).toThrow(SeerError);
  });
});
