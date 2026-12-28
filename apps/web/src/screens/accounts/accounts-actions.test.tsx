import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDeleteIdempotent,
  apiPostIdempotent,
  apiPutIdempotent,
  setCsrfToken,
} from '../../lib/api-client';
import { endSession, fetchSession } from '../../lib/auth-api';
import {
  IDEMPOTENCY_KEY_PATTERN,
  accountsGetCount,
  archivedId,
  cashId,
  makeAccount,
  mockDeleteIdempotentRejected,
  mockDeleteIdempotentResolved,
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

beforeEach(() => {
  resetAccountApiMocks();
  vi.mocked(fetchSession).mockReset();
  vi.mocked(fetchSession).mockResolvedValue(sessionFixture);
  vi.mocked(endSession).mockReset();
  setCsrfToken(null);
  window.history.replaceState(null, '', '/');
});

describe('Archive and unarchive', () => {
  it('refuses archive at a non-zero balance (409 ACCOUNT_NOT_EMPTY), focuses Cancel, and Escape returns focus', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    mockPostIdempotentRejected(
      new ApiError({
        status: 409,
        code: 'ACCOUNT_NOT_EMPTY',
        message: 'The account still has a balance.',
        requestId: 'req-arch',
      }),
    );
    renderAccountsScreen();
    const trigger = await screen.findByRole('button', { name: 'Archive for Cash wallet' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: 'Archive Cash wallet?' });
    expect(within(dialog).getByText(/can only be archived when its balance is zero/i)).toBeInTheDocument();
    expect(within(dialog).getByText('LKR 125,000.50')).toBeInTheDocument();
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive account' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This account can only be archived when its balance is zero. Adjust or move the remaining balance first.',
    );
    expect(alert).toHaveTextContent('Reference: req-arch');
    expect(apiPostIdempotent).toHaveBeenCalledWith(
      `/accounts/${cashId}/archive`,
      undefined,
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    expect(screen.getByRole('dialog', { name: 'Archive Cash wallet?' })).toBeInTheDocument();
    expect(screen.queryByText(/Account archived:/)).not.toBeInTheDocument();
    expect(accountsGetCount()).toBe(1);

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('archives with an Idempotency-Key, shows a notice and refetches the list into the archived section', async () => {
    let accounts = sampleAccounts();
    stubListApi(() => ({ items: accounts }));
    const archivedCash: Account = { ...(accounts[0] as Account), status: 'ARCHIVED' };
    mockPostIdempotentResolved(archivedCash);
    renderAccountsScreen();

    fireEvent.click(await screen.findByRole('button', { name: 'Archive for Cash wallet' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive Cash wallet?' });
    accounts = accounts.map((account) => (account.id === cashId ? archivedCash : account));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive account' }));

    await waitFor(() => expect(apiPostIdempotent).toHaveBeenCalledTimes(1));
    expect(apiPostIdempotent).toHaveBeenCalledWith(
      `/accounts/${cashId}/archive`,
      undefined,
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    expect(await screen.findByText('Account archived: Cash wallet.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(accountsGetCount()).toBe(2));

    const archivedSection = await screen.findByRole('region', {
      name: /Archived accounts \(2\)/,
    });
    expect(
      within(archivedSection).getByRole('article', { name: 'Cash wallet' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Archive for Cash wallet' }),
    ).not.toBeInTheDocument();
  });

  it('shows the Retry-After message when archive is rate limited', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    mockPostIdempotentRejected(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        retryAfterSeconds: 10,
        requestId: 'req-arch-429',
      }),
    );
    renderAccountsScreen();

    fireEvent.click(await screen.findByRole('button', { name: 'Archive for Cash wallet' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive Cash wallet?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive account' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 10 seconds.');
    expect(alert).toHaveTextContent('Reference: req-arch-429');
    expect(screen.getByRole('dialog', { name: 'Archive Cash wallet?' })).toBeInTheDocument();
  });

  it('unarchives an archived account via POST /unarchive and refetches', async () => {
    let accounts = sampleAccounts();
    stubListApi(() => ({ items: accounts }));
    const activeWallet = makeAccount({
      id: archivedId,
      name: 'Old e-wallet',
      type: 'EWALLET',
      currency: 'LKR',
      balance: '0.00',
    });
    mockPostIdempotentResolved(activeWallet);
    renderAccountsScreen();

    fireEvent.click(await screen.findByRole('button', { name: 'Unarchive for Old e-wallet' }));
    const dialog = await screen.findByRole('dialog', { name: 'Unarchive Old e-wallet?' });
    expect(within(dialog).getByText(/become active again/i)).toBeInTheDocument();
    accounts = accounts.map((account) => (account.id === archivedId ? activeWallet : account));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unarchive account' }));

    await waitFor(() => expect(apiPostIdempotent).toHaveBeenCalledTimes(1));
    expect(apiPostIdempotent).toHaveBeenCalledWith(
      `/accounts/${archivedId}/unarchive`,
      undefined,
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    expect(await screen.findByText('Account unarchived: Old e-wallet.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(accountsGetCount()).toBe(2));
  });
});

describe('Delete account', () => {
  it('refuses delete for posted accounts and surfaces RESOURCE_IN_USE copy', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    mockDeleteIdempotentRejected(
      new ApiError({
        status: 409,
        code: 'ACCOUNT_NOT_EMPTY',
        message: 'The account has postings.',
        requestId: 'req-del',
      }),
    );
    renderAccountsScreen();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete for Cash wallet' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Cash wallet?' });
    expect(
      within(dialog).getByText(/Only accounts that have never had any postings/i),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete account' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This account has postings, so it cannot be deleted. You can archive it instead.',
    );
    expect(alert).toHaveTextContent('Reference: req-del');
    expect(apiDeleteIdempotent).toHaveBeenCalledWith(
      `/accounts/${cashId}`,
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    expect(screen.getByRole('dialog', { name: 'Delete Cash wallet?' })).toBeInTheDocument();

    mockDeleteIdempotentRejected(
      new ApiError({
        status: 409,
        code: 'RESOURCE_IN_USE',
        message: 'The account is in use.',
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete account' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'This account is still in use and cannot be deleted.',
      ),
    );
    expect(accountsGetCount()).toBe(1);
  });

  it('deletes a never-posted account with 204, clears a selected detail and refetches', async () => {
    let accounts = sampleAccounts();
    stubListApi(() => ({ items: accounts }));
    mockDeleteIdempotentResolved();
    renderAccountsScreen(`/accounts?id=${cashId}`);
    await screen.findByRole('heading', { level: 2, name: 'Account details: Cash wallet' });

    fireEvent.click(screen.getByRole('button', { name: 'Delete for Cash wallet' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Cash wallet?' });
    accounts = accounts.filter((account) => account.id !== cashId);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete account' }));

    await waitFor(() => expect(apiDeleteIdempotent).toHaveBeenCalledTimes(1));
    expect(apiDeleteIdempotent).toHaveBeenCalledWith(
      `/accounts/${cashId}`,
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    expect(await screen.findByText('Account deleted: Cash wallet.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Account details: Cash wallet' }),
      ).not.toBeInTheDocument(),
    );
    expect(window.location.hash).toBe('#/accounts');
    await waitFor(() => expect(accountsGetCount()).toBe(2));
    expect(screen.queryByRole('article', { name: 'Cash wallet' })).not.toBeInTheDocument();
  });
});

describe('Remove opening balance', () => {
  it('sends openingBalance: null via PUT and refetches after confirmation', async () => {
    const accounts = sampleAccounts();
    stubListApi(() => ({ items: accounts }));
    mockPutIdempotentResolved(accounts[0] as Account);
    renderAccountsScreen(`/accounts?id=${cashId}`);
    await screen.findByRole('heading', { level: 2, name: 'Account details: Cash wallet' });

    fireEvent.click(screen.getByRole('button', { name: 'Remove opening balance' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Remove opening balance for Cash wallet?',
    });
    expect(
      within(dialog).getByText(/reverses the current opening balance and leaves none/i),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove opening balance' }));

    await waitFor(() => expect(apiPutIdempotent).toHaveBeenCalledTimes(1));
    expect(apiPutIdempotent).toHaveBeenCalledWith(
      `/accounts/${cashId}/opening-balance`,
      { openingBalance: null },
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    expect(await screen.findByText('Opening balance removed for Cash wallet.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(accountsGetCount()).toBe(2));
  });

  it('surfaces ACCOUNT_ARCHIVED when removing an opening balance from an archived account', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    mockPutIdempotentRejected(
      new ApiError({
        status: 409,
        code: 'ACCOUNT_ARCHIVED',
        message: 'The account is archived.',
        requestId: 'req-ob-409',
      }),
    );
    renderAccountsScreen(`/accounts?id=${cashId}`);
    await screen.findByRole('heading', { level: 2, name: 'Account details: Cash wallet' });

    fireEvent.click(screen.getByRole('button', { name: 'Remove opening balance' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Remove opening balance for Cash wallet?',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove opening balance' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This account is archived. Unarchive it before changing its opening balance.',
    );
    expect(alert).toHaveTextContent('Reference: req-ob-409');
    expect(screen.getByRole('dialog', { name: 'Remove opening balance for Cash wallet?' })).toBeInTheDocument();
    expect(accountsGetCount()).toBe(1);
  });
});
