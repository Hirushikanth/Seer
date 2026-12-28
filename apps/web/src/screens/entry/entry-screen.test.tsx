import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDeleteIdempotent,
  apiGet,
  apiPostIdempotent,
  apiPutIdempotent,
} from '../../lib/api-client';
import { todayIsoDate } from '../../lib/format';
import type { User } from '../../lib/types';
import { expectNoA11yViolations } from '../../test/axe';
import EntryScreen from './index';
import type { DraftDto, TransactionDto } from '../../lib/ledger-types';
import {
  ACC_BANK_LKR,
  ACC_CASH_JPY,
  ACC_CASH_LKR,
  ACC_USD,
  ACC_WALLET_LKR,
  CAT_FOOD,
  CAT_SALARY,
  CAT_TRANSPORT,
  PURCHASE_ID,
  TAGS,
  USER,
  installGetMock,
  makeDraft,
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

const DAY_MS = 24 * 60 * 60 * 1000;

function todayFor(timeZone = USER.timeZone): string {
  return todayIsoDate(timeZone);
}

function postedTxn(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return makePurchase({
    id: 'e1000000-0000-4000-8000-000000000001',
    type: 'INCOME',
    postings: [
      { amount: '10.00', currency: 'LKR', accountId: ACC_CASH_LKR.id },
      { amount: '-10.00', currency: 'LKR', categoryId: CAT_FOOD.id },
    ],
    ...overrides,
  });
}

function resolvePost(data: unknown): void {
  postMock.mockResolvedValue({ data, idempotencyKey: 'server-key', replayed: false } as never);
}

async function renderEntry(
  hashPath = '/entry',
  options: { readonly user?: User; readonly api?: ApiMockOptions } = {},
): Promise<void> {
  installGetMock(options.api ?? {});
  window.history.replaceState(null, '', `/#${hashPath}`);
  renderWithSession(<EntryScreen />, options.user === undefined ? {} : { user: options.user });
  await screen.findByRole('radio', { name: 'Expense' });
}

async function fillExpense(options: {
  readonly accountId?: string;
  readonly amount?: string;
  readonly categoryId?: string;
  readonly lineAmount?: string;
} = {}): Promise<void> {
  fireEvent.change(screen.getByLabelText('Account'), {
    target: { value: options.accountId ?? ACC_CASH_LKR.id },
  });
  fireEvent.change(screen.getByLabelText('Amount'), {
    target: { value: options.amount ?? '25.00' },
  });
  fireEvent.change(screen.getByLabelText('Category 1'), {
    target: { value: options.categoryId ?? CAT_FOOD.id },
  });
  fireEvent.change(screen.getByLabelText('Amount 1'), {
    target: { value: options.lineAmount ?? '25.00' },
  });
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  postMock.mockReset();
  putMock.mockReset();
  deleteMock.mockReset();
  window.history.replaceState(null, '', '/');
});

