import { addDays } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import {
  buildPeriods,
  lastDayOfMonth,
  parseBalanceHistoryQuery,
  parseCategoryReportQuery,
  parseIncomeExpenseQuery,
} from './reports.validation.js';

// Fixed instant: 2026-12-29 12:00 UTC (local today is 2026-12-29 in UTC).
const NOW = Date.UTC(2026, 11, 29, 12, 0, 0);

function expectSeerError(fn: () => unknown, code: string): SeerError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    const seer = error as SeerError;
    expect(seer.status).toBe(422);
    expect(seer.code).toBe(code);
    return seer;
  }
  throw new Error('expected SeerError');
}

describe('report interval bucketing', () => {
  it('builds day periods clipped to the range', () => {
    expect(buildPeriods('2025-03-05', '2025-03-07', 'day')).toEqual([
      { from: '2025-03-05', to: '2025-03-05' },
      { from: '2025-03-06', to: '2025-03-06' },
      { from: '2025-03-07', to: '2025-03-07' },
    ]);
    expect(buildPeriods('2025-03-05', '2025-03-05', 'day')).toEqual([
      { from: '2025-03-05', to: '2025-03-05' },
    ]);
  });

  it('builds ISO weeks starting Monday with clipped edges', () => {
    // 2025-03-05 is Wednesday; week runs to Sunday 2025-03-09. 2025-03-18 is Tuesday.
    expect(buildPeriods('2025-03-05', '2025-03-18', 'week')).toEqual([
      { from: '2025-03-05', to: '2025-03-09' },
      { from: '2025-03-10', to: '2025-03-16' },
      { from: '2025-03-17', to: '2025-03-18' },
    ]);
    expect(buildPeriods('2025-03-09', '2025-03-10', 'week')).toEqual([
      { from: '2025-03-09', to: '2025-03-09' },
      { from: '2025-03-10', to: '2025-03-10' },
    ]);
    expect(buildPeriods('2025-03-10', '2025-03-10', 'week')).toEqual([
      { from: '2025-03-10', to: '2025-03-10' },
    ]);
  });

  it('builds calendar months clipped to the range including leap years', () => {
    expect(buildPeriods('2025-01-15', '2025-03-10', 'month')).toEqual([
      { from: '2025-01-15', to: '2025-01-31' },
      { from: '2025-02-01', to: '2025-02-28' },
      { from: '2025-03-01', to: '2025-03-10' },
    ]);
    expect(buildPeriods('2024-02-10', '2024-03-02', 'month')).toEqual([
      { from: '2024-02-10', to: '2024-02-29' },
      { from: '2024-03-01', to: '2024-03-02' },
    ]);
    expect(lastDayOfMonth('2023-02-01')).toBe('2023-02-28');
  });

  it('builds calendar years clipped to the range', () => {
    expect(buildPeriods('2024-11-20', '2026-01-05', 'year')).toEqual([
      { from: '2024-11-20', to: '2024-12-31' },
      { from: '2025-01-01', to: '2025-12-31' },
      { from: '2026-01-01', to: '2026-01-05' },
    ]);
  });

  it('returns chronological contiguous periods for every interval', () => {
    for (const interval of ['day', 'week', 'month', 'year'] as const) {
      const periods = buildPeriods('2024-12-29', '2025-01-03', interval);
      expect(periods.length).toBeGreaterThan(0);
      expect(periods[0]?.from).toBe('2024-12-29');
      expect(periods[periods.length - 1]?.to).toBe('2025-01-03');
      for (let i = 0; i < periods.length; i += 1) {
        const period = periods[i];
        const previous = periods[i - 1];
        expect(period).toBeDefined();
        if (period === undefined) continue;
        expect(period.from <= period.to).toBe(true);
        if (previous !== undefined) {
          expect(period.from).toBe(addDays(previous.to, 1));
        }
      }
    }
  });

  it('returns an empty list for a reversed or empty range', () => {
    for (const interval of ['day', 'week', 'month', 'year'] as const) {
      expect(buildPeriods('2025-03-07', '2025-03-05', interval)).toEqual([]);
    }
  });

  it('rejects invalid dates and unknown intervals', () => {
    expect(() => buildPeriods('2025-02-30', '2025-03-01', 'day')).toThrow(RangeError);
    expect(() =>
      buildPeriods('2025-03-01', '2025-03-02', 'quarter' as unknown as 'day'),
    ).toThrow();
  });
});

