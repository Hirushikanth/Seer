import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiPatchIdempotent,
  apiPostIdempotent,
  apiPutIdempotent,
  setCsrfToken,
} from '../../lib/api-client';
import { endSession, fetchSession } from '../../lib/auth-api';
import { todayIsoDate } from '../../lib/format';
import { expectNoA11yViolations } from '../../test/axe';
import {
  IDEMPOTENCY_KEY_PATTERN,
  accountsGetCount,
  bankId,
  cardId,
  cashId,
  makeAccount,
  mockPatchRejected,
  mockPatchResolved,
  mockPostIdempotentRejected,
  mockPostIdempotentResolved,
  mockPutIdempotentRejected,
  mockPutIdempotentResolved,
  renderAccountsScreen,
  resetAccountApiMocks,
  sampleAccounts,
  sessionFixture,
  stubListApi,
} from './accounts-test-helpers';
import type { Account } from '../../lib/ledger-types';

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPatchIdempotent: vi.fn(),
    apiPostIdempotent: vi.fn(),
    apiPutIdempotent: vi.fn(),
    apiDeleteIdempotent: vi.fn(),
  };
});

vi.mock('../../lib/auth-api', () => ({
  signUp: vi.fn(),
  signIn: vi.fn(),
  recoverAccount: vi.fn(),
  fetchSession: vi.fn(),
  endSession: vi.fn(),
}));

const today = todayIsoDate('Asia/Colombo');
const earlierDateThisYear = `${today.slice(0, 4)}-01-01`;

beforeEach(() => {
  resetAccountApiMocks();
  vi.mocked(fetchSession).mockReset();
  vi.mocked(fetchSession).mockResolvedValue(sessionFixture);
  vi.mocked(endSession).mockReset();
  setCsrfToken(null);
  window.history.replaceState(null, '', '/');
});

async function openCreateDialog(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Add account' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add account' });
  await waitFor(() => expect(within(dialog).getByLabelText('Name')).toHaveFocus());
  return dialog;
}

async function openEditDialog(accountName: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: `Edit for ${accountName}` }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit account' });
  await waitFor(() => expect(within(dialog).getByLabelText('Name')).toHaveFocus());
  return dialog;
}

