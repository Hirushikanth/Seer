import {
  ERROR_CODE_STATUS,
  ERROR_DEFAULT_MESSAGES,
  NAMED_CONSTRAINT_MAP,
  SQLSTATE_MAP,
  mapDatabaseError,
  mapNamedConstraint,
  mapSqlState,
} from './index.js';

// Expected mapping transcribed directly from docs/planning/07-API-Contract.md section 4
// ("Stable SQLSTATE mapping"). Kept in the test as an independent table so a drift in the
// production mapper fails a full SE001-SE136 sweep.
type Expected = readonly [status: number, code: string];

function range(from: number, to: number): number[] {
  const values: number[] = [];
  for (let n = from; n <= to; n += 1) values.push(n);
  return values;
}

const EXPECTED: ReadonlyMap<number, Expected> = (() => {
  const map = new Map<number, Expected>();
  const set = (codes: readonly number[], status: number, code: string): void => {
    for (const n of codes) map.set(n, [status, code]);
  };
  set(
    [
      1, 2, 8, 9, 11, 36, 37, 38, 42, 43, 44, 46, 47, 48, 49, 54, 58, 60, 61, 66, 68, 71, 75, 93, 98,
    ],
    422,
    'VALIDATION_FAILED',
  );
  set([32], 422, 'DATE_OUT_OF_RANGE');
  set([4], 409, 'DELETION_GRACE_ENDED');
  set([5], 409, 'DELETION_STATE_CONFLICT');
  set([10, 12], 409, 'ACCOUNT_NOT_EMPTY');
  set([13, 15], 409, 'BUILT_IN_CATEGORY');
  set([14, 26, 28], 409, 'RESOURCE_IN_USE');
  set([18], 409, 'CATEGORY_IN_USE');
  set([19, 24], 409, 'CATEGORY_PARENT_ARCHIVED');
  set([20], 409, 'CATEGORY_HAS_ACTIVE_CHILDREN');
  set([21, 25], 422, 'CATEGORY_CYCLE');
  set([22, 99, 106], 404, 'NOT_FOUND');
  set([23, 53, 57, 74, 100], 422, 'CATEGORY_KIND_MISMATCH');
  set(
    [30, 31, 87, 88, 90, ...range(94, 96), ...range(121, 124)],
    409,
    'IMMUTABLE_RECORD',
  );
  set([35, 117, 118], 409, 'INVALID_STATE_TRANSITION');
  set([39, 91], 409, 'ACCOUNT_ARCHIVED');
  set([40, 92, 101], 409, 'CATEGORY_ARCHIVED');
  set([41, 97], 409, 'TAG_ARCHIVED');
  set([50], 409, 'OPENING_BALANCE_EXISTS');
  set([76], 422, 'REFUND_ORIGINAL_INVALID');
  set([77], 422, 'REFUND_BEFORE_PURCHASE');
  set([78], 409, 'PURCHASE_REVERSED');
  set([79], 422, 'CURRENCY_MISMATCH');
  set([80], 422, 'REFUND_EXCEEDS_REMAINING');
  set([81], 422, 'REVERSAL_ORIGINAL_INVALID');
  set([84], 409, 'ALREADY_REVERSED');
  set([86], 409, 'LINKED_REFUNDS_EXIST');
  set([102], 409, 'BUDGET_EXISTS');
  set([107], 409, 'RESET_NOT_PENDING');
  set([108], 409, 'RESET_NOT_READY');
  set([109], 409, 'RESET_EXPIRED');
  set([111, 113], 401, 'UNAUTHENTICATED');
  set([112], 403, 'RESET_CANCEL_DENIED');
  set([114], 403, 'REAUTH_REQUIRED');
  set([125], 422, 'CORRECTION_ORIGINAL_INVALID');
  set([128], 422, 'CORRECTION_TYPE_MISMATCH');

  // Remaining codes from the contract's "All remaining SE codes" row.
  const remaining = [
    3, 6, 7, 16, 17, 27, 29, 33, 34, 45, 51, 52, 55, 56, 59, 62, 63, 64, 65, 67, 69, 70, 72, 73,
    82, 83, 85, 89, 103, 104, 105, 110, 115, 116, 119, 120, 126, 127, ...range(129, 136),
  ];
  set(remaining, 500, 'INTERNAL_ERROR');
  return map;
})();

function sqlstate(n: number): string {
  return `SE${String(n).padStart(3, '0')}`;
}