describe('report query date validation', () => {
  it('accepts inclusive ranges and defaults interval to month', () => {
    expect(
      parseIncomeExpenseQuery(
        { from: '2025-01-01', to: '2025-01-31' },
        { timeZone: 'UTC', now: NOW },
      ),
    ).toEqual({ from: '2025-01-01', to: '2025-01-31', interval: 'month' });
    expect(
      parseIncomeExpenseQuery(
        { from: '2025-01-01', to: '2025-01-31', interval: 'week' },
        { timeZone: 'UTC', now: NOW },
      ),
    ).toEqual({ from: '2025-01-01', to: '2025-01-31', interval: 'week' });
    expect(
      parseBalanceHistoryQuery(
        { from: '2000-01-01', to: '2026-12-29', interval: 'year' },
        { timeZone: 'UTC', now: NOW },
      ),
    ).toEqual({ from: '2000-01-01', to: '2026-12-29', interval: 'year' });
    expect(
      parseCategoryReportQuery(
        { from: '2025-01-01', to: '2025-01-31' },
        { timeZone: 'UTC', now: NOW },
      ),
    ).toEqual({ from: '2025-01-01', to: '2025-01-31' });
  });

  it('requires from and to and rejects malformed dates with VALIDATION_FAILED', () => {
    const missing = expectSeerError(
      () => parseIncomeExpenseQuery({}, { timeZone: 'UTC', now: NOW }),
      'VALIDATION_FAILED',
    );
    expect(missing.fields?.map((field) => `${field.path}:${field.code}`)).toEqual([
      'from:REQUIRED',
      'to:REQUIRED',
    ]);

    const malformed = expectSeerError(
      () =>
        parseIncomeExpenseQuery(
          { from: '2025-02-30', to: '2025-03-01' },
          { timeZone: 'UTC', now: NOW },
        ),
      'VALIDATION_FAILED',
    );
    expect(malformed.fields?.[0]?.path).toBe('from');
    expect(malformed.fields?.[0]?.code).toBe('INVALID_FORMAT');

    const nonString = expectSeerError(
      () =>
        parseCategoryReportQuery(
          { from: ['2025-01-01'], to: '2025-01-31' },
          { timeZone: 'UTC', now: NOW },
        ),
      'VALIDATION_FAILED',
    );
    expect(nonString.fields?.[0]?.code).toBe('INVALID_TYPE');
  });

  it('rejects from > to with VALIDATION_FAILED', () => {
    const error = expectSeerError(
      () =>
        parseCategoryReportQuery(
          { from: '2025-02-01', to: '2025-01-31' },
          { timeZone: 'UTC', now: NOW },
        ),
      'VALIDATION_FAILED',
    );
    expect(error.fields).toEqual([
      {
        path: 'to',
        code: 'RANGE',
        message: 'The end date must not be before the start date.',
      },
    ]);
  });

  it('rejects dates outside 2000-01-01..local today with DATE_OUT_OF_RANGE', () => {
    const beforeMin = expectSeerError(
      () =>
        parseIncomeExpenseQuery(
          { from: '1999-12-31', to: '2025-01-31' },
          { timeZone: 'UTC', now: NOW },
        ),
      'DATE_OUT_OF_RANGE',
    );
    expect(beforeMin.fields?.[0]?.path).toBe('from');

    const future = expectSeerError(
      () =>
        parseBalanceHistoryQuery(
          { from: '2025-01-01', to: '2026-12-30' },
          { timeZone: 'UTC', now: NOW },
        ),
      'DATE_OUT_OF_RANGE',
    );
    expect(future.fields?.[0]?.path).toBe('to');
  });

  it('bounds the range by local today in the user time zone', () => {
    // At 2026-12-29T02:00Z Los Angeles is still on 2026-12-28.
    const now = Date.UTC(2026, 11, 29, 2, 0, 0);
    const rejected = expectSeerError(
      () =>
        parseIncomeExpenseQuery(
          { from: '2026-12-01', to: '2026-12-29' },
          { timeZone: 'America/Los_Angeles', now },
        ),
      'DATE_OUT_OF_RANGE',
    );
    expect(rejected.fields?.[0]?.path).toBe('to');

    // At 2026-12-29T12:00Z Kiritimati (UTC+14) is already on 2026-12-30.
    expect(
      parseIncomeExpenseQuery(
        { from: '2026-12-01', to: '2026-12-30' },
        { timeZone: 'Pacific/Kiritimati', now: NOW },
      ),
    ).toEqual({ from: '2026-12-01', to: '2026-12-30', interval: 'month' });
  });

  it('rejects invalid intervals and unknown query fields', () => {
    const badInterval = expectSeerError(
      () =>
        parseIncomeExpenseQuery(
          { from: '2025-01-01', to: '2025-01-31', interval: 'quarter' },
          { timeZone: 'UTC', now: NOW },
        ),
      'VALIDATION_FAILED',
    );
    expect(badInterval.fields?.[0]).toEqual({
      path: 'interval',
      code: 'INVALID_VALUE',
      message: 'Choose a valid interval.',
    });

    const arrayInterval = expectSeerError(
      () =>
        parseIncomeExpenseQuery(
          { from: '2025-01-01', to: '2025-01-31', interval: ['day', 'week'] },
          { timeZone: 'UTC', now: NOW },
        ),
      'VALIDATION_FAILED',
    );
    expect(arrayInterval.fields?.[0]?.code).toBe('INVALID_TYPE');

    const unknown = expectSeerError(
      () =>
        parseIncomeExpenseQuery(
          { from: '2025-01-01', to: '2025-01-31', accountId: 'x' },
          { timeZone: 'UTC', now: NOW },
        ),
      'VALIDATION_FAILED',
    );
    expect(unknown.fields?.[0]).toEqual({
      path: 'accountId',
      code: 'UNKNOWN_FIELD',
      message: 'Unknown field.',
    });

    const categoryInterval = expectSeerError(
      () =>
        parseCategoryReportQuery(
          { from: '2025-01-01', to: '2025-01-31', interval: 'day' },
          { timeZone: 'UTC', now: NOW },
        ),
      'VALIDATION_FAILED',
    );
    expect(categoryInterval.fields?.[0]?.code).toBe('UNKNOWN_FIELD');
  });
});
