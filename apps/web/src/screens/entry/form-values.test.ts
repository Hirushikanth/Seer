import { describe, expect, it } from 'vitest';
import type { TransactionDto } from '../../lib/ledger-types';
import {
  createDefaultValues,
  draftInputFromValues,
  entryInputFromValues,
  formatExpiryDate,
  isDraftExpired,
  isExpiringSoon,
  prefillFromDraft,
  prefillFromTransaction,
  purchaseCaps,
  summarizeDraft,
} from './form-values';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const SOURCE = '33333333-3333-4333-8333-333333333333';
const DEST = '44444444-4444-4444-8444-444444444444';
const CAT_INCOME = '55555555-5555-4555-8555-555555555555';
const CAT_A = '66666666-6666-4666-8666-666666666666';
const CAT_B = '77777777-7777-4777-8777-777777777777';
const TAG_1 = '88888888-8888-4888-8888-888888888888';
const TAG_2 = '99999999-9999-4999-8999-999999999999';
const PURCHASE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REFUND = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function baseValues(overrides: Partial<ReturnType<typeof createDefaultValues>> = {}) {
  return { ...createDefaultValues({ date: '2026-12-20' }), ...overrides };
}

function transaction(overrides: Partial<TransactionDto>): TransactionDto {
  return {
    id: PURCHASE,
    type: 'EXPENSE',
    date: '2026-12-01',
    postedAt: '2026-12-01T10:00:00.000Z',
    postings: [],
    payee: null,
    notes: null,
    tagIds: [],
    fx: null,
    originalTransactionId: null,
    reversedById: null,
    correction: null,
    warnings: [],
    ...overrides,
  };
}

describe('entryInputFromValues', () => {
  it('builds an exact INCOME payload including optional free text and tags', () => {
    const payload = entryInputFromValues(
      baseValues({
        type: 'INCOME',
        accountId: ACCOUNT,
        amount: '1500.50',
        categoryLines: [{ key: 'l1', categoryId: CAT_INCOME, amount: '1500.50' }],
        payee: 'Employer (pvt)',
        notes: 'December salary',
        tagIds: [TAG_1, TAG_2],
      }),
      { crossCurrency: false },
    );
    expect(payload).toEqual({
      type: 'INCOME',
      date: '2026-12-20',
      accountId: ACCOUNT,
      amount: '1500.50',
      categories: [{ categoryId: CAT_INCOME, amount: '1500.50' }],
      payee: 'Employer (pvt)',
      notes: 'December salary',
      tagIds: [TAG_1, TAG_2],
    });
    expect(Object.keys(payload).sort()).toEqual(
      ['accountId', 'amount', 'categories', 'date', 'notes', 'payee', 'tagIds', 'type'].sort(),
    );
  });

  it('builds an EXPENSE payload with split category lines and omits empty optionals', () => {
    const payload = entryInputFromValues(
      baseValues({
        type: 'EXPENSE',
        accountId: ACCOUNT,
        amount: '50.00',
        categoryLines: [
          { key: 'l1', categoryId: CAT_A, amount: '30.25' },
          { key: 'l2', categoryId: CAT_B, amount: '19.75' },
        ],
      }),
      { crossCurrency: false },
    );
    expect(payload).toEqual({
      type: 'EXPENSE',
      date: '2026-12-20',
      accountId: ACCOUNT,
      amount: '50.00',
      categories: [
        { categoryId: CAT_A, amount: '30.25' },
        { categoryId: CAT_B, amount: '19.75' },
      ],
    });
    expect('payee' in payload).toBe(false);
    expect('notes' in payload).toBe(false);
    expect('tagIds' in payload).toBe(false);
  });

  it('builds same-currency TRANSFER payloads with and without fee', () => {
    const base = baseValues({
      type: 'TRANSFER',
      sourceAccountId: SOURCE,
      destinationAccountId: DEST,
      amount: '5000.00',
      fee: '100.00',
      payee: 'ATM',
      tagIds: [TAG_1],
    });
    expect(entryInputFromValues(base, { crossCurrency: false })).toEqual({
      type: 'TRANSFER',
      date: '2026-12-20',
      sourceAccountId: SOURCE,
      destinationAccountId: DEST,
      amount: '5000.00',
      fee: '100.00',
      payee: 'ATM',
      tagIds: [TAG_1],
    });
    const waived = { ...base, fee: '0' };
    expect(entryInputFromValues(waived, { crossCurrency: false }).fee).toBe('0');
    const omitted = { ...base, fee: '' };
    const omittedPayload = entryInputFromValues(omitted, { crossCurrency: false });
    expect(omittedPayload).toEqual({
      type: 'TRANSFER',
      date: '2026-12-20',
      sourceAccountId: SOURCE,
      destinationAccountId: DEST,
      amount: '5000.00',
      payee: 'ATM',
      tagIds: [TAG_1],
    });
    expect('fee' in omittedPayload).toBe(false);
  });

  it('builds cross-currency TRANSFER payloads with amountSent/amountReceived/fee and no amount', () => {
    const payload = entryInputFromValues(
      baseValues({
        type: 'TRANSFER',
        sourceAccountId: SOURCE,
        destinationAccountId: DEST,
        amount: '999.00',
        amountSent: '30000',
        amountReceived: '100.50',
        fee: '100',
      }),
      { crossCurrency: true },
    );
    expect(payload).toEqual({
      type: 'TRANSFER',
      date: '2026-12-20',
      sourceAccountId: SOURCE,
      destinationAccountId: DEST,
      amountSent: '30000',
      amountReceived: '100.50',
      fee: '100',
    });
    expect('amount' in payload).toBe(false);
    const emptyFee = entryInputFromValues(
      baseValues({
        type: 'TRANSFER',
        sourceAccountId: SOURCE,
        destinationAccountId: DEST,
        amountSent: '30000',
        amountReceived: '100.50',
        fee: '',
      }),
      { crossCurrency: true },
    );
    expect(emptyFee.fee).toBe('0');
  });

  it('builds REFUND payloads with originalTransactionId only when linked', () => {
    const base = baseValues({
      type: 'REFUND',
      refundMode: 'LINKED',
      originalTransactionId: PURCHASE,
      accountId: ACCOUNT,
      amount: '20.00',
      categoryLines: [{ key: 'l1', categoryId: CAT_A, amount: '20.00' }],
    });
    expect(entryInputFromValues(base, { crossCurrency: false })).toEqual({
      type: 'REFUND',
      date: '2026-12-20',
      accountId: ACCOUNT,
      amount: '20.00',
      categories: [{ categoryId: CAT_A, amount: '20.00' }],
      originalTransactionId: PURCHASE,
    });
    const unlinked = { ...base, refundMode: 'UNLINKED' as const };
    const unlinkedPayload = entryInputFromValues(unlinked, { crossCurrency: false });
    expect(unlinkedPayload).toEqual({
      type: 'REFUND',
      date: '2026-12-20',
      accountId: ACCOUNT,
      amount: '20.00',
      categories: [{ categoryId: CAT_A, amount: '20.00' }],
    });
    expect('originalTransactionId' in unlinkedPayload).toBe(false);
  });
});

