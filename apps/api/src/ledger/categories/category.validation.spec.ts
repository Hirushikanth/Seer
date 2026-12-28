import { SeerError } from '../../common/errors/index.js';
import {
  parseCategoryCreateBody,
  parseCategoryListQuery,
  parseCategoryUpdateBody,
} from './category.validation.js';

function expectSeerError(fn: () => unknown, status: number, code: string): SeerError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    const seerError = error as SeerError;
    expect(seerError.status).toBe(status);
    expect(seerError.code).toBe(code);
    return seerError;
  }
  throw new Error('expected SeerError');
}

describe('category request validation', () => {
  it('parses create bodies with optional parent', () => {
    expect(parseCategoryCreateBody({ name: 'Groceries', kind: 'EXPENSE' })).toEqual({
      name: 'Groceries',
      kind: 'EXPENSE',
      parentId: null,
    });
    const parentId = '11111111-1111-4111-8111-111111111111';
    expect(
      parseCategoryCreateBody({ name: 'Fruit', kind: 'EXPENSE', parentId }),
    ).toEqual({ name: 'Fruit', kind: 'EXPENSE', parentId });
    expect(
      parseCategoryCreateBody({ name: 'Fruit', kind: 'EXPENSE', parentId: null }),
    ).toEqual({ name: 'Fruit', kind: 'EXPENSE', parentId: null });
  });

  it('rejects unknown fields including systemKey and builtIn', () => {
    const error = expectSeerError(
      () =>
        parseCategoryCreateBody({
          name: 'X',
          kind: 'EXPENSE',
          systemKey: 'expense_x',
          builtIn: true,
        }),
      422,
      'VALIDATION_FAILED',
    );
    expect(error.fields?.map((field) => field.path).sort()).toEqual(['builtIn', 'systemKey']);
  });

  it('validates name, kind and parent UUID format', () => {
    expectSeerError(() => parseCategoryCreateBody({ name: '', kind: 'EXPENSE' }), 422, 'VALIDATION_FAILED');
    expectSeerError(
      () => parseCategoryCreateBody({ name: 'x'.repeat(101), kind: 'EXPENSE' }),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(
      () => parseCategoryCreateBody({ name: 'X', kind: 'ASSET' }),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(
      () => parseCategoryCreateBody({ name: 'X', kind: 'EXPENSE', parentId: 'not-a-uuid' }),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(
      () => parseCategoryCreateBody({ name: 'X', kind: 'EXPENSE', parentId: 5 }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('parses update bodies with presence flags and requires at least one field', () => {
    const parsed = parseCategoryUpdateBody({ parentId: null, kind: 'INCOME' });
    expect(parsed.hasName).toBe(false);
    expect(parsed.hasParentId).toBe(true);
    expect(parsed.parentId).toBeNull();
    expect(parsed.hasKind).toBe(true);
    expect(parsed.kind).toBe('INCOME');

    const named = parseCategoryUpdateBody({ name: 'Renamed' });
    expect(named.hasName).toBe(true);
    expect(named.name).toBe('Renamed');

    expectSeerError(() => parseCategoryUpdateBody({}), 422, 'VALIDATION_FAILED');
    expectSeerError(() => parseCategoryUpdateBody({ systemKey: 'x' }), 422, 'VALIDATION_FAILED');
  });

  it('parses list queries', () => {
    expect(parseCategoryListQuery({})).toEqual({ kind: null, includeArchived: false });
    expect(parseCategoryListQuery({ kind: 'INCOME', includeArchived: 'true' })).toEqual({
      kind: 'INCOME',
      includeArchived: true,
    });
    expectSeerError(() => parseCategoryListQuery({ kind: 'OTHER' }), 422, 'VALIDATION_FAILED');
    expectSeerError(
      () => parseCategoryListQuery({ includeArchived: 'yes' }),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(() => parseCategoryListQuery({ unknown: 'x' }), 422, 'VALIDATION_FAILED');
  });
});
