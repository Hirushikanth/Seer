import { SeerError } from '../../common/errors/index.js';
import {
  budgetStateForRatio,
  formatDecimalScale,
  limitConversionValuation,
  parseBudgetCreateBody,
  parseBudgetListQuery,
  parseBudgetUpdateBody,
} from './budgets.validation.js';

const CATEGORY_ID = '6f1c2a9e-8d0b-4f57-9a43-1f6f0b2c7d11';

function createBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    month: '2026-01-01',
    categoryId: null,
    limit: '50000.00',
    ...overrides,
  };
}

function expectValidationError(fn: () => unknown): SeerError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    const seer = error as SeerError;
    expect(seer.status).toBe(422);
    expect(seer.code).toBe('VALIDATION_FAILED');
    return seer;
  }
  throw new Error('expected validation error');
}

describe('budget request validation', () => {
  describe('parseBudgetCreateBody', () => {
    it('accepts an overall budget and a category budget with optional currency', () => {
      expect(parseBudgetCreateBody(createBody())).toEqual({
        month: '2026-01-01',
        categoryId: null,
        limit: '50000.00',
        currency: undefined,
      });
      expect(
        parseBudgetCreateBody(
          createBody({ categoryId: CATEGORY_ID, currency: 'USD', limit: '100.5' }),
        ),
      ).toEqual({
        month: '2026-01-01',
        categoryId: CATEGORY_ID,
        limit: '100.5',
        currency: 'USD',
      });
    });

    it('rejects unknown fields with 422 VALIDATION_FAILED', () => {
      const error = expectValidationError(() =>
        parseBudgetCreateBody(createBody({ spent: '0.00' })),
      );
      expect(error.fields).toEqual([
        { path: 'spent', code: 'UNKNOWN_FIELD', message: 'Unknown field.' },
      ]);
    });

    it('requires month, categoryId and limit', () => {
      const error = expectValidationError(() =>
        parseBudgetCreateBody({ currency: 'LKR' }),
      );
      expect(error.fields?.map((field) => `${field.path}:${field.code}`)).toEqual([
        'month:REQUIRED',
        'categoryId:REQUIRED',
        'limit:REQUIRED',
      ]);
    });

    it('requires the first day of a calendar month', () => {
      const error = expectValidationError(() =>
        parseBudgetCreateBody(createBody({ month: '2026-01-02' })),
      );
      expect(error.fields).toEqual([
        {
          path: 'month',
          code: 'INVALID_MONTH',
          message: 'Month must be the first day of a calendar month.',
        },
      ]);
      const malformed = expectValidationError(() =>
        parseBudgetCreateBody(createBody({ month: '2026-02-30' })),
      );
      expect(malformed.fields?.[0]?.code).toBe('INVALID_FORMAT');
    });

    it('rejects a malformed category UUID', () => {
      const error = expectValidationError(() =>
        parseBudgetCreateBody(createBody({ categoryId: 'not-a-uuid' })),
      );
      expect(error.fields).toEqual([
        { path: 'categoryId', code: 'INVALID_FORMAT', message: 'Enter a valid UUID.' },
      ]);
    });

    it('rejects limit values that are not positive decimal strings within max currency scale', () => {
      for (const [limit, code] of [
        ['0', 'NOT_POSITIVE'],
        ['-5.00', 'NOT_POSITIVE'],
        ['1e3', 'INVALID_FORMAT'],
        [100, 'INVALID_TYPE'],
        ['1.000001', 'TOO_MANY_DECIMALS'],
      ] as const) {
        const error = expectValidationError(() =>
          parseBudgetCreateBody(createBody({ limit })),
        );
        expect(error.fields?.[0]?.path).toBe('limit');
        expect(error.fields?.[0]?.code).toBe(code);
      }
    });

    it('rejects unsupported currency shapes and non-string currencies', () => {
      const shape = expectValidationError(() =>
        parseBudgetCreateBody(createBody({ currency: 'usd' })),
      );
      expect(shape.fields?.[0]?.code).toBe('UNSUPPORTED_CURRENCY');
      const type = expectValidationError(() =>
        parseBudgetCreateBody(createBody({ currency: 42 })),
      );
      expect(type.fields?.[0]?.code).toBe('INVALID_TYPE');
    });
  });

  describe('parseBudgetUpdateBody', () => {
    it('accepts limit only, currency only, both or an empty patch', () => {
      expect(parseBudgetUpdateBody({})).toEqual({ limit: undefined, currency: undefined });
      expect(parseBudgetUpdateBody({ limit: '10.00' })).toEqual({
        limit: '10.00',
        currency: undefined,
      });
      expect(parseBudgetUpdateBody({ currency: 'EUR' })).toEqual({
        limit: undefined,
        currency: 'EUR',
      });
      expect(parseBudgetUpdateBody({ limit: '10.00', currency: 'EUR' })).toEqual({
        limit: '10.00',
        currency: 'EUR',
      });
    });

    it('rejects unknown fields and invalid types', () => {
      const unknown = expectValidationError(() => parseBudgetUpdateBody({ month: '2026-02-01' }));
      expect(unknown.fields?.[0]).toEqual({
        path: 'month',
        code: 'UNKNOWN_FIELD',
        message: 'Unknown field.',
      });
      const wrongType = expectValidationError(() => parseBudgetUpdateBody({ limit: null }));
      expect(wrongType.fields?.[0]?.code).toBe('INVALID_TYPE');
    });
  });

  describe('parseBudgetListQuery', () => {
    it('accepts an absent month and a valid month', () => {
      expect(parseBudgetListQuery({})).toEqual({ month: undefined });
      expect(parseBudgetListQuery({ month: '2026-02-01' })).toEqual({ month: '2026-02-01' });
    });

    it('rejects unknown query parameters and invalid months', () => {
      const unknown = expectValidationError(() => parseBudgetListQuery({ year: '2026' }));
      expect(unknown.fields?.[0]?.code).toBe('UNKNOWN_FIELD');
      const badMonth = expectValidationError(() =>
        parseBudgetListQuery({ month: '2026-02-02' }),
      );
      expect(badMonth.fields?.[0]?.code).toBe('INVALID_MONTH');
      const arrayMonth = expectValidationError(() =>
        parseBudgetListQuery({ month: ['2026-02-01', '2026-03-01'] }),
      );
      expect(arrayMonth.fields?.[0]?.code).toBe('INVALID_TYPE');
    });
  });
});