describe('draftInputFromValues', () => {
  it('keeps only entered fields so incomplete drafts are accepted', () => {
    const payload = draftInputFromValues(
      baseValues({
        type: 'EXPENSE',
        accountId: ACCOUNT,
        amount: '50.00',
        payee: 'Shop',
      }),
      { crossCurrency: false },
    );
    expect(payload).toEqual({
      type: 'EXPENSE',
      date: '2026-12-20',
      accountId: ACCOUNT,
      amount: '50.00',
      payee: 'Shop',
    });
  });

  it('drops blank category lines and excludes inactive transfer fields', () => {
    const expense = draftInputFromValues(
      baseValues({
        type: 'EXPENSE',
        categoryLines: [
          { key: 'l1', categoryId: '', amount: '' },
          { key: 'l2', categoryId: CAT_A, amount: '5.00' },
        ],
      }),
      { crossCurrency: false },
    );
    expect(expense.categories).toEqual([{ categoryId: CAT_A, amount: '5.00' }]);

    const sameTransfer = draftInputFromValues(
      baseValues({
        type: 'TRANSFER',
        sourceAccountId: SOURCE,
        destinationAccountId: DEST,
        amount: '10.00',
        amountSent: '999.00',
        fee: '0',
      }),
      { crossCurrency: false },
    );
    expect(sameTransfer).toEqual({
      type: 'TRANSFER',
      date: '2026-12-20',
      sourceAccountId: SOURCE,
      destinationAccountId: DEST,
      amount: '10.00',
      fee: '0',
    });

    const crossTransfer = draftInputFromValues(
      baseValues({
        type: 'TRANSFER',
        sourceAccountId: SOURCE,
        destinationAccountId: DEST,
        amount: '10.00',
        amountSent: '30000',
        amountReceived: '100.50',
        fee: '100',
      }),
      { crossCurrency: true },
    );
    expect(crossTransfer).toEqual({
      type: 'TRANSFER',
      date: '2026-12-20',
      sourceAccountId: SOURCE,
      destinationAccountId: DEST,
      amountSent: '30000',
      amountReceived: '100.50',
      fee: '100',
    });
    expect('amount' in crossTransfer).toBe(false);
  });

  it('round-trips every saved draft field through restore and re-save', () => {
    const saved = {
      type: 'REFUND',
      date: '2026-12-10',
      accountId: ACCOUNT,
      amount: '25.00',
      categories: [{ categoryId: CAT_A, amount: '25.00' }],
      originalTransactionId: PURCHASE,
      payee: 'Shop',
      notes: 'Returned item',
      tagIds: [TAG_1],
    };
    const restored = prefillFromDraft(saved);
    expect(restored.type).toBe('REFUND');
    expect(restored.refundMode).toBe('LINKED');
    expect(restored.originalTransactionId).toBe(PURCHASE);
    expect(restored.accountId).toBe(ACCOUNT);
    expect(restored.amount).toBe('25.00');
    expect(restored.categoryLines.map((line) => [line.categoryId, line.amount])).toEqual([
      [CAT_A, '25.00'],
    ]);
    expect(restored.payee).toBe('Shop');
    expect(restored.notes).toBe('Returned item');
    expect(restored.tagIds).toEqual([TAG_1]);
    expect(draftInputFromValues(restored, { crossCurrency: false })).toEqual(saved);

    const crossDraft = {
      type: 'TRANSFER',
      date: '2026-12-11',
      sourceAccountId: SOURCE,
      destinationAccountId: DEST,
      amountSent: '30000',
      amountReceived: '100.50',
      fee: '100',
      payee: 'Bank',
      notes: 'Wire',
      tagIds: [TAG_2],
    };
    const restoredCross = prefillFromDraft(crossDraft);
    expect(restoredCross.amountSent).toBe('30000');
    expect(restoredCross.amountReceived).toBe('100.50');
    expect(restoredCross.fee).toBe('100');
    expect(restoredCross.feeTouched).toBe(true);
    expect(draftInputFromValues(restoredCross, { crossCurrency: true })).toEqual(crossDraft);
  });
});

