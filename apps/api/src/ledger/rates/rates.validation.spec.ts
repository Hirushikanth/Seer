import { addDays, serverToday } from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import {
  parseRateCreateBody,
  parseRateId,
  parseRateLookupQuery,
} from './rates.validation.js';
import { MANUAL_RATE_WRITE_LIMIT, MANUAL_RATE_WRITE_RULE } from './manual-rate-limit.js';

function createBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    base: 'USD',
    quote: 'LKR',
    date: '2026-01-10',
    rate: '300.123456789',
    ...overrides,
  };
}

function expectSeerError(fn: () => unknown): SeerError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    return error as SeerError;
  }
  throw new Error('expected SeerError');
}

describe('manual-rate request validation', () => {
  describe('parseRateCreateBody', () => {
    it('accepts a valid manual rate with up to 10 decimals', () => {
      expect(parseRateCreateBody(createBody())).toEqual({
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-10',
        rate: '300.123456789',
      });
      expect(parseRateCreateBody(createBody({ rate: '1' })).rate).toBe('1');
    });

    it('rejects unknown fields and missing fields', () => {
      const unknown = expectSeerError(() => parseRateCreateBody(createBody({ source: 'MANUAL' })));
      expect(unknown.status).toBe(422);
      expect(unknown.code).toBe('VALIDATION_FAILED');
      expect(unknown.fields?.[0]).toEqual({
        path: 'source',
        code: 'UNKNOWN_FIELD',
        message: 'Unknown field.',
      });

      const missing = expectSeerError(() => parseRateCreateBody({}));
      expect(missing.fields?.map((field) => `${field.path}:${field.code}`)).toEqual([
        'base:REQUIRED',
        'quote:REQUIRED',
        'date:REQUIRED',
        'rate:REQUIRED',
      ]);
    });

    it('rejects equal base and quote with 422', () => {
      const error = expectSeerError(() => parseRateCreateBody(createBody({ base: 'USD', quote: 'USD' })));
      expect(error.status).toBe(422);
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.fields).toEqual([
        { path: 'quote', code: 'SAME_CURRENCY', message: 'Base and quote currencies must differ.' },
      ]);
    });

    it('rejects non-positive, malformed and over-precision rates', () => {
      for (const [rate, code] of [
        ['0', 'NOT_POSITIVE'],
        ['-1.5', 'NOT_POSITIVE'],
        ['0.00000000001', 'TOO_MANY_DECIMALS'],
        ['1e3', 'INVALID_FORMAT'],
        ['+1', 'INVALID_FORMAT'],
        [1.5, 'INVALID_TYPE'],
      ] as const) {
        const error = expectSeerError(() => parseRateCreateBody(createBody({ rate })));
        expect(error.status).toBe(422);
        expect(error.code).toBe('VALIDATION_FAILED');
        expect(error.fields?.[0]?.path).toBe('rate');
        expect(error.fields?.[0]?.code).toBe(code);
      }
    });

    it('enforces the rate-date range 2000-01-01..today+1 UTC', () => {
      const tomorrow = addDays(serverToday(), 1);
      expect(parseRateCreateBody(createBody({ date: '2000-01-01' })).date).toBe('2000-01-01');
      expect(parseRateCreateBody(createBody({ date: tomorrow })).date).toBe(tomorrow);

      const tooEarly = expectSeerError(() =>
        parseRateCreateBody(createBody({ date: '1999-12-31' })),
      );
      expect(tooEarly.status).toBe(422);
      expect(tooEarly.code).toBe('DATE_OUT_OF_RANGE');

      const tooLate = expectSeerError(() =>
        parseRateCreateBody(createBody({ date: addDays(tomorrow, 1) })),
      );
      expect(tooLate.status).toBe(422);
      expect(tooLate.code).toBe('DATE_OUT_OF_RANGE');

      const malformed = expectSeerError(() =>
        parseRateCreateBody(createBody({ date: '2026-02-30' })),
      );
      expect(malformed.status).toBe(422);
      expect(malformed.code).toBe('VALIDATION_FAILED');
      expect(malformed.fields?.[0]?.path).toBe('date');
    });
  });

  describe('parseRateLookupQuery', () => {
    it('accepts a complete distinct pair and date', () => {
      expect(parseRateLookupQuery({ base: 'USD', quote: 'LKR', date: '2026-01-10' })).toEqual({
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-10',
      });
    });

    it('rejects unknown parameters, equal currencies and out-of-range dates', () => {
      const unknown = expectSeerError(() =>
        parseRateLookupQuery({ base: 'USD', quote: 'LKR', date: '2026-01-10', amount: '1' }),
      );
      expect(unknown.fields?.[0]?.code).toBe('UNKNOWN_FIELD');

      const same = expectSeerError(() =>
        parseRateLookupQuery({ base: 'LKR', quote: 'LKR', date: '2026-01-10' }),
      );
      expect(same.fields?.[0]?.code).toBe('SAME_CURRENCY');

      const outOfRange = expectSeerError(() =>
        parseRateLookupQuery({ base: 'USD', quote: 'LKR', date: '1999-12-31' }),
      );
      expect(outOfRange.code).toBe('DATE_OUT_OF_RANGE');
      expect(outOfRange.fields?.[0]?.path).toBe('date');
    });
  });

  describe('parseRateId', () => {
    it('accepts positive numeric strings within the bigint range', () => {
      expect(parseRateId('1')).toBe('1');
      expect(parseRateId('9223372036854775807')).toBe('9223372036854775807');
    });

    it('rejects zero, leading zeros, negatives, non-numeric and out-of-range ids', () => {
      for (const raw of ['0', '01', '-1', '1.5', 'abc', '', '9223372036854775808', '9'.repeat(40)]) {
        expect(parseRateId(raw)).toBeNull();
      }
    });
  });
});

describe('manual-rate write limit rule', () => {
  it('matches the contract section 6 row: 60 per user per hour', () => {
    expect(MANUAL_RATE_WRITE_LIMIT).toBe(60);
    expect(MANUAL_RATE_WRITE_RULE.limit).toBe(60);
    expect(MANUAL_RATE_WRITE_RULE.windowMs).toBe(60 * 60 * 1000);
    expect(MANUAL_RATE_WRITE_RULE.blockMs).toBeUndefined();
    expect(MANUAL_RATE_WRITE_RULE.scope).toBe('rates.manual.write.user.hour');
  });
});
