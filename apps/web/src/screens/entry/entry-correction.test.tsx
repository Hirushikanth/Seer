import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiDeleteIdempotent, apiGet, apiPostIdempotent, apiPutIdempotent } from '../../lib/api-client';
import { expectNoA11yViolations } from '../../test/axe';
import EntryScreen from './index';
import type { CorrectionResultDto, TransactionDto } from '../../lib/ledger-types';
import {
  ACC_BANK_LKR,
  ACC_CASH_LKR,
  CAT_FOOD,
  CAT_TRANSPORT,
  PURCHASE_ID,
  REFUND_ID,
  installGetMock,
  makePurchase,
  makeRefund,
  renderWithSession,
  tagId,
  type ApiMockOptions,
} from './test-support';

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPostIdempotent: vi.fn(),
    apiPutIdempotent: vi.fn(),
    apiDeleteIdempotent: vi.fn(),
  };
});

const postMock = vi.mocked(apiPostIdempotent);
const putMock = vi.mocked(apiPutIdempotent);
const deleteMock = vi.mocked(apiDeleteIdempotent);
const getMock = vi.mocked(apiGet);

const CORRECTION_ID = 'e2000000-0000-4000-8000-000000000001';
const TRANSFER_ID = 'e2000000-0000-4000-8000-000000000002';
const CROSS_ID = 'e2000000-0000-4000-8000-000000000003';
const ARCHIVED_TAG = tagId(90);

function correctionExpense(): TransactionDto {
  return makePurchase({
    id: CORRECTION_ID,
    type: 'EXPENSE',
    date: '2026-12-10',
    postings: [
      { amount: '-50.00', currency: 'LKR', accountId: ACC_CASH_LKR.id },
      { amount: '30.25', currency: 'LKR', categoryId: CAT_FOOD.id },
      { amount: '19.75', currency: 'LKR', categoryId: CAT_TRANSPORT.id },
    ],
    payee: 'Corner shop',
    notes: 'Lunch and bus',
    tagIds: [tagId(1), ARCHIVED_TAG],
  });
}

function correctionTransfer(): TransactionDto {
  return makePurchase({
    id: TRANSFER_ID,
    type: 'TRANSFER',
    date: '2026-12-12',
    postings: [
      { amount: '-5100.00', currency: 'LKR', accountId: ACC_BANK_LKR.id },
      { amount: '5000.00', currency: 'LKR', accountId: ACC_CASH_LKR.id },
      { amount: '100.00', currency: 'LKR', categoryId: CAT_FOOD.id },
    ],
    payee: 'ATM',
    notes: null,
    tagIds: [],
  });
}

function correctionCrossTransfer(): TransactionDto {
  return makePurchase({
    id: CROSS_ID,
    type: 'TRANSFER',
    date: '2026-12-13',
    fx: { rate: '0.003361204', rateDate: '2026-12-13', source: 'MANUAL' },
    postings: [
      { amount: '-30000', currency: 'LKR', accountId: ACC_BANK_LKR.id },
      { amount: '100', currency: 'LKR', categoryId: CAT_FOOD.id },
      { amount: '29900', currency: 'LKR', system: 'FX_CLEARING' },
      { amount: '-100.50', currency: 'USD', system: 'FX_CLEARING' },
      { amount: '100.50', currency: 'USD', accountId: 'a1000000-0000-4000-8000-000000000004' },
    ],
    payee: null,
    notes: 'Wire',
    tagIds: [],
  });
}

function correctionResult(): CorrectionResultDto {
  return {
    correctionId: 'corr-1',
    reversal: makePurchase({ id: 'rev-1', type: 'REVERSAL' }),
    replacement: makePurchase({
      id: 'rep-1',
      type: 'EXPENSE',
      warnings: ['NEGATIVE_BALANCE'],
    }),
  };
}

async function renderCorrection(
  id: string,
  api: ApiMockOptions = {},
): Promise<void> {
  installGetMock(api);
  window.history.replaceState(null, '', `/#/entry?correct=${id}`);
  renderWithSession(<EntryScreen />);
  await screen.findByRole('button', { name: 'Post correction' });
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  postMock.mockReset();
  putMock.mockReset();
  deleteMock.mockReset();
  window.history.replaceState(null, '', '/');
});