describe('prefillFromTransaction', () => {
  it('restores an income entry from signed postings', () => {
    const restored = prefillFromTransaction(
      transaction({
        id: 'txn-income',
        type: 'INCOME',
        date: '2026-12-05',
        postings: [
          { amount: '1500.50', currency: 'LKR', accountId: ACCOUNT },
          { amount: '-1500.50', currency: 'LKR', categoryId: CAT_INCOME },
        ],
        payee: 'Employer',
        notes: 'Salary',
        tagIds: [TAG_1],
      }),
    );
    expect(restored.type).toBe('INCOME');
    expect(restored.accountId).toBe(ACCOUNT);
    expect(restored.amount).toBe('1500.50');
    expect(restored.categoryLines.map((line) => [line.categoryId, line.amount])).toEqual([
      [CAT_INCOME, '1500.50'],
    ]);
    expect(restored.payee).toBe('Employer');
    expect(restored.notes).toBe('Salary');
    expect(restored.tagIds).toEqual([TAG_1]);
  });

  it('restores split expense categories and linked refund references', () => {
    const expense = prefillFromTransaction(
      transaction({
        type: 'EXPENSE',
        postings: [
          { amount: '-50.00', currency: 'LKR', accountId: ACCOUNT },
          { amount: '30.25', currency: 'LKR', categoryId: CAT_A },
          { amount: '19.75', currency: 'LKR', categoryId: CAT_B },
        ],
      }),
    );
    expect(expense.amount).toBe('50.00');
    expect(expense.categoryLines.map((line) => [line.categoryId, line.amount])).toEqual([
      [CAT_A, '30.25'],
      [CAT_B, '19.75'],
    ]);

    const refund = prefillFromTransaction(
      transaction({
        type: 'REFUND',
        originalTransactionId: PURCHASE,
        postings: [
          { amount: '20.00', currency: 'LKR', accountId: ACCOUNT },
          { amount: '-20.00', currency: 'LKR', categoryId: CAT_A },
        ],
      }),
    );
    expect(refund.refundMode).toBe('LINKED');
    expect(refund.originalTransactionId).toBe(PURCHASE);
    expect(refund.categoryLines[0]?.amount).toBe('20.00');
  });

  it('restores same-currency and cross-currency transfers from postings and fx', () => {
    const same = prefillFromTransaction(
      transaction({
        type: 'TRANSFER',
        postings: [
          { amount: '-5100.00', currency: 'LKR', accountId: SOURCE },
          { amount: '5000.00', currency: 'LKR', accountId: DEST },
          { amount: '100.00', currency: 'LKR', categoryId: CAT_A },
        ],
      }),
    );
    expect(same.sourceAccountId).toBe(SOURCE);
    expect(same.destinationAccountId).toBe(DEST);
    expect(same.amount).toBe('5000.00');
    expect(same.fee).toBe('100.00');
    expect(same.feeTouched).toBe(true);

    const cross = prefillFromTransaction(
      transaction({
        type: 'TRANSFER',
        fx: { rate: '0.003361204', rateDate: '2026-12-01', source: 'MANUAL' },
        postings: [
          { amount: '-30000', currency: 'LKR', accountId: SOURCE },
          { amount: '100', currency: 'LKR', categoryId: CAT_A },
          { amount: '29900', currency: 'LKR', system: 'FX_CLEARING' },
          { amount: '-100.50', currency: 'USD', system: 'FX_CLEARING' },
          { amount: '100.50', currency: 'USD', accountId: DEST },
        ],
      }),
    );
    expect(cross.sourceAccountId).toBe(SOURCE);
    expect(cross.destinationAccountId).toBe(DEST);
    expect(cross.amountSent).toBe('30000');
    expect(cross.amountReceived).toBe('100.50');
    expect(cross.fee).toBe('100');
  });
});