describe('SQLSTATE mapping', () => {
  it('covers every code SE001-SE136 and matches the contract table', () => {
    expect(SQLSTATE_MAP.size).toBe(136);
    expect(EXPECTED.size).toBe(136);
    for (let n = 1; n <= 136; n += 1) {
      const code = sqlstate(n);
      const expected = EXPECTED.get(n);
      expect(expected).toBeDefined();
      const actual = mapSqlState(code);
      expect({ code, mapped: actual }).toEqual({
        code,
        mapped: { status: expected?.[0], code: expected?.[1] },
      });
    }
  });

  it('maps unlisted SE* codes to 500 INTERNAL_ERROR', () => {
    expect(mapSqlState('SE999')).toEqual({ status: 500, code: 'INTERNAL_ERROR' });
    expect(mapSqlState('SE000')).toEqual({ status: 500, code: 'INTERNAL_ERROR' });
    expect(mapSqlState('SE137')).toEqual({ status: 500, code: 'INTERNAL_ERROR' });
    expect(mapSqlState('SE777')).toEqual({ status: 500, code: 'INTERNAL_ERROR' });
  });

  it('returns null for non-SE values', () => {
    expect(mapSqlState('23505')).toBeNull();
    expect(mapSqlState('SE12')).toBeNull();
    expect(mapSqlState('se001')).toBeNull();
    expect(mapSqlState('')).toBeNull();
  });

  it('maps representative codes to their exact status and code', () => {
    expect(mapSqlState('SE032')).toEqual({ status: 422, code: 'DATE_OUT_OF_RANGE' });
    expect(mapSqlState('SE077')).toEqual({ status: 422, code: 'REFUND_BEFORE_PURCHASE' });
    expect(mapSqlState('SE112')).toEqual({ status: 403, code: 'RESET_CANCEL_DENIED' });
    expect(mapSqlState('SE114')).toEqual({ status: 403, code: 'REAUTH_REQUIRED' });
    expect(mapSqlState('SE128')).toEqual({ status: 422, code: 'CORRECTION_TYPE_MISMATCH' });
    expect(mapSqlState('SE003')).toEqual({ status: 500, code: 'INTERNAL_ERROR' });
    expect(mapSqlState('SE120')).toEqual({ status: 500, code: 'INTERNAL_ERROR' });
  });
});

describe('named constraint mapping', () => {
  it('maps every named constraint/index from contract section 4', () => {
    expect(mapNamedConstraint('users_username_lower_key')).toEqual({
      status: 409,
      code: 'USERNAME_TAKEN',
    });
    expect(mapNamedConstraint('categories_unique_name')).toEqual({
      status: 409,
      code: 'NAME_TAKEN',
    });
    expect(mapNamedConstraint('tags_unique_name')).toEqual({ status: 409, code: 'NAME_TAKEN' });
    expect(mapNamedConstraint('one_budget')).toEqual({ status: 409, code: 'BUDGET_EXISTS' });
    expect(mapNamedConstraint('exchange_rates_manual_key')).toEqual({
      status: 409,
      code: 'RATE_EXISTS',
    });
    expect(mapNamedConstraint('one_reversal')).toEqual({ status: 409, code: 'ALREADY_REVERSED' });
    expect(mapNamedConstraint('one_open_device_reset')).toEqual({
      status: 409,
      code: 'RESET_ALREADY_PENDING',
    });
    expect(Object.keys(NAMED_CONSTRAINT_MAP)).toHaveLength(7);
  });

  it('returns null for unknown constraints', () => {
    expect(mapNamedConstraint('some_other_constraint')).toBeNull();
    expect(mapNamedConstraint('toString')).toBeNull();
  });
});

describe('database error mapper', () => {
  const secret = 'SECRET_DATABASE_TEXT_WITH_POSSIBLE_DATA';

  it('maps SE SQLSTATEs and never copies the database message', () => {
    const mapped = mapDatabaseError({ code: 'SE077', message: secret });
    expect(mapped?.status).toBe(422);
    expect(mapped?.code).toBe('REFUND_BEFORE_PURCHASE');
    expect(mapped?.message).not.toContain(secret);
    expect(mapped?.message).toBe(ERROR_DEFAULT_MESSAGES.REFUND_BEFORE_PURCHASE);
  });

  it('maps unlisted SE SQLSTATEs to 500 INTERNAL_ERROR', () => {
    const mapped = mapDatabaseError({ code: 'SE999', message: secret });
    expect(mapped?.status).toBe(500);
    expect(mapped?.code).toBe('INTERNAL_ERROR');
    expect(mapped?.message).not.toContain(secret);
  });

  it('maps named unique violations by error.constraint', () => {
    const mapped = mapDatabaseError({
      code: '23505',
      constraint: 'users_username_lower_key',
      message: `duplicate key value violates unique constraint: ${secret}`,
    });
    expect(mapped?.status).toBe(409);
    expect(mapped?.code).toBe('USERNAME_TAKEN');
    expect(mapped?.message).not.toContain(secret);
  });

  it('maps unknown unique violations, check violations and other SQLSTATEs', () => {
    expect(mapDatabaseError({ code: '23505', constraint: 'unknown_idx', message: secret })).toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });
    expect(mapDatabaseError({ code: '23514', constraint: 'users_deletion_pair', message: secret })).toMatchObject({
      status: 422,
      code: 'VALIDATION_FAILED',
    });
    expect(mapDatabaseError({ code: '23503', message: secret })).toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });
    expect(mapDatabaseError({ code: '42501', message: secret })).toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
    });
  });

  it('returns null for non-database errors', () => {
    expect(mapDatabaseError(new Error('boom'))).toBeNull();
    expect(mapDatabaseError({ message: 'no code' })).toBeNull();
    expect(mapDatabaseError(null)).toBeNull();
    expect(mapDatabaseError('SE077')).toBeNull();
  });

  it('has a safe default message for every stable error code', () => {
    expect(Object.keys(ERROR_DEFAULT_MESSAGES).sort()).toEqual(
      Object.keys(ERROR_CODE_STATUS).sort(),
    );
    for (const message of Object.values(ERROR_DEFAULT_MESSAGES)) {
      expect(message.length).toBeGreaterThan(0);
      expect(message).not.toMatch(/postgres|sql|constraint|null/i);
    }
  });
});