describe('EntryScreen — correction mode', () => {
  it('prefills every field from ?correct=, posts the CorrectionRequest and shows reversal and replacement IDs', async () => {
    await renderCorrection(CORRECTION_ID, {
      transactions: { [CORRECTION_ID]: correctionExpense() },
    });
    expect(
      screen.getByText(
        `Correcting transaction ${CORRECTION_ID} — this reverses and replaces it atomically`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Stop correcting' })).toHaveAttribute('href', '#/entry');
    expect(getMock).toHaveBeenCalledWith(`/transactions/${CORRECTION_ID}`);

    const expenseRadio = screen.getByRole('radio', { name: 'Expense' });
    expect(expenseRadio).toBeChecked();
    expect(expenseRadio).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Income' })).toBeDisabled();
    expect(screen.getByText(/The type stays Expense/)).toBeInTheDocument();

    expect(screen.getByLabelText('Effective date')).toHaveValue('2026-12-10');
    expect(screen.getByLabelText('Account')).toHaveValue(ACC_CASH_LKR.id);
    expect(screen.getByLabelText('Amount')).toHaveValue('50.00');
    expect(screen.getByLabelText('Category 1')).toHaveValue(CAT_FOOD.id);
    expect(screen.getByLabelText('Amount 1')).toHaveValue('30.25');
    expect(screen.getByLabelText('Category 2')).toHaveValue(CAT_TRANSPORT.id);
    expect(screen.getByLabelText('Amount 2')).toHaveValue('19.75');
    expect(screen.getByLabelText('Payee')).toHaveValue('Corner shop');
    expect(screen.getByLabelText('Notes')).toHaveValue('Lunch and bus');
    expect(screen.getByRole('checkbox', { name: 'Tag 01' })).toBeChecked();
    const archivedTag = screen.getByRole('checkbox', { name: 'Old tag 1 (archived)' });
    expect(archivedTag).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Old tag 2 (archived)' })).not.toBeInTheDocument();
    await expectNoA11yViolations(document.body);

    // Remove the archived tag that came from the original and change fields.
    fireEvent.click(archivedTag);
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '55.00' } });
    fireEvent.change(screen.getByLabelText('Amount 2'), { target: { value: '24.75' } });
    fireEvent.change(screen.getByLabelText('Payee'), { target: { value: 'Corner shop 2' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Updated notes' } });

    postMock.mockResolvedValue({
      data: correctionResult(),
      idempotencyKey: 'key',
      replayed: false,
    } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Post correction' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe(`/transactions/${CORRECTION_ID}/correct`);
    expect(postMock.mock.calls[0]?.[1]).toEqual({
      replacement: {
        type: 'EXPENSE',
        date: '2026-12-10',
        accountId: ACC_CASH_LKR.id,
        amount: '55.00',
        categories: [
          { categoryId: CAT_FOOD.id, amount: '30.25' },
          { categoryId: CAT_TRANSPORT.id, amount: '24.75' },
        ],
        payee: 'Corner shop 2',
        notes: 'Updated notes',
        tagIds: [tagId(1)],
      },
    });
    expect(
      (postMock.mock.calls[0]?.[2] as { idempotencyKey: string }).idempotencyKey,
    ).toMatch(/^[A-Za-z0-9_-]{16,128}$/);

    expect(await screen.findByText('Transaction corrected')).toBeInTheDocument();
    expect(screen.getByText('corr-1')).toBeInTheDocument();
    expect(screen.getByText('rev-1')).toBeInTheDocument();
    expect(screen.getByText('rep-1')).toBeInTheDocument();
    expect(screen.getByText('An account balance is now negative.')).toBeInTheDocument();
    await expectNoA11yViolations(document.body);

    fireEvent.click(screen.getByRole('link', { name: 'Start a new entry' }));
    await waitFor(() => expect(window.location.hash).toBe('#/entry'));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Expense' })).toBeEnabled());
    expect(screen.queryByText(/Correcting transaction/)).not.toBeInTheDocument();
  });

  it('maps replacement.* validation field errors onto the form inputs', async () => {
    await renderCorrection(CORRECTION_ID, {
      transactions: { [CORRECTION_ID]: correctionExpense() },
    });
    postMock.mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-correction',
        fields: [
          {
            path: 'replacement.amount',
            code: 'TOO_MANY_DECIMALS',
            message: 'LKR allows 2 decimal places.',
          },
          {
            path: 'replacement.categories[1].amount',
            code: 'AMOUNT_MISMATCH',
            message: 'Line must add up.',
          },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Post correction' }));
    expect(await screen.findByText('Check the highlighted fields.')).toBeInTheDocument();
    expect(screen.getByLabelText('Amount')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('LKR allows 2 decimal places.')).toBeInTheDocument();
    expect(screen.getByLabelText('Amount 2')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Line must add up.')).toBeInTheDocument();
    expect(screen.queryByText('Transaction corrected')).not.toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('surfaces a LINKED_REFUNDS_EXIST conflict as an alert', async () => {
    await renderCorrection(CORRECTION_ID, {
      transactions: { [CORRECTION_ID]: correctionExpense() },
    });
    postMock.mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'LINKED_REFUNDS_EXIST',
        message: 'Linked refunds exist.',
        requestId: 'req-linked',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Post correction' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Linked refunds exist');
    expect(alert).toHaveTextContent('Reverse the linked refunds first.');
    expect(alert).toHaveTextContent('Reference: req-linked');
  });

  it('prefills and corrects a same-currency transfer with its explicit fee', async () => {
    await renderCorrection(TRANSFER_ID, {
      transactions: { [TRANSFER_ID]: correctionTransfer() },
    });
    expect(screen.getByRole('radio', { name: 'Transfer' })).toBeChecked();
    expect(screen.getByLabelText('Source account')).toHaveValue(ACC_BANK_LKR.id);
    expect(screen.getByLabelText('Destination account')).toHaveValue(ACC_CASH_LKR.id);
    expect(screen.getByLabelText('Amount')).toHaveValue('5000.00');
    expect(screen.getByLabelText('Fee')).toHaveValue('100.00');
    await expectNoA11yViolations(document.body);

    postMock.mockResolvedValue({
      data: correctionResult(),
      idempotencyKey: 'key',
      replayed: false,
    } as never);
    fireEvent.change(screen.getByLabelText('Fee'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post correction' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[1]).toEqual({
      replacement: {
        type: 'TRANSFER',
        date: '2026-12-12',
        sourceAccountId: ACC_BANK_LKR.id,
        destinationAccountId: ACC_CASH_LKR.id,
        amount: '5000.00',
        fee: '0',
        payee: 'ATM',
      },
    });
  });

  it('prefills and corrects a cross-currency transfer using postings and fx', async () => {
    await renderCorrection(CROSS_ID, {
      transactions: { [CROSS_ID]: correctionCrossTransfer() },
    });
    expect(screen.getByLabelText('Amount sent')).toHaveValue('30000');
    expect(screen.getByLabelText('Amount received')).toHaveValue('100.50');
    expect(screen.getByLabelText('Fee')).toHaveValue('100');
    expect(screen.getByText('Derived rate: 1 LKR = 0.003361204 USD')).toBeInTheDocument();
    await expectNoA11yViolations(document.body);

    postMock.mockResolvedValue({
      data: correctionResult(),
      idempotencyKey: 'key',
      replayed: false,
    } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Post correction' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[1]).toEqual({
      replacement: {
        type: 'TRANSFER',
        date: '2026-12-13',
        sourceAccountId: ACC_BANK_LKR.id,
        destinationAccountId: 'a1000000-0000-4000-8000-000000000004',
        amountSent: '30000',
        amountReceived: '100.50',
        fee: '100',
        notes: 'Wire',
      },
    });
  });

  it('prefills a linked refund and excludes the refund being corrected from the remaining cap', async () => {
    const refund = makeRefund({ id: REFUND_ID, date: '2026-12-05' });
    await renderCorrection(REFUND_ID, {
      transactions: { [REFUND_ID]: refund },
      refunds: [refund],
    });
    expect(await screen.findByText('Remaining refundable: LKR 30.00')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Refund' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Linked to a purchase' })).toBeChecked();
    expect(screen.getByLabelText('Category 1')).toHaveValue(CAT_FOOD.id);
    expect(screen.getByLabelText('Amount 1')).toHaveValue('10.00');
    expect(screen.getByLabelText('Account')).toHaveValue(ACC_CASH_LKR.id);
    expect(await screen.findByText(/Grocery store/)).toBeInTheDocument();

    postMock.mockResolvedValue({
      data: correctionResult(),
      idempotencyKey: 'key',
      replayed: false,
    } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Post correction' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[1]).toEqual({
      replacement: {
        type: 'REFUND',
        date: '2026-12-05',
        accountId: ACC_CASH_LKR.id,
        amount: '10.00',
        categories: [{ categoryId: CAT_FOOD.id, amount: '10.00' }],
        originalTransactionId: PURCHASE_ID,
        payee: 'Grocery store',
      },
    });
  });

  it('shows a retryable error when the transaction to correct cannot be loaded', async () => {
    installGetMock({ transactions: {} });
    window.history.replaceState(null, '', '/#/entry?correct=missing-id');
    renderWithSession(<EntryScreen />);
    expect(
      await screen.findByText('Could not load the transaction to correct'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'New entry' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Start a new entry' })).toHaveAttribute('href', '#/entry');
  });

  it('explains that reversals and opening balances cannot be corrected', async () => {
    const reversal = makePurchase({ id: 'reversal-id', type: 'REVERSAL' });
    installGetMock({ transactions: { 'reversal-id': reversal } });
    window.history.replaceState(null, '', '/#/entry?correct=reversal-id');
    renderWithSession(<EntryScreen />);
    expect(await screen.findByText('Not correctable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Post correction' })).not.toBeInTheDocument();
  });
});