describe('Creating an account', () => {
  it('creates a bank account with an opening balance, sending the exact payload and refetching', async () => {
    let accounts: Account[] = [];
    stubListApi(() => ({ items: accounts }));
    const created = makeAccount({
      id: '55555555-5555-4555-8555-555555555555',
      name: 'Travel wallet',
      type: 'BANK',
      currency: 'USD',
      description: 'Trip savings',
      balance: '-20.00',
      withdrawalFee: '15.50',
    });
    mockPostIdempotentResolved(created);
    renderAccountsScreen();
    await screen.findByRole('heading', { name: 'No accounts yet' });

    const dialog = await openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Travel wallet' },
    });
    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'BANK' } });
    fireEvent.change(within(dialog).getByLabelText('Currency'), { target: { value: 'USD' } });
    fireEvent.change(within(dialog).getByLabelText('Description (optional)'), {
      target: { value: 'Trip savings' },
    });
    fireEvent.change(within(dialog).getByLabelText('Withdrawal fee (optional)'), {
      target: { value: '15.50' },
    });
    fireEvent.change(within(dialog).getByLabelText('Opening balance amount'), {
      target: { value: '-20.00' },
    });

    // Negative opening balances are allowed but carry a visible warning cue.
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Negative opening balance');
    expect(
      within(dialog).getByRole('alert'),
    ).toHaveTextContent('This account will show a negative balance warning.');
    expect(within(dialog).getByLabelText('Opening balance date')).toHaveValue(today);

    accounts = [created];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));

    await waitFor(() => expect(apiPostIdempotent).toHaveBeenCalledTimes(1));
    const expectedBody = {
      name: 'Travel wallet',
      type: 'BANK',
      currency: 'USD',
      description: 'Trip savings',
      withdrawalFee: '15.50',
      openingBalance: { date: today, amount: '-20.00' },
    };
    expect(apiPostIdempotent).toHaveBeenCalledWith(
      '/accounts',
      expectedBody,
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    // No type-inapplicable or empty optional fields leak into the payload.
    const sentBody = vi.mocked(apiPostIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(sentBody).sort()).toEqual([
      'currency',
      'description',
      'name',
      'openingBalance',
      'type',
      'withdrawalFee',
    ]);
    expect(sentBody).not.toHaveProperty('creditLimit');
    expect(sentBody).not.toHaveProperty('dueDay');
    expect(sentBody['openingBalance']).not.toHaveProperty('amountOwed');

    expect(await screen.findByText('Account created: Travel wallet.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const newCard = await screen.findByRole('article', { name: 'Travel wallet' });
    expect(within(newCard).getByText('USD -20.00')).toBeInTheDocument();
    await waitFor(() => expect(accountsGetCount()).toBe(2));
  });

  it('creates a card account with credit limit, due day and amountOwed (number dueDay, positive card balance)', async () => {
    let accounts: Account[] = [];
    stubListApi(() => ({ items: accounts }));
    const created = makeAccount({
      id: '66666666-6666-4666-8666-666666666666',
      name: 'Visa card',
      type: 'CARD',
      currency: 'LKR',
      balance: '-1200.50',
      card: {
        amountOwed: '1200.50',
        creditLimit: '5000.00',
        availableCredit: '3799.50',
        dueDay: 31,
        nextDueDate: '2026-12-31',
      },
    });
    mockPostIdempotentResolved(created);
    renderAccountsScreen();
    await screen.findByRole('heading', { name: 'No accounts yet' });

    const dialog = await openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Visa card' } });
    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'CARD' } });
    fireEvent.change(within(dialog).getByLabelText('Credit limit (optional)'), {
      target: { value: '5000' },
    });
    fireEvent.change(within(dialog).getByLabelText('Due day (optional)'), {
      target: { value: '31' },
    });
    // Cards label the opening balance field "Amount owed" and use amountOwed, not amount.
    expect(within(dialog).queryByLabelText('Opening balance amount')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Withdrawal fee (optional)')).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Amount owed'), {
      target: { value: '1200.50' },
    });

    accounts = [created];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));

    await waitFor(() => expect(apiPostIdempotent).toHaveBeenCalledTimes(1));
    const expectedBody = {
      name: 'Visa card',
      type: 'CARD',
      currency: 'LKR',
      creditLimit: '5000',
      dueDay: 31,
      openingBalance: { date: today, amountOwed: '1200.50' },
    };
    expect(apiPostIdempotent).toHaveBeenCalledWith(
      '/accounts',
      expectedBody,
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    const sentBody = vi.mocked(apiPostIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(sentBody).not.toHaveProperty('withdrawalFee');
    expect(sentBody).not.toHaveProperty('description');
    expect(sentBody['openingBalance']).not.toHaveProperty('amount');
    expect(await screen.findByRole('article', { name: 'Visa card' })).toBeInTheDocument();
  });

  it('omits a zero non-card opening balance and explains that zero creates nothing', async () => {
    stubListApi(() => ({ items: [] }));
    const created = makeAccount({
      id: '77777777-7777-4777-8777-777777777777',
      name: 'Zero cash',
      type: 'CASH',
      currency: 'LKR',
      balance: '0.00',
    });
    mockPostIdempotentResolved(created);
    renderAccountsScreen();
    await screen.findByRole('heading', { name: 'No accounts yet' });

    const dialog = await openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Zero cash' } });
    fireEvent.change(within(dialog).getByLabelText('Opening balance amount'), {
      target: { value: '0' },
    });
    expect(
      within(dialog).getByText('Zero amount: no opening transaction will be created.'),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));

    await waitFor(() => expect(apiPostIdempotent).toHaveBeenCalledTimes(1));
    expect(apiPostIdempotent).toHaveBeenCalledWith(
      '/accounts',
      { name: 'Zero cash', type: 'CASH', currency: 'LKR' },
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
  });

  it('blocks a zero card amount owed with a client-side error and does not call the API', async () => {
    stubListApi(() => ({ items: [] }));
    renderAccountsScreen();
    await screen.findByRole('heading', { name: 'No accounts yet' });

    const dialog = await openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Zero card' } });
    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'CARD' } });
    fireEvent.change(within(dialog).getByLabelText('Amount owed'), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));

    expect(await within(dialog).findByText('Amount must be greater than zero.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Amount owed')).toHaveAttribute('aria-invalid', 'true');
    expect(apiPostIdempotent).not.toHaveBeenCalled();
  });

  it('validates a blank name and a blank withdrawal fee advisory without calling the API', async () => {
    stubListApi(() => ({ items: [] }));
    renderAccountsScreen();
    await screen.findByRole('heading', { name: 'No accounts yet' });

    const dialog = await openCreateDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));
    expect(await within(dialog).findByText('This field is required.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Bad fee' } });
    fireEvent.change(within(dialog).getByLabelText('Type'), { target: { value: 'BANK' } });
    fireEvent.change(within(dialog).getByLabelText('Withdrawal fee (optional)'), {
      target: { value: '-1' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));
    expect(await within(dialog).findByText('Amount must not be negative.')).toBeInTheDocument();
    expect(apiPostIdempotent).not.toHaveBeenCalled();
  });

  it('maps server field errors back onto the inputs', async () => {
    stubListApi(() => ({ items: [] }));
    mockPostIdempotentRejected(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422',
        fields: [
          { path: 'name', code: 'INVALID_LENGTH', message: 'Must be 1–100 characters.' },
          {
            path: 'openingBalance.amount',
            code: 'TOO_MANY_DECIMALS',
            message: 'LKR allows 2 decimal places.',
          },
          {
            path: 'openingBalance.date',
            code: 'TOO_LATE',
            message: `Date must be on or before ${today}.`,
          },
        ],
      }),
    );
    renderAccountsScreen();
    await screen.findByRole('heading', { name: 'No accounts yet' });

    const dialog = await openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'My wallet' } });
    fireEvent.change(within(dialog).getByLabelText('Opening balance amount'), {
      target: { value: '10.00' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));

    expect(await within(dialog).findByText('Must be 1–100 characters.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByText('LKR allows 2 decimal places.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Opening balance amount')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(within(dialog).getByText(`Date must be on or before ${today}.`)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Opening balance date')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByRole('dialog', { name: 'Add account' })).toBeInTheDocument();
    expect(accountsGetCount()).toBe(1);
  });

  it('surfaces a 409 NAME_TAKEN conflict in an Alert and keeps the dialog open', async () => {
    stubListApi(() => ({ items: [] }));
    mockPostIdempotentRejected(
      new ApiError({
        status: 409,
        code: 'NAME_TAKEN',
        message: 'The name is already taken.',
        requestId: 'req-409',
      }),
    );
    renderAccountsScreen();
    await screen.findByRole('heading', { name: 'No accounts yet' });

    const dialog = await openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Cash wallet' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('You already have an account with that name.');
    expect(alert).toHaveTextContent('Reference: req-409');
    expect(dialog).toBeInTheDocument();
    expect(accountsGetCount()).toBe(1);
  });

  it('surfaces a 429 rate limit with the Retry-After message', async () => {
    stubListApi(() => ({ items: [] }));
    mockPostIdempotentRejected(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        retryAfterSeconds: 45,
        requestId: 'req-429',
      }),
    );
    renderAccountsScreen();
    await screen.findByRole('heading', { name: 'No accounts yet' });

    const dialog = await openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Cash wallet' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create account' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 45 seconds.');
    expect(alert).toHaveTextContent('Reference: req-429');
    expect(screen.getByRole('dialog', { name: 'Add account' })).toBeInTheDocument();
  });

  it('has no axe violations, focuses Name first, traps Tab and closes on Escape returning focus', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    renderAccountsScreen();
    await screen.findByRole('article', { name: 'Cash wallet' });

    const trigger = screen.getByRole('button', { name: 'Add account' });
    trigger.focus();
    const dialog = await openCreateDialog();
    await expectNoA11yViolations(document.body);

    const closeButton = within(dialog).getByRole('button', { name: 'Close dialog' });
    const submitButton = within(dialog).getByRole('button', { name: 'Create account' });
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    expect(
      focusable.map(
        (element) =>
          element.getAttribute('aria-label') ??
          element.getAttribute('name') ??
          element.textContent?.trim() ??
          '',
      ),
    ).toEqual([
      'Close dialog',
      'name',
      'type',
      'currency',
      'description',
      'openingDate',
      'openingAmount',
      'Cancel',
      'Create account',
    ]);

    // Tab from the last control wraps to the first; Shift+Tab from the first wraps to the last.
    submitButton.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(closeButton).toHaveFocus();
    closeButton.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(submitButton).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

describe('Editing an account', () => {
  it('PATCHes only editable bank fields (no type or currency) with an Idempotency-Key and refetches', async () => {
    let accounts = sampleAccounts();
    stubListApi(() => ({ items: accounts }));
    const updated = makeAccount({
      id: bankId,
      name: 'Main bank',
      type: 'BANK',
      currency: 'USD',
      description: 'Salary account',
      balance: '-250.00',
      withdrawalFee: '30.00',
      warnings: ['NEGATIVE_BALANCE'],
    });
    mockPatchResolved(updated);
    renderAccountsScreen();
    await screen.findByRole('article', { name: 'Bank account' });

    const dialog = await openEditDialog('Bank account');
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'Type and currency can’t be changed after creation: Bank · USD.',
    );
    expect(within(dialog).queryByLabelText('Type')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Currency')).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Bank account');
    expect(within(dialog).getByLabelText('Withdrawal fee (optional)')).toHaveValue('25.00');

    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Main bank' } });
    fireEvent.change(within(dialog).getByLabelText('Description (optional)'), {
      target: { value: 'Salary account' },
    });
    fireEvent.change(within(dialog).getByLabelText('Withdrawal fee (optional)'), {
      target: { value: '30.00' },
    });

    accounts = accounts.map((account) => (account.id === bankId ? updated : account));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(apiPatchIdempotent).toHaveBeenCalledTimes(1));
    expect(apiPatchIdempotent).toHaveBeenCalledWith(
      `/accounts/${bankId}`,
      { name: 'Main bank', description: 'Salary account', withdrawalFee: '30.00' },
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN),
      }),
    );
    const patchBody = vi.mocked(apiPatchIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(patchBody).not.toHaveProperty('type');
    expect(patchBody).not.toHaveProperty('currency');
    expect(patchBody).not.toHaveProperty('creditLimit');
    expect(patchBody).not.toHaveProperty('dueDay');

    expect(await screen.findByText('Account updated: Main bank.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByRole('article', { name: 'Main bank' })).toBeInTheDocument();
    await waitFor(() => expect(accountsGetCount()).toBe(2));
  });

  it('clears optional card fields and description with explicit nulls in the PATCH payload', async () => {
    let accounts = sampleAccounts();
    stubListApi(() => ({ items: accounts }));
    const updated = makeAccount({
      id: cardId,
      name: 'Visa card',
      type: 'CARD',
      currency: 'LKR',
      balance: '-6000.00',
      card: {
        amountOwed: '6000.00',
        creditLimit: null,
        availableCredit: null,
        dueDay: null,
        nextDueDate: null,
      },
    });
    mockPatchResolved(updated);
    renderAccountsScreen();
    await screen.findByRole('article', { name: 'Visa card' });

    const dialog = await openEditDialog('Visa card');
    expect(within(dialog).getByLabelText('Credit limit (optional)')).toHaveValue('10000.00');
    expect(within(dialog).getByLabelText('Due day (optional)')).toHaveValue('31');

    fireEvent.change(within(dialog).getByLabelText('Credit limit (optional)'), {
      target: { value: '' },
    });
    fireEvent.change(within(dialog).getByLabelText('Due day (optional)'), { target: { value: '' } });

    accounts = accounts.map((account) => (account.id === cardId ? updated : account));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(apiPatchIdempotent).toHaveBeenCalledTimes(1));
    expect(apiPatchIdempotent).toHaveBeenCalledWith(
      `/accounts/${cardId}`,
      { name: 'Visa card', description: null, creditLimit: null, dueDay: null },
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN),
      }),
    );
    expect(await screen.findByText('Account updated: Visa card.')).toBeInTheDocument();
    await waitFor(() => expect(accountsGetCount()).toBe(2));
  });

  it('maps server validation errors onto edit fields and keeps the dialog open', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    mockPatchRejected(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-edit-422',
        fields: [{ path: 'name', code: 'INVALID_LENGTH', message: 'Must be 1–100 characters.' }],
      }),
    );
    renderAccountsScreen();
    await screen.findByRole('article', { name: 'Cash wallet' });

    const dialog = await openEditDialog('Cash wallet');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Renamed' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    expect(await within(dialog).findByText('Must be 1–100 characters.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('dialog', { name: 'Edit account' })).toBeInTheDocument();
    expect(accountsGetCount()).toBe(1);
  });
});

