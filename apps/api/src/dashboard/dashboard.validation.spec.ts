import { SeerError } from '../common/errors/index.js';
import { parseDashboardQuery } from './dashboard.validation.js';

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

describe('dashboard query validation', () => {
  it('accepts an absent month and a valid first-of-month month', () => {
    expect(parseDashboardQuery({})).toEqual({ month: undefined });
    expect(parseDashboardQuery({ month: '2026-01-01' })).toEqual({ month: '2026-01-01' });
    expect(parseDashboardQuery(undefined)).toEqual({ month: undefined });
  });

  it('rejects months that are not the first day of a calendar month', () => {
    const error = expectValidationError(() => parseDashboardQuery({ month: '2026-01-02' }));
    expect(error.fields).toEqual([
      {
        path: 'month',
        code: 'INVALID_MONTH',
        message: 'Month must be the first day of a calendar month.',
      },
    ]);
    const malformed = expectValidationError(() => parseDashboardQuery({ month: '2026-02-30' }));
    expect(malformed.fields?.[0]?.code).toBe('INVALID_FORMAT');
  });

  it('rejects unknown query parameters and non-string months', () => {
    const unknown = expectValidationError(() => parseDashboardQuery({ year: '2026' }));
    expect(unknown.fields?.[0]).toEqual({
      path: 'year',
      code: 'UNKNOWN_FIELD',
      message: 'Unknown field.',
    });
    const arrayMonth = expectValidationError(() =>
      parseDashboardQuery({ month: ['2026-01-01', '2026-02-01'] }),
    );
    expect(arrayMonth.fields?.[0]?.code).toBe('INVALID_TYPE');
    const nonObject = expectValidationError(() => parseDashboardQuery('2026-01-01'));
    expect(nonObject.fields?.[0]?.path).toBe('query');
  });
});
