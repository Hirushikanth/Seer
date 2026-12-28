import { SeerError, type ErrorField } from '../../common/errors/index.js';
import { parseCorrectionRequest, parseEntryInput } from './entry-validation.js';

function captureSeerError(fn: () => unknown): SeerError {
  try {
    fn();
  } catch (error) {
    if (error instanceof SeerError) return error;
    throw error;
  }
  throw new Error('expected SeerError');
}

function fieldFor(error: SeerError, path: string): ErrorField | undefined {
  return error.fields?.find((field) => field.path === path);
}

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const CATEGORY_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_CATEGORY_ID = '44444444-4444-4444-8444-444444444444';
const TAG_ID = '55555555-5555-4555-8555-555555555555';
const ORIGINAL_ID = '66666666-6666-4666-8666-666666666666';

describe('parseEntryInput structural validation', () => {
  it('parses the valid shapes for income, split expense, refund and both transfer templates', () => {
    const income = parseEntryInput({
      type: 'INCOME',
      date: '2026-01-15',
      accountId: ACCOUNT_ID,
      amount: '100.00',
      categories: [{ categoryId: CATEGORY_ID, amount: '100.00' }],
      payee: 'Employer',
      notes: 'January',
      tagIds: [TAG_ID],
    });
    expect(income).toMatchObject({
      type: 'INCOME',
      date: '2026-01-15',
      accountId: ACCOUNT_ID,
      amount: '100.00',
      payee: 'Employer',
      notes: 'January',
      tagIds: [TAG_ID],
    });

    const split = parseEntryInput({
      type: 'EXPENSE',
      date: '2026-01-15',
      accountId: ACCOUNT_ID,
      amount: '10.00',
      categories: [
        { categoryId: CATEGORY_ID, amount: '4.50' },
        { categoryId: OTHER_CATEGORY_ID, amount: '5.50' },
      ],
    });
    expect(split.categories).toHaveLength(2);

    const refund = parseEntryInput({
      type: 'REFUND',
      date: '2026-01-15',
      accountId: ACCOUNT_ID,
      amount: '5.00',
      categories: [{ categoryId: CATEGORY_ID, amount: '5.00' }],
      originalTransactionId: ORIGINAL_ID,
    });
    expect(refund.originalTransactionId).toBe(ORIGINAL_ID);

    const sameCurrencyTransfer = parseEntryInput({
      type: 'TRANSFER',
      date: '2026-01-15',
      sourceAccountId: ACCOUNT_ID,
      destinationAccountId: OTHER_ACCOUNT_ID,
      amount: '100.00',
      fee: '0.00',
    });
    expect(sameCurrencyTransfer.amount).toBe('100.00');

    const crossCurrencyTransfer = parseEntryInput({
      type: 'TRANSFER',
      date: '2026-01-15',
      sourceAccountId: ACCOUNT_ID,
      destinationAccountId: OTHER_ACCOUNT_ID,
      amountSent: '30005.00',
      amountReceived: '100.00',
      fee: '5.00',
    });
    expect(crossCurrencyTransfer.amountSent).toBe('30005.00');
    expect(crossCurrencyTransfer.amountReceived).toBe('100.00');
  });

  it('rejects non-object bodies and missing required fields with VALIDATION_FAILED', () => {
    for (const body of [null, 'x', 5, []]) {
      const error = captureSeerError(() => parseEntryInput(body));
      expect(error.status).toBe(422);
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(fieldFor(error, 'body')?.code).toBe('INVALID_TYPE');
    }

    const missing = captureSeerError(() =>
      parseEntryInput({
        type: 'EXPENSE',
        date: '2026-01-15',
        amount: '10.00',
      }),
    );
    expect(fieldFor(missing, 'accountId')?.code).toBe('REQUIRED');
    expect(fieldFor(missing, 'categories')?.code).toBe('REQUIRED');
  });

  it('rejects OPENING_BALANCE/REVERSAL types, unknown fields and fields not allowed for a type', () => {
    for (const type of ['OPENING_BALANCE', 'REVERSAL', 'OTHER']) {
      const error = captureSeerError(() =>
        parseEntryInput({
          type,
          date: '2026-01-15',
          accountId: ACCOUNT_ID,
          amount: '1.00',
          categories: [{ categoryId: CATEGORY_ID, amount: '1.00' }],
        }),
      );
      expect(fieldFor(error, 'type')?.code).toBe('INVALID_ENUM');
    }

    const extra = captureSeerError(() =>
      parseEntryInput({
        type: 'INCOME',
        date: '2026-01-15',
        accountId: ACCOUNT_ID,
        amount: '1.00',
        categories: [{ categoryId: CATEGORY_ID, amount: '1.00' }],
        sneaky: true,
      }),
    );
    expect(fieldFor(extra, 'sneaky')?.code).toBe('UNKNOWN_FIELD');

    const crossTypeField = captureSeerError(() =>
      parseEntryInput({
        type: 'INCOME',
        date: '2026-01-15',
        accountId: ACCOUNT_ID,
        amount: '1.00',
        categories: [{ categoryId: CATEGORY_ID, amount: '1.00' }],
        amountSent: '1.00',
      }),
    );
    expect(fieldFor(crossTypeField, 'amountSent')?.code).toBe('UNKNOWN_FIELD');
  });

  it('validates date syntax, UUIDs, category lines, tags and text lengths', () => {
    const malformedDate = captureSeerError(() =>
      parseEntryInput({
        type: 'INCOME',
        date: '2026-02-30',
        accountId: ACCOUNT_ID,
        amount: '1.00',
        categories: [{ categoryId: CATEGORY_ID, amount: '1.00' }],
      }),
    );
    expect(fieldFor(malformedDate, 'date')?.code).toBe('INVALID_FORMAT');

    const badIds = captureSeerError(() =>
      parseEntryInput({
        type: 'INCOME',
        date: '2026-01-15',
        accountId: 'not-a-uuid',
        amount: '1.00',
        categories: [
          { categoryId: 'nope', amount: '1.00' },
          { categoryId: CATEGORY_ID, amount: 1, extra: 1 },
        ],
        tagIds: ['bad', TAG_ID, TAG_ID],
        payee: 'p'.repeat(121),
        notes: 'n'.repeat(1001),
      }),
    );
    expect(fieldFor(badIds, 'accountId')?.code).toBe('INVALID_FORMAT');
    expect(fieldFor(badIds, 'categories[0].categoryId')?.code).toBe('INVALID_FORMAT');
    expect(fieldFor(badIds, 'categories[1].extra')?.code).toBe('UNKNOWN_FIELD');
    expect(fieldFor(badIds, 'categories[1].amount')?.code).toBeDefined();
    expect(fieldFor(badIds, 'tagIds[0]')?.code).toBe('INVALID_FORMAT');
    expect(fieldFor(badIds, 'tagIds[2]')?.code).toBe('DUPLICATE_TAG');
    expect(fieldFor(badIds, 'payee')?.code).toBe('TOO_LONG');
    expect(fieldFor(badIds, 'notes')?.code).toBe('TOO_LONG');

    const duplicateCategories = captureSeerError(() =>
      parseEntryInput({
        type: 'EXPENSE',
        date: '2026-01-15',
        accountId: ACCOUNT_ID,
        amount: '2.00',
        categories: [
          { categoryId: CATEGORY_ID, amount: '1.00' },
          { categoryId: CATEGORY_ID, amount: '1.00' },
        ],
      }),
    );
    expect(fieldFor(duplicateCategories, 'categories[1].categoryId')?.code).toBe(
      'DUPLICATE_CATEGORY',
    );

    const emptyCategories = captureSeerError(() =>
      parseEntryInput({
        type: 'EXPENSE',
        date: '2026-01-15',
        accountId: ACCOUNT_ID,
        amount: '1.00',
        categories: [],
      }),
    );
    expect(fieldFor(emptyCategories, 'categories')?.code).toBe('MIN_ITEMS');
  });

  it('caps tagIds at MAX_TAGS_PER_ENTRY with 422 TOO_MANY_ITEMS', () => {
    const tagIds = (count: number): string[] =>
      Array.from(
        { length: count },
        (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      );
    expect(
      parseEntryInput({
        type: 'INCOME',
        date: '2026-01-15',
        accountId: ACCOUNT_ID,
        amount: '1.00',
        categories: [{ categoryId: CATEGORY_ID, amount: '1.00' }],
        tagIds: tagIds(20),
      }).tagIds,
    ).toHaveLength(20);
    const tooMany = captureSeerError(() =>
      parseEntryInput({
        type: 'INCOME',
        date: '2026-01-15',
        accountId: ACCOUNT_ID,
        amount: '1.00',
        categories: [{ categoryId: CATEGORY_ID, amount: '1.00' }],
        tagIds: tagIds(21),
      }),
    );
    expect(fieldFor(tooMany, 'tagIds')?.code).toBe('TOO_MANY_ITEMS');
  });

  it('parses CorrectionRequest and prefixes nested field paths', () => {
    const parsed = parseCorrectionRequest({
      replacement: {
        type: 'EXPENSE',
        date: '2026-01-15',
        accountId: ACCOUNT_ID,
        amount: '10.00',
        categories: [{ categoryId: CATEGORY_ID, amount: '10.00' }],
      },
    });
    expect(parsed.replacement.type).toBe('EXPENSE');

    const missingReplacement = captureSeerError(() => parseCorrectionRequest({}));
    expect(fieldFor(missingReplacement, 'replacement')?.code).toBe('REQUIRED');

    const topUnknown = captureSeerError(() =>
      parseCorrectionRequest({
        replacement: {
          type: 'EXPENSE',
          date: '2026-01-15',
          accountId: ACCOUNT_ID,
          amount: '10.00',
          categories: [{ categoryId: CATEGORY_ID, amount: '10.00' }],
        },
        extra: true,
      }),
    );
    expect(fieldFor(topUnknown, 'extra')?.code).toBe('UNKNOWN_FIELD');

    const nestedUnknown = captureSeerError(() =>
      parseCorrectionRequest({
        replacement: {
          type: 'EXPENSE',
          date: '2026-01-15',
          accountId: ACCOUNT_ID,
          amount: '10.00',
          categories: [{ categoryId: CATEGORY_ID, amount: '10.00' }],
          extra: true,
        },
      }),
    );
    expect(fieldFor(nestedUnknown, 'replacement.extra')?.code).toBe('UNKNOWN_FIELD');
  });
});