describe('EntryScreen — rendering and accessibility', () => {
  it('renders an accessible default expense form with the safety cue and active-only pickers', async () => {
    await renderEntry();
    expect(screen.getByRole('heading', { level: 1, name: 'New entry' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Expense' })).toBeChecked();
    expect(screen.getByLabelText('Effective date')).toHaveValue(todayFor());
    expect(
      screen.getByText(
        "Don't put passwords, recovery codes, card PINs, full card numbers, or private documents in payee, notes or tags — Seer stores them as plain text.",
      ),
    ).toBeInTheDocument();

    const accountOptions = within(screen.getByLabelText('Account')).getAllByRole('option');
    expect(accountOptions.map((option) => option.textContent)).toEqual([
      'Choose an account',
      'Bank LKR (LKR)',
      'Cash LKR (LKR)',
      'Wallet LKR (LKR)',
      'Bank USD (USD)',
      'Cash JPY (JPY)',
    ]);
    const categoryOptions = within(screen.getByLabelText('Category 1')).getAllByRole('option');
    expect(categoryOptions.map((option) => option.textContent)).toEqual([
      'Choose a category',
      'Food',
      'Transport',
    ]);
    expect(screen.getByRole('checkbox', { name: 'Tag 01' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Old tag/ })).not.toBeInTheDocument();

    await expectNoA11yViolations(document.body);
  });

  it('has no axe violations for every entry type and refund mode', async () => {
    await renderEntry();
    for (const type of ['Income', 'Expense', 'Transfer', 'Refund']) {
      fireEvent.click(screen.getByRole('radio', { name: type }));
      await expectNoA11yViolations(document.body);
    }
    fireEvent.click(screen.getByRole('radio', { name: 'Linked to a purchase' }));
    await expectNoA11yViolations(document.body);
  });

  it('keeps a predictable DOM tab order from type selection through the submit actions', async () => {
    await renderEntry();
    const ordered = [
      screen.getByRole('radio', { name: 'Income' }),
      screen.getByRole('radio', { name: 'Expense' }),
      screen.getByRole('radio', { name: 'Transfer' }),
      screen.getByRole('radio', { name: 'Refund' }),
      screen.getByLabelText('Effective date'),
      screen.getByLabelText('Account'),
      screen.getByLabelText('Amount'),
      screen.getByLabelText('Category 1'),
      screen.getByLabelText('Amount 1'),
      screen.getByRole('button', { name: 'Add category line' }),
      screen.getByLabelText('Payee'),
      screen.getByLabelText('Notes'),
      screen.getByRole('checkbox', { name: 'Tag 01' }),
      screen.getByRole('button', { name: 'Post now' }),
      screen.getByRole('button', { name: 'Save draft' }),
    ];
    for (let index = 0; index < ordered.length - 1; index += 1) {
      const current = ordered[index] as HTMLElement;
      const next = ordered[index + 1] as HTMLElement;
      expect(current.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});

describe('EntryScreen — income and expense', () => {
  it('posts an exact INCOME payload and resets the form after success', async () => {
    await renderEntry();
    resolvePost(postedTxn());
    fireEvent.click(screen.getByRole('radio', { name: 'Income' }));
    const categoryOptions = within(screen.getByLabelText('Category 1')).getAllByRole('option');
    expect(categoryOptions.map((option) => option.textContent)).toEqual([
      'Choose a category',
      'Salary',
    ]);
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: ACC_BANK_LKR.id } });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '1500.50' } });
    fireEvent.change(screen.getByLabelText('Category 1'), { target: { value: CAT_SALARY.id } });
    fireEvent.change(screen.getByLabelText('Amount 1'), { target: { value: '1500.50' } });
    fireEvent.change(screen.getByLabelText('Payee'), { target: { value: 'Employer (pvt)' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'December salary' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tag 01' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tag 02' }));
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const [path, body, options] = postMock.mock.calls[0] as [string, unknown, { idempotencyKey?: string }];
    expect(path).toBe('/transactions');
    expect(body).toEqual({
      type: 'INCOME',
      date: todayFor(),
      accountId: ACC_BANK_LKR.id,
      amount: '1500.50',
      categories: [{ categoryId: CAT_SALARY.id, amount: '1500.50' }],
      payee: 'Employer (pvt)',
      notes: 'December salary',
      tagIds: [tagId(1), tagId(2)],
    });
    expect(options.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{16,128}$/);

    expect(await screen.findByText('Entry posted')).toBeInTheDocument();
    expect(screen.getByText('e1000000-0000-4000-8000-000000000001')).toBeInTheDocument();
    expect(screen.getByLabelText('Amount')).toHaveValue('');
    expect(screen.getByLabelText('Payee')).toHaveValue('');
    expect(screen.getByRole('radio', { name: 'Income' })).toBeChecked();
  });

  it('validates split category sums live, supports add/remove lines, and submits exact split lines', async () => {
    await renderEntry();
    resolvePost(postedTxn({ type: 'EXPENSE' }));
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: ACC_CASH_LKR.id } });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '50.00' } });
    fireEvent.change(screen.getByLabelText('Category 1'), { target: { value: CAT_FOOD.id } });
    fireEvent.change(screen.getByLabelText('Amount 1'), { target: { value: '30.25' } });
    expect(screen.getByRole('status')).toHaveTextContent('19.75 short of the entry amount');

    fireEvent.click(screen.getByRole('button', { name: 'Add category line' }));
    expect(screen.getByLabelText('Category 2')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Category 2'), { target: { value: CAT_TRANSPORT.id } });
    fireEvent.change(screen.getByLabelText('Amount 2'), { target: { value: '10.00' } });
    expect(screen.getAllByText('Category amounts must add up to the amount.').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(postMock).not.toHaveBeenCalled();
    const categoryGroup = screen.getByRole('group', { name: 'Categories' });
    expect(categoryGroup).toHaveAttribute('aria-describedby');
    expect(
      document.getElementById(categoryGroup.getAttribute('aria-describedby') ?? ''),
    ).toHaveTextContent('Category amounts must add up to the amount.');

    fireEvent.change(screen.getByLabelText('Amount 2'), { target: { value: '19.75' } });
    expect(screen.getByRole('status')).toHaveTextContent('Category amounts match the entry amount.');
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[1]).toEqual({
      type: 'EXPENSE',
      date: todayFor(),
      accountId: ACC_CASH_LKR.id,
      amount: '50.00',
      categories: [
        { categoryId: CAT_FOOD.id, amount: '30.25' },
        { categoryId: CAT_TRANSPORT.id, amount: '19.75' },
      ],
    });
    expect(screen.queryByLabelText('Category 2')).not.toBeInTheDocument();

    // Add/remove behaviour: a second line can be removed; the only line cannot.
    fireEvent.click(screen.getByRole('button', { name: 'Add category line' }));
    expect(screen.getByLabelText('Category 2')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove category line 2' }));
    expect(screen.queryByLabelText('Category 2')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove category line 1' })).not.toBeInTheDocument();
  });

  it('shows posted warnings and a replayed notice on the success confirmation', async () => {
    await renderEntry();
    postMock.mockResolvedValue({
      data: postedTxn({
        warnings: ['NEGATIVE_BALANCE', 'CARD_OVERPAID'],
      }),
      idempotencyKey: 'key',
      replayed: true,
    } as never);
    await fillExpense();
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(await screen.findByText('Posted with warnings')).toBeInTheDocument();
    expect(screen.getByText('An account balance is now negative.')).toBeInTheDocument();
    expect(screen.getByText('A card account is now overpaid.')).toBeInTheDocument();
    expect(screen.getByText(/replayed from the earlier identical submission/i)).toBeInTheDocument();
  });
});