describe('purchase caps and draft summaries', () => {
  it('computes remaining refundable caps excluding reversed and corrected refunds', () => {
    const purchase = transaction({
      id: PURCHASE,
      postings: [
        { amount: '-50.00', currency: 'LKR', accountId: ACCOUNT },
        { amount: '30.00', currency: 'LKR', categoryId: CAT_A },
        { amount: '20.00', currency: 'LKR', categoryId: CAT_B },
      ],
    });
    const refunds = [
      transaction({
        id: REFUND,
        type: 'REFUND',
        originalTransactionId: PURCHASE,
        postings: [
          { amount: '10.00', currency: 'LKR', accountId: ACCOUNT },
          { amount: '-10.00', currency: 'LKR', categoryId: CAT_A },
        ],
      }),
      transaction({
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        type: 'REFUND',
        originalTransactionId: PURCHASE,
        reversedById: 'reversed',
        postings: [
          { amount: '5.00', currency: 'LKR', accountId: ACCOUNT },
          { amount: '-5.00', currency: 'LKR', categoryId: CAT_A },
        ],
      }),
    ];
    const caps = purchaseCaps(purchase, refunds);
    expect(caps.get(CAT_A)).toEqual({
      originalAmount: '30',
      refundedAmount: '10',
      remaining: '20',
    });
    expect(caps.get(CAT_B)?.remaining).toBe('20');
    const withoutCorrected = purchaseCaps(purchase, refunds, REFUND);
    expect(withoutCorrected.get(CAT_A)?.remaining).toBe('30');
  });

  it('summarizes draft payloads for the list', () => {
    const options = { dateFormat: 'DD/MM/YYYY' as const, numberFormat: '1,234.56' as const };
    expect(
      summarizeDraft({ type: 'EXPENSE', date: '2026-12-20', amount: '1250.5', payee: 'Shop' }, options),
    ).toEqual({
      typeLabel: 'Expense',
      dateText: '20/12/2026',
      amountText: 'Amount 1,250.5',
      payee: 'Shop',
    });
    expect(
      summarizeDraft(
        {
          type: 'TRANSFER',
          date: '2026-12-21',
          sourceAccountId: SOURCE,
          destinationAccountId: DEST,
          amountSent: '30000',
          amountReceived: '100.50',
        },
        options,
      ),
    ).toEqual({
      typeLabel: 'Transfer',
      dateText: '21/12/2026',
      amountText: 'Sent 30,000 → received 100.50',
      payee: null,
    });
    expect(summarizeDraft({}, options)).toEqual({
      typeLabel: 'Draft',
      dateText: 'No date',
      amountText: 'No amount yet',
      payee: null,
    });
    expect(summarizeDraft({ type: 'REFUND', originalTransactionId: PURCHASE }, options).typeLabel).toBe(
      'Refund (linked)',
    );
  });

  it('formats expiry dates in the user time zone and flags the last 7 days', () => {
    expect(formatExpiryDate('2027-03-28T10:00:00.000Z', 'Asia/Colombo', 'DD/MM/YYYY')).toBe(
      '28/03/2027',
    );
    const now = new Date('2026-12-28T12:00:00.000Z').getTime();
    const day = 24 * 60 * 60 * 1000;
    expect(isExpiringSoon(new Date(now + 3 * day).toISOString(), now)).toBe(true);
    expect(isExpiringSoon(new Date(now + 7 * day).toISOString(), now)).toBe(true);
    expect(isExpiringSoon(new Date(now + 8 * day).toISOString(), now)).toBe(false);
    expect(isExpiringSoon(new Date(now - day).toISOString(), now)).toBe(false);
    expect(isDraftExpired(new Date(now - day).toISOString(), now)).toBe(true);
    expect(isDraftExpired(new Date(now + day).toISOString(), now)).toBe(false);
  });
});