describe('budget progress helpers', () => {
  it('formats decimal strings to the currency scale without silent rounding', () => {
    expect(formatDecimalScale('50000', 2)).toBe('50000.00');
    expect(formatDecimalScale('50000.5', 2)).toBe('50000.50');
    expect(formatDecimalScale('1234', 0)).toBe('1234');
    expect(formatDecimalScale('-12.30', 2)).toBe('-12.30');
    expect(formatDecimalScale('-0.00', 2)).toBe('0.00');
    expect(() => formatDecimalScale('1.234', 2)).toThrow(RangeError);
  });

  it('computes OK, NEAR and OVER from the unrounded ratio', () => {
    expect(budgetStateForRatio(0n, 10000n)).toBe('OK');
    expect(budgetStateForRatio(-500n, 10000n)).toBe('OK');
    expect(budgetStateForRatio(7999n, 10000n)).toBe('OK');
    expect(budgetStateForRatio(8000n, 10000n)).toBe('NEAR');
    expect(budgetStateForRatio(9999n, 10000n)).toBe('NEAR');
    expect(budgetStateForRatio(10000n, 10000n)).toBe('OVER');
    expect(budgetStateForRatio(10001n, 10000n)).toBe('OVER');
  });
});

describe('budget limitConversion (FX-8)', () => {
  const base = {
    limitAmount: '100.00',
    budgetCurrency: 'USD',
    reportingCurrency: 'LKR',
    reportingDecimalPlaces: 2,
  };

  it('returns null when the budget and reporting currencies match', () => {
    expect(
      limitConversionValuation({
        ...base,
        budgetCurrency: 'LKR',
        rate: { rate: '300', rate_date: '2025-01-08', source: 'FRANKFURTER' },
      }),
    ).toBeNull();
    expect(limitConversionValuation({ ...base, budgetCurrency: 'LKR', rate: null })).toBeNull();
  });

  it('returns null when no rate is available', () => {
    expect(limitConversionValuation({ ...base, rate: null })).toBeNull();
  });

  it('returns a Valuation with rate date and source when a rate exists', () => {
    const valuation = limitConversionValuation({
      ...base,
      rate: { rate: '310.5', rate_date: '2025-01-20', source: 'FRANKFURTER' },
    });
    expect(valuation).toEqual({
      amount: '31050.00',
      currency: 'LKR',
      rate: '310.5',
      rateDate: '2025-01-20',
      source: 'FRANKFURTER',
    });
    expect(Object.keys(valuation ?? {}).sort()).toEqual([
      'amount',
      'currency',
      'rate',
      'rateDate',
      'source',
    ]);
  });

  it('normalizes trailing rate zeros and rounds the converted limit half-up to the reporting scale', () => {
    expect(
      limitConversionValuation({
        ...base,
        limitAmount: '10.00',
        rate: { rate: '3.3450', rate_date: '2025-01-08', source: 'MANUAL' },
      }),
    ).toEqual({
      amount: '33.45',
      currency: 'LKR',
      rate: '3.345',
      rateDate: '2025-01-08',
      source: 'MANUAL',
    });
    expect(
      limitConversionValuation({
        ...base,
        limitAmount: '1.00',
        reportingCurrency: 'JPY',
        reportingDecimalPlaces: 0,
        rate: { rate: '155.5', rate_date: '2025-01-08', source: 'FRANKFURTER' },
      }),
    ).toEqual({
      amount: '156',
      currency: 'JPY',
      rate: '155.5',
      rateDate: '2025-01-08',
      source: 'FRANKFURTER',
    });
  });
});