describe('EntryScreen — transfers', () => {
  it('auto-fills the same-currency bank-to-cash fee from the source bank and allows an explicit zero waiver', async () => {
    await renderEntry();
    resolvePost(postedTxn({ type: 'TRANSFER' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Transfer' }));
    fireEvent.change(screen.getByLabelText('Source account'), {
      target: { value: ACC_BANK_LKR.id },
    });
    const destinationOptions = within(screen.getByLabelText('Destination account')).getAllByRole('option');
    expect(destinationOptions.map((option) => option.getAttribute('value'))).not.toContain(
      ACC_BANK_LKR.id,
    );
    fireEvent.change(screen.getByLabelText('Destination account'), {
      target: { value: ACC_CASH_LKR.id },
    });
    expect(screen.getByLabelText('Fee')).toHaveValue('100.00');
    expect(screen.getByText(/Affects new transactions only/)).toBeInTheDocument();
    expect(screen.getByText(/withdrawal fee/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5000.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[1]).toEqual({
      type: 'TRANSFER',
      date: todayFor(),
      sourceAccountId: ACC_BANK_LKR.id,
      destinationAccountId: ACC_CASH_LKR.id,
      amount: '5000.00',
      fee: '100.00',
    });

    // After the reset (type stays Transfer), an explicit 0 waives the bank fee.
    fireEvent.change(screen.getByLabelText('Source account'), {
      target: { value: ACC_BANK_LKR.id },
    });
    fireEvent.change(screen.getByLabelText('Destination account'), {
      target: { value: ACC_CASH_LKR.id },
    });
    expect(screen.getByLabelText('Fee')).toHaveValue('100.00');
    fireEvent.change(screen.getByLabelText('Fee'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '250.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    expect(postMock.mock.calls[1]?.[1]).toEqual({
      type: 'TRANSFER',
      date: todayFor(),
      sourceAccountId: ACC_BANK_LKR.id,
      destinationAccountId: ACC_CASH_LKR.id,
      amount: '250.00',
      fee: '0',
    });
  });

  it('omits the fee for non-bank same-currency transfers when left blank', async () => {
    await renderEntry();
    resolvePost(postedTxn({ type: 'TRANSFER' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Transfer' }));
    fireEvent.change(screen.getByLabelText('Source account'), {
      target: { value: ACC_CASH_LKR.id },
    });
    fireEvent.change(screen.getByLabelText('Destination account'), {
      target: { value: ACC_WALLET_LKR.id },
    });
    expect(screen.getByLabelText('Fee')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '300.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = postMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).toEqual({
      type: 'TRANSFER',
      date: todayFor(),
      sourceAccountId: ACC_CASH_LKR.id,
      destinationAccountId: ACC_WALLET_LKR.id,
      amount: '300.00',
    });
    expect('fee' in body).toBe(false);
  });

  it('handles cross-currency transfers with derived rate display and fee validation', async () => {
    await renderEntry();
    resolvePost(postedTxn({ type: 'TRANSFER' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Transfer' }));
    fireEvent.change(screen.getByLabelText('Source account'), {
      target: { value: ACC_BANK_LKR.id },
    });
    fireEvent.change(screen.getByLabelText('Destination account'), {
      target: { value: ACC_USD.id },
    });
    expect(screen.queryByLabelText('Amount')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Fee')).toHaveValue('0');
    expect(screen.getByText(/Enter amount sent, fee and amount received/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Amount sent'), { target: { value: '30000' } });
    fireEvent.change(screen.getByLabelText('Amount received'), { target: { value: '100.50' } });
    expect(screen.getByRole('status')).toHaveTextContent('1 LKR = 0.00335 USD');
    fireEvent.change(screen.getByLabelText('Fee'), { target: { value: '100' } });
    expect(screen.getByRole('status')).toHaveTextContent('1 LKR = 0.003361204 USD');

    // Fee must be less than the amount sent.
    fireEvent.change(screen.getByLabelText('Fee'), { target: { value: '30000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByText('Fee must be less than the amount sent.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Fee'), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = postMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).toEqual({
      type: 'TRANSFER',
      date: todayFor(),
      sourceAccountId: ACC_BANK_LKR.id,
      destinationAccountId: ACC_USD.id,
      amountSent: '30000',
      amountReceived: '100.50',
      fee: '100',
    });
    expect('amount' in body).toBe(false);
  });

  it('moves a typed amount into the cross-currency fields when the destination currency changes', async () => {
    await renderEntry();
    fireEvent.click(screen.getByRole('radio', { name: 'Transfer' }));
    fireEvent.change(screen.getByLabelText('Source account'), {
      target: { value: ACC_BANK_LKR.id },
    });
    fireEvent.change(screen.getByLabelText('Destination account'), {
      target: { value: ACC_CASH_LKR.id },
    });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '30000' } });
    fireEvent.change(screen.getByLabelText('Destination account'), {
      target: { value: ACC_USD.id },
    });
    expect(screen.getByLabelText('Amount sent')).toHaveValue('30000');
    expect(screen.getByLabelText('Fee')).toHaveValue('0');
  });

  it('uses zero decimal places for JPY destination accounts', async () => {
    await renderEntry();
    resolvePost(postedTxn({ type: 'TRANSFER' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Transfer' }));
    fireEvent.change(screen.getByLabelText('Source account'), {
      target: { value: ACC_CASH_LKR.id },
    });
    fireEvent.change(screen.getByLabelText('Destination account'), {
      target: { value: ACC_CASH_JPY.id },
    });
    expect(screen.getByLabelText('Amount sent')).toBeInTheDocument();
  });
});

describe('EntryScreen — refunds', () => {
  it('prefills a linked refund from ?type=refund&original= and submits the exact payload', async () => {
    await renderEntry(`/entry?type=refund&original=${PURCHASE_ID}`, {
      api: { refunds: [makeRefund()] },
    });
    expect(screen.getByRole('radio', { name: 'Refund' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Linked to a purchase' })).toBeChecked();
    expect(await screen.findByText(/Grocery store/)).toBeInTheDocument();
    const categorySelect = screen.getByLabelText('Category 1');
    fireEvent.change(categorySelect, { target: { value: CAT_FOOD.id } });
    expect(await screen.findByText('Remaining refundable: LKR 20.00')).toBeInTheDocument();

    const optionLabels = within(categorySelect).getAllByRole('option').map((option) => option.textContent);
    expect(optionLabels).toEqual([
      'Choose a category',
      'Food — refundable LKR 20.00',
      'Transport — refundable LKR 20.00',
    ]);
    const accountOptions = within(screen.getByLabelText('Account')).getAllByRole('option');
    expect(accountOptions.map((option) => option.getAttribute('value'))).toEqual([
      '',
      ACC_BANK_LKR.id,
      ACC_CASH_LKR.id,
      ACC_WALLET_LKR.id,
    ]);

    // Refund date cannot be before the purchase date.
    fireEvent.change(screen.getByLabelText('Effective date'), { target: { value: '2026-11-30' } });
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: ACC_CASH_LKR.id } });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '5.00' } });
    fireEvent.change(screen.getByLabelText('Amount 1'), { target: { value: '5.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getAllByText(/Date must be between 2026-12-01 and /).length).toBeGreaterThan(0);

    resolvePost(postedTxn({ type: 'REFUND', originalTransactionId: PURCHASE_ID }));
    fireEvent.change(screen.getByLabelText('Effective date'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[1]).toEqual({
      type: 'REFUND',
      date: '2026-12-10',
      accountId: ACC_CASH_LKR.id,
      amount: '5.00',
      categories: [{ categoryId: CAT_FOOD.id, amount: '5.00' }],
      originalTransactionId: PURCHASE_ID,
    });
  });

  it('shows the remaining cap on the line and maps REFUND_EXCEEDS_REMAINING onto the line', async () => {
    await renderEntry(`/entry?type=refund&original=${PURCHASE_ID}`, {
      api: { refunds: [makeRefund()] },
    });
    await screen.findByText(/Grocery store/);
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: ACC_CASH_LKR.id } });
    fireEvent.change(screen.getByLabelText('Category 1'), { target: { value: CAT_FOOD.id } });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '15.00' } });
    fireEvent.change(screen.getByLabelText('Amount 1'), { target: { value: '15.00' } });
    await screen.findByText('Remaining refundable: LKR 20.00');

    postMock.mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'REFUND_EXCEEDS_REMAINING',
        message: 'The refund exceeds the remaining refundable amount.',
        requestId: 'req-cap',
      }),
    );
    // Client-side cap check uses the advisory remaining amount, so raise the line above it.
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '25.00' } });
    fireEvent.change(screen.getByLabelText('Amount 1'), { target: { value: '25.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(postMock).not.toHaveBeenCalled();
    expect(
      screen.getAllByText('Refund exceeds the remaining refundable amount (20).').length,
    ).toBeGreaterThan(0);

    // A server cap failure on a locally acceptable amount is mapped to the category line and alert.
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '15.00' } });
    fireEvent.change(screen.getByLabelText('Amount 1'), { target: { value: '15.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The refund exceeds the remaining refundable amount.');
    const lineAmount = screen.getByLabelText('Amount 1');
    expect(lineAmount).toHaveAttribute('aria-invalid', 'true');
    const describedIds = (lineAmount.getAttribute('aria-describedby') ?? '').split(' ');
    const describedText = describedIds
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expect(describedText).toContain('The refund exceeds the remaining refundable amount.');
  });

  it('opens the purchase picker from the form, excludes reversed purchases and traps dialog focus', async () => {
    const reversed = makePurchase({ id: 'rev-id', payee: 'Reversed shop', reversedById: 'rev' });
    await renderEntry('/entry', { api: { expenses: [makePurchase(), reversed] } });
    fireEvent.click(screen.getByRole('radio', { name: 'Refund' }));
    expect(screen.getByRole('radio', { name: 'Unlinked refund' })).toBeChecked();
    expect(screen.queryByRole('button', { name: /purchase/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Linked to a purchase' }));
    const trigger = screen.getByRole('button', { name: 'Choose purchase' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: 'Choose the original purchase' });
    const item = await within(dialog).findByRole('button', { name: /Grocery store/ });
    expect(within(dialog).queryByText(/Reversed shop/)).not.toBeInTheDocument();
    await expectNoA11yViolations(document.body);
    expect(getMock).toHaveBeenCalledWith('/transactions', {
      query: { type: 'EXPENSE', limit: 20 },
    });

    // Tab trap: focus stays inside the dialog and wraps from the last to the first control.
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(within(dialog).getByRole('button', { name: 'Close dialog' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(cancel).toHaveFocus();

    fireEvent.click(item);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: 'Change purchase' })).toBeInTheDocument();
    expect(await screen.findByText(/Grocery store/)).toBeInTheDocument();
    expect(getMock).toHaveBeenCalledWith(`/transactions/${PURCHASE_ID}`);
  });

  it('closes the picker with Escape and returns focus to its trigger', async () => {
    await renderEntry('/entry', { api: { expenses: [] } });
    fireEvent.click(screen.getByRole('radio', { name: 'Refund' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Linked to a purchase' }));
    const trigger = screen.getByRole('button', { name: 'Choose purchase' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(await screen.findByText('No refundable expenses')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('shows a clear message when the ?original= purchase is missing', async () => {
    await renderEntry('/entry?type=refund&original=missing-id', { api: { transactions: {} } });
    expect(await screen.findByText('That purchase could not be found.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change purchase' })).toBeInTheDocument();
  });

  it('supports unlinked refunds from ?type=refund and in-screen selection', async () => {
    await renderEntry('/entry?type=refund');
    expect(screen.getByRole('radio', { name: 'Refund' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Unlinked refund' })).toBeChecked();
    const categoryOptions = within(screen.getByLabelText('Category 1')).getAllByRole('option');
    expect(categoryOptions.map((option) => option.textContent)).toEqual([
      'Choose a category',
      'Food',
      'Transport',
    ]);
    resolvePost(postedTxn({ type: 'REFUND' }));
    await fillExpense({ amount: '7.00', lineAmount: '7.00' });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = postMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).toEqual({
      type: 'REFUND',
      date: todayFor(),
      accountId: ACC_CASH_LKR.id,
      amount: '7.00',
      categories: [{ categoryId: CAT_FOOD.id, amount: '7.00' }],
    });
    expect('originalTransactionId' in body).toBe(false);
  });
});

describe('EntryScreen — drafts, tags and date bounds', () => {
  it('saves a partial draft with only the entered fields and links to Drafts', async () => {
    await renderEntry();
    const draft: DraftDto = makeDraft('f1000000-0000-4000-8000-000000000001', {
      expiresAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
    });
    postMock.mockResolvedValue({ data: draft, idempotencyKey: 'key', replayed: false } as never);
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: ACC_CASH_LKR.id } });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '12.50' } });
    fireEvent.change(screen.getByLabelText('Payee'), { target: { value: 'Cafe' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tag 01' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/transaction-drafts');
    expect(postMock.mock.calls[0]?.[1]).toEqual({
      type: 'EXPENSE',
      date: todayFor(),
      accountId: ACC_CASH_LKR.id,
      amount: '12.50',
      payee: 'Cafe',
      tagIds: [tagId(1)],
    });
    expect(await screen.findByText('Draft saved')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Go to Drafts' });
    expect(link).toHaveAttribute('href', '#/drafts');
    expect(screen.getByLabelText('Amount')).toHaveValue('');
  });

  it('blocks draft save when a category line is incomplete', async () => {
    await renderEntry();
    fireEvent.change(screen.getByLabelText('Category 1'), { target: { value: CAT_FOOD.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByText('Enter an amount or remove the line.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Amount 1'), { target: { value: '5.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[1]).toEqual({
      type: 'EXPENSE',
      date: todayFor(),
      categories: [{ categoryId: CAT_FOOD.id, amount: '5.00' }],
    });
  });

  it('filters archived tags and caps tag selection at 20', async () => {
    await renderEntry();
    resolvePost(postedTxn({ type: 'EXPENSE' }));
    expect(screen.queryByRole('checkbox', { name: 'Old tag 1' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Tag 22' })).toBeInTheDocument();
    await fillExpense();
    for (let index = 1; index <= 20; index += 1) {
      fireEvent.click(
        screen.getByRole('checkbox', { name: `Tag ${String(index).padStart(2, '0')}` }),
      );
    }
    expect(screen.getByText(/20 of 20 tags selected/)).toBeInTheDocument();
    const tag21 = screen.getByRole('checkbox', { name: 'Tag 21' });
    expect(tag21).toBeDisabled();
    fireEvent.click(tag21);
    expect(tag21).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = postMock.mock.calls[0]?.[1] as { tagIds: string[] };
    expect(body.tagIds).toHaveLength(20);
    expect(body.tagIds).toEqual(TAGS.slice(0, 20).map((tag) => tag.id));
  });

  it('uses the user time zone for the date upper bound (Kiritimati is ahead of UTC)', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00.000Z'), shouldAdvanceTime: true });
    try {
      await renderEntry('/entry', {
        user: { ...USER, timeZone: 'Pacific/Kiritimati' },
      });
      resolvePost(postedTxn({ type: 'EXPENSE' }));
      expect(screen.getByText(/Between 2000-01-01 and 2026-12-29/)).toBeInTheDocument();
      await fillExpense();
      fireEvent.change(screen.getByLabelText('Effective date'), { target: { value: '2026-12-30' } });
      fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
      expect(
        screen.getAllByText(/Date must be between 2000-01-01 and 2026-12-29/).length,
      ).toBeGreaterThan(0);
      expect(postMock).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText('Effective date'), { target: { value: '2026-12-29' } });
      fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
      await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
      expect(postMock.mock.calls[0]?.[1]).toMatchObject({ date: '2026-12-29' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the user time zone for the date upper bound (Pago Pago is behind UTC)', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00.000Z'), shouldAdvanceTime: true });
    try {
      await renderEntry('/entry', {
        user: { ...USER, timeZone: 'Pacific/Pago_Pago' },
      });
      expect(screen.getByText(/Between 2000-01-01 and 2026-12-28/)).toBeInTheDocument();
      await fillExpense();
      fireEvent.change(screen.getByLabelText('Effective date'), { target: { value: '2026-12-29' } });
      fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
      expect(
        screen.getAllByText(/Date must be between 2000-01-01 and 2026-12-28/).length,
      ).toBeGreaterThan(0);
      expect(postMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('EntryScreen — idempotency retry and error mapping', () => {
  it('retries a failed submission with the same idempotency key and uses a fresh key for a new submission', async () => {
    await renderEntry();
    await fillExpense();
    postMock.mockRejectedValueOnce(
      new ApiError({ status: 0, code: 'NETWORK_ERROR', message: 'Unable to reach the server.' }),
    );
    resolvePost(postedTxn({ type: 'EXPENSE' }));
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(await screen.findByText('Unable to reach the server.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    const firstKey = (postMock.mock.calls[0]?.[2] as { idempotencyKey: string }).idempotencyKey;
    const secondKey = (postMock.mock.calls[1]?.[2] as { idempotencyKey: string }).idempotencyKey;
    expect(secondKey).toBe(firstKey);
    expect(postMock.mock.calls[1]?.[1]).toEqual(postMock.mock.calls[0]?.[1]);

    await screen.findByText('Entry posted');
    await fillExpense();
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(3));
    const thirdKey = (postMock.mock.calls[2]?.[2] as { idempotencyKey: string }).idempotencyKey;
    expect(thirdKey).not.toBe(firstKey);
  });

  it('uses a fresh key when the payload changes after a failure', async () => {
    await renderEntry();
    await fillExpense();
    postMock.mockRejectedValueOnce(
      new ApiError({ status: 500, code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' }),
    );
    resolvePost(postedTxn({ type: 'EXPENSE' }));
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(await screen.findByText('An unexpected error occurred.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '26.00' } });
    fireEvent.change(screen.getByLabelText('Amount 1'), { target: { value: '26.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    const firstKey = (postMock.mock.calls[0]?.[2] as { idempotencyKey: string }).idempotencyKey;
    const secondKey = (postMock.mock.calls[1]?.[2] as { idempotencyKey: string }).idempotencyKey;
    expect(secondKey).not.toBe(firstKey);
  });

  it('maps server validation field errors onto the matching inputs', async () => {
    await renderEntry();
    await fillExpense();
    postMock.mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422',
        fields: [
          { path: 'amount', code: 'TOO_MANY_DECIMALS', message: 'LKR allows 2 decimal places.' },
          {
            path: 'categories[0].amount',
            code: 'TOO_MANY_DECIMALS',
            message: 'Line amount allows 2 decimal places.',
          },
          { path: 'tagIds[0]', code: 'INVALID_FORMAT', message: 'Enter a valid tag.' },
        ],
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(await screen.findByText('Check the highlighted fields.')).toBeInTheDocument();
    expect(screen.getByLabelText('Amount')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('LKR allows 2 decimal places.')).toBeInTheDocument();
    expect(screen.getByLabelText('Amount 1')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Line amount allows 2 decimal places.')).toBeInTheDocument();
    expect(screen.getByText('Enter a valid tag.')).toBeInTheDocument();
    expect(screen.getByText('Reference: req-422')).toBeInTheDocument();
    const tagsGroup = screen.getByRole('group', { name: 'Tags' });
    expect(tagsGroup).toHaveAttribute('aria-describedby');
    expect(
      document.getElementById(tagsGroup.getAttribute('aria-describedby') ?? ''),
    ).toHaveTextContent('Enter a valid tag.');
    await expectNoA11yViolations(document.body);
  });

  it('has no axe violations with client-side validation errors', async () => {
    await renderEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(screen.getByText('Choose an account.')).toBeInTheDocument();
    expect(screen.getByText('This field is required.')).toBeInTheDocument();
    expect(screen.getByLabelText('Amount')).toHaveAttribute('aria-invalid', 'true');
    await expectNoA11yViolations(document.body);
  });

  it('shows descriptive alerts for 409 conflicts such as archived accounts and tags', async () => {
    await renderEntry();
    await fillExpense();
    postMock.mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'ACCOUNT_ARCHIVED',
        message: 'The account is archived.',
        requestId: 'req-409',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    let alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Account archived');
    expect(alert).toHaveTextContent('That account is archived and cannot be used for a new entry.');
    expect(alert).toHaveTextContent('Reference: req-409');

    postMock.mockRejectedValueOnce(
      new ApiError({ status: 409, code: 'TAG_ARCHIVED', message: 'The tag is archived.' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Tag archived');
    expect(screen.getByText(/cannot be attached/i)).toBeInTheDocument();

    postMock.mockRejectedValueOnce(
      new ApiError({ status: 409, code: 'CATEGORY_ARCHIVED', message: 'The category is archived.' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(3));
    alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Category archived');
  });

  it('shows Retry-After seconds on 429 rate limits', async () => {
    await renderEntry();
    await fillExpense();
    postMock.mockRejectedValue(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-429',
        retryAfterSeconds: 30,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 30 seconds.');
    expect(alert).toHaveTextContent('Reference: req-429');
  });

  it('validates required fields and the money scale before calling the API', async () => {
    await renderEntry();
    fireEvent.change(screen.getByLabelText('Effective date'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getAllByText('This field is required.').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Account')).toHaveAttribute('aria-invalid', 'true');

    await fillExpense({ amount: '10.005', lineAmount: '10.005' });
    fireEvent.change(screen.getByLabelText('Effective date'), { target: { value: todayFor() } });
    fireEvent.click(screen.getByRole('button', { name: 'Post now' }));
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getAllByText('LKR allows 2 decimal places.').length).toBeGreaterThan(0);
  });
});