describe('Opening balance dialog', () => {
  it('sets a non-card opening balance with a signed amount via PUT and refetches', async () => {
    let accounts = sampleAccounts();
    stubListApi(() => ({ items: accounts }));
    const updatedCash = { ...(accounts[0] as Account), balance: '-50.00' };
    mockPutIdempotentResolved(updatedCash);
    renderAccountsScreen(`/accounts?id=${cashId}`);
    await screen.findByRole('heading', { level: 2, name: 'Account details: Cash wallet' });

    fireEvent.click(screen.getByRole('button', { name: 'Set or correct opening balance' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Opening balance for Cash wallet',
    });
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Opening balance amount')).toHaveFocus(),
    );
    expect(
      within(dialog).getByText(
        /old opening balance is reversed and the new one is posted together/i,
      ),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(/Entering 0 creates no opening balance/i),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Opening balance date')).toHaveValue(today);

    fireEvent.change(within(dialog).getByLabelText('Opening balance date'), {
      target: { value: earlierDateThisYear },
    });
    fireEvent.change(within(dialog).getByLabelText('Opening balance amount'), {
      target: { value: '-50.00' },
    });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Negative opening balance');

    accounts = accounts.map((account) => (account.id === cashId ? updatedCash : account));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save opening balance' }));

    await waitFor(() => expect(apiPutIdempotent).toHaveBeenCalledTimes(1));
    expect(apiPutIdempotent).toHaveBeenCalledWith(
      `/accounts/${cashId}/opening-balance`,
      { openingBalance: { date: earlierDateThisYear, amount: '-50.00' } },
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    const sentBody = vi.mocked(apiPutIdempotent).mock.calls[0]?.[1] as {
      openingBalance: Record<string, unknown>;
    };
    expect(sentBody.openingBalance).not.toHaveProperty('amountOwed');

    expect(await screen.findByText('Opening balance updated for Cash wallet.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(accountsGetCount()).toBe(2));
  });

  it('sends amountOwed for card accounts and explains the card rules', async () => {
    const accounts = sampleAccounts();
    stubListApi(() => ({ items: accounts }));
    mockPutIdempotentResolved(accounts.find((account) => account.id === cardId) as Account);
    renderAccountsScreen(`/accounts?id=${cardId}`);
    await screen.findByRole('heading', { level: 2, name: 'Account details: Visa card' });

    fireEvent.click(screen.getByRole('button', { name: 'Set or correct opening balance' }));
    const dialog = await screen.findByRole('dialog', { name: 'Opening balance for Visa card' });
    await waitFor(() => expect(within(dialog).getByLabelText('Amount owed')).toHaveFocus());
    expect(within(dialog).queryByLabelText('Opening balance amount')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Saving 0 is not allowed for cards/i)).toBeInTheDocument();
    expect(
      within(dialog).getByText(/use Remove opening balance on the account details/i),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Opening balance date')).toHaveValue(today);

    fireEvent.change(within(dialog).getByLabelText('Amount owed'), {
      target: { value: '250.00' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save opening balance' }));

    await waitFor(() => expect(apiPutIdempotent).toHaveBeenCalledTimes(1));
    expect(apiPutIdempotent).toHaveBeenCalledWith(
      `/accounts/${cardId}/opening-balance`,
      { openingBalance: { date: today, amountOwed: '250.00' } },
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    const sentBody = vi.mocked(apiPutIdempotent).mock.calls[0]?.[1] as {
      openingBalance: Record<string, unknown>;
    };
    expect(sentBody.openingBalance).not.toHaveProperty('amount');
    expect(await screen.findByText('Opening balance updated for Visa card.')).toBeInTheDocument();
  });

  it('states that zero creates nothing on non-card PUT and sends the typed zero amount', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    mockPutIdempotentResolved(sampleAccounts()[0] as Account);
    renderAccountsScreen(`/accounts?id=${cashId}`);
    await screen.findByRole('heading', { level: 2, name: 'Account details: Cash wallet' });

    fireEvent.click(screen.getByRole('button', { name: 'Set or correct opening balance' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Opening balance for Cash wallet',
    });
    fireEvent.change(within(dialog).getByLabelText('Opening balance amount'), {
      target: { value: '0' },
    });
    expect(
      within(dialog).getByText(
        'Zero amount: saving creates no opening balance (an existing one is removed).',
      ),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Save opening balance' }));
    await waitFor(() => expect(apiPutIdempotent).toHaveBeenCalledTimes(1));
    expect(apiPutIdempotent).toHaveBeenCalledWith(
      `/accounts/${cashId}/opening-balance`,
      { openingBalance: { date: today, amount: '0' } },
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
  });

  it('maps opening-balance server field errors onto the dialog inputs', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    mockPutIdempotentRejected(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-ob-422',
        fields: [
          {
            path: 'openingBalance.amount',
            code: 'TOO_MANY_DECIMALS',
            message: 'LKR allows 2 decimal places.',
          },
          {
            path: 'openingBalance.date',
            code: 'TOO_LATE',
            message: `Date must be on or before ${today}.`,
          },
        ],
      }),
    );
    renderAccountsScreen(`/accounts?id=${cashId}`);
    await screen.findByRole('heading', { level: 2, name: 'Account details: Cash wallet' });

    fireEvent.click(screen.getByRole('button', { name: 'Set or correct opening balance' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Opening balance for Cash wallet',
    });
    fireEvent.change(within(dialog).getByLabelText('Opening balance amount'), {
      target: { value: '10.00' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save opening balance' }));

    expect(await within(dialog).findByText('LKR allows 2 decimal places.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Opening balance amount')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(within(dialog).getByText(`Date must be on or before ${today}.`)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Opening balance date')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByRole('dialog', { name: 'Opening balance for Cash wallet' })).toBeInTheDocument();
  });
});
