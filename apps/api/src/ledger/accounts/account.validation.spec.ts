import { SeerError } from '../../common/errors/index.js';
import {
  parseAccountCreateBody,
  parseAccountsQuery,
  parseAccountUpdateBody,
  parseOpeningBalanceUpdateBody,
} from './account.validation.js';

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

describe('account request validation', () => {
  it('parses a minimal create body with defaults and zero opening balance', () => {
    const parsed = parseAccountCreateBody(
      { name: 'Cash', type: 'CASH', currency: 'LKR' },
      2,
      'UTC',
    );
    expect(parsed).toEqual({
      name: 'Cash',
      type: 'CASH',
      currency: 'LKR',
      description: null,
      openingBalance: null,
      withdrawalFee: null,
      creditLimit: null,
      dueDay: null,
    });
  });

  it('parses bank and card fields and card opening debt as a negative account amount', () => {
    const bank = parseAccountCreateBody(
      {
        name: 'Bank',
        type: 'BANK',
        currency: 'USD',
        withdrawalFee: '5.50',
        description: 'Main',
        openingBalance: { date: '2026-01-05', amount: '-250.5' },
      },
      2,
      'UTC',
    );
    expect(bank.withdrawalFee).toBe('5.50');
    expect(bank.openingBalance).toEqual({
      date: '2026-01-05',
      accountAmount: '-250.50',
      isZero: false,
    });

    const card = parseAccountCreateBody(
      {
        name: 'Card',
        type: 'CARD',
        currency: 'LKR',
        creditLimit: '5000',
        dueDay: 15,
        openingBalance: { date: '2026-01-05', amountOwed: '1000' },
      },
      2,
      'UTC',
    );
    expect(card.creditLimit).toBe('5000');
    expect(card.dueDay).toBe(15);
    expect(card.openingBalance).toEqual({
      date: '2026-01-05',
      accountAmount: '-1000.00',
      isZero: false,
    });
  });

  it('treats a zero or omitted opening balance as zero', () => {
    const zero = parseAccountCreateBody(
      {
        name: 'Cash',
        type: 'CASH',
        currency: 'LKR',
        openingBalance: { date: '2026-01-05', amount: '0.00' },
      },
      2,
      'UTC',
    );
    expect(zero.openingBalance?.isZero).toBe(true);
    expect(zero.openingBalance?.accountAmount).toBe('0.00');

    const omittedCard = parseAccountCreateBody(
      {
        name: 'Card',
        type: 'CARD',
        currency: 'LKR',
        openingBalance: { date: '2026-01-05' },
      },
      2,
      'UTC',
    );
    expect(omittedCard.openingBalance?.isZero).toBe(true);
    expect(omittedCard.openingBalance?.accountAmount).toBe('0.00');
  });

  it('rejects unknown fields, invalid enums and wrong opening-balance fields', () => {
    const unknown = expectSeerError(
      () =>
        parseAccountCreateBody(
          { name: 'Cash', type: 'CASH', currency: 'LKR', systemKey: 'x' },
          2,
          'UTC',
        ),
      422,
      'VALIDATION_FAILED',
    );
    expect(unknown.fields).toContainEqual(
      expect.objectContaining({ path: 'systemKey', code: 'UNKNOWN_FIELD' }),
    );

    expectSeerError(
      () => parseAccountCreateBody({ name: 'Cash', type: 'LOAN', currency: 'LKR' }, 2, 'UTC'),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(
      () =>
        parseAccountCreateBody(
          {
            name: 'Card',
            type: 'CARD',
            currency: 'LKR',
            openingBalance: { date: '2026-01-05', amount: '100' },
          },
          2,
          'UTC',
        ),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(
      () =>
        parseAccountCreateBody(
          {
            name: 'Cash',
            type: 'CASH',
            currency: 'LKR',
            openingBalance: { date: '2026-01-05', amountOwed: '100' },
          },
          2,
          'UTC',
        ),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(
      () =>
        parseAccountCreateBody(
          {
            name: 'Card',
            type: 'CARD',
            currency: 'LKR',
            openingBalance: {
              date: '2026-01-05',
              amount: '10',
              amountOwed: '10',
            },
          },
          2,
          'UTC',
        ),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(
      () =>
        parseAccountCreateBody(
          {
            name: 'Card',
            type: 'CARD',
            currency: 'LKR',
            openingBalance: { date: '2026-01-05', amountOwed: '0' },
          },
          2,
          'UTC',
        ),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('rejects card fields on non-cards, withdrawal fees on non-banks and excess decimals', () => {
    expectSeerError(
      () =>
        parseAccountCreateBody(
          { name: 'Cash', type: 'CASH', currency: 'LKR', creditLimit: '100' },
          2,
          'UTC',
        ),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(
      () =>
        parseAccountCreateBody(
          { name: 'Cash', type: 'CASH', currency: 'LKR', withdrawalFee: '0' },
          2,
          'UTC',
        ),
      422,
      'VALIDATION_FAILED',
    );
    const decimals = expectSeerError(
      () =>
        parseAccountCreateBody(
          {
            name: 'Cash',
            type: 'CASH',
            currency: 'JPY',
            openingBalance: { date: '2026-01-05', amount: '10.5' },
          },
          0,
          'UTC',
        ),
      422,
      'VALIDATION_FAILED',
    );
    expect(decimals.fields).toContainEqual(
      expect.objectContaining({ path: 'openingBalance.amount', code: 'TOO_MANY_DECIMALS' }),
    );
    expectSeerError(
      () =>
        parseAccountCreateBody(
          { name: 'Card', type: 'CARD', currency: 'LKR', dueDay: 32 },
          2,
          'UTC',
        ),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('returns DATE_OUT_OF_RANGE for a future opening-balance date', () => {
    expectSeerError(
      () =>
        parseAccountCreateBody(
          {
            name: 'Cash',
            type: 'CASH',
            currency: 'LKR',
            openingBalance: { date: '2999-01-01', amount: '10' },
          },
          2,
          'UTC',
        ),
      422,
      'DATE_OUT_OF_RANGE',
    );
    expectSeerError(
      () =>
        parseAccountCreateBody(
          {
            name: 'Cash',
            type: 'CASH',
            currency: 'LKR',
            openingBalance: { date: '1999-12-31', amount: '10' },
          },
          2,
          'UTC',
        ),
      422,
      'DATE_OUT_OF_RANGE',
    );
  });

  it('rejects type and currency on update as unknown fields and requires at least one field', () => {
    const typeError = expectSeerError(
      () => parseAccountUpdateBody({ type: 'BANK' }, 'CASH', 'LKR', 2),
      422,
      'VALIDATION_FAILED',
    );
    expect(typeError.fields?.map((field) => field.path)).toContain('type');
    const currencyError = expectSeerError(
      () => parseAccountUpdateBody({ currency: 'USD' }, 'CASH', 'LKR', 2),
      422,
      'VALIDATION_FAILED',
    );
    expect(currencyError.fields?.map((field) => field.path)).toContain('currency');
    expectSeerError(() => parseAccountUpdateBody({}, 'CASH', 'LKR', 2), 422, 'VALIDATION_FAILED');
  });

  it('parses update fields per account type and nullable card fields', () => {
    const bank = parseAccountUpdateBody(
      { name: 'New', description: null, withdrawalFee: '2.5' },
      'BANK',
      'LKR',
      2,
    );
    expect(bank.hasName).toBe(true);
    expect(bank.name).toBe('New');
    expect(bank.hasDescription).toBe(true);
    expect(bank.description).toBeNull();
    expect(bank.hasWithdrawalFee).toBe(true);
    expect(bank.withdrawalFee).toBe('2.5');

    const card = parseAccountUpdateBody(
      { creditLimit: null, dueDay: null },
      'CARD',
      'LKR',
      2,
    );
    expect(card.hasCreditLimit).toBe(true);
    expect(card.creditLimit).toBeNull();
    expect(card.hasDueDay).toBe(true);
    expect(card.dueDay).toBeNull();

    expectSeerError(
      () => parseAccountUpdateBody({ dueDay: 10 }, 'CASH', 'LKR', 2),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('parses opening-balance updates including null and zero removal', () => {
    expect(
      parseOpeningBalanceUpdateBody({ openingBalance: null }, 'CASH', 'LKR', 2, 'UTC'),
    ).toEqual({ openingBalance: null });
    const zero = parseOpeningBalanceUpdateBody(
      { openingBalance: { date: '2026-01-05', amount: '0' } },
      'CASH',
      'LKR',
      2,
      'UTC',
    );
    expect(zero.openingBalance?.isZero).toBe(true);
    expectSeerError(
      () => parseOpeningBalanceUpdateBody({}, 'CASH', 'LKR', 2, 'UTC'),
      422,
      'VALIDATION_FAILED',
    );
    expectSeerError(
      () => parseOpeningBalanceUpdateBody({ openingBalance: null, extra: 1 }, 'CASH', 'LKR', 2, 'UTC'),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('validates the list query', () => {
    expect(parseAccountsQuery({})).toEqual({ status: null });
    expect(parseAccountsQuery({ status: 'ARCHIVED' })).toEqual({ status: 'ARCHIVED' });
    expectSeerError(() => parseAccountsQuery({ status: 'DELETED' }), 422, 'VALIDATION_FAILED');
    expectSeerError(() => parseAccountsQuery({ unknown: 'x' }), 422, 'VALIDATION_FAILED');
  });
});
