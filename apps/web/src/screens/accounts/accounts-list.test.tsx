import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, setCsrfToken } from '../../lib/api-client';
import { endSession, fetchSession } from '../../lib/auth-api';
import { expectNoA11yViolations } from '../../test/axe';
import {
  accountsGetCount,
  archivedId,
  cardId,
  cashId,
  makeAccount,
  renderAccountsScreen,
  resetAccountApiMocks,
  sampleAccounts,
  sessionFixture,
  stubApiGet,
  stubListApi,
  currencyListFixture,
} from './accounts-test-helpers';
import type { Account, AccountList } from '../../lib/ledger-types';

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

describe('Accounts list', () => {
  it('renders active and archived accounts with balances, reporting values, fees and card facts', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    renderAccountsScreen();

    await screen.findByRole('heading', { level: 1, name: 'Accounts' });
    const activeHeading = await screen.findByRole('heading', { name: /Active accounts \(3\)/ });
    expect(activeHeading).toBeInTheDocument();

    // Cash: name, type + currency, description, balance and reporting value.
    const cashCard = screen.getByRole('article', { name: 'Cash wallet' });
    expect(within(cashCard).getByText('Cash · LKR')).toBeInTheDocument();
    expect(within(cashCard).getByText('Everyday cash')).toBeInTheDocument();
    // Same-currency reporting value duplicates the balance, so it is hidden.
    expect(within(cashCard).getAllByText('LKR 125,000.50')).toHaveLength(1);
    expect(within(cashCard).getByText('Current balance')).toBeInTheDocument();
    expect(within(cashCard).queryByText('Reporting value')).not.toBeInTheDocument();
    expect(within(cashCard).getByText('Active')).toBeInTheDocument();

    // Bank: USD balance, LKR reporting value, withdrawal fee and negative-balance warning.
    const bankCard = screen.getByRole('article', { name: 'Bank account' });
    expect(within(bankCard).getByText('Bank · USD')).toBeInTheDocument();
    expect(within(bankCard).getByText('USD -250.00')).toBeInTheDocument();
    expect(within(bankCard).getByText('LKR 75,000.00')).toBeInTheDocument();
    expect(within(bankCard).getByText('Reporting value')).toBeInTheDocument();
    expect(within(bankCard).getByText('Withdrawal fee')).toBeInTheDocument();
    expect(within(bankCard).getByText('USD 25.00')).toBeInTheDocument();
    const negativeAlert = within(bankCard).getByRole('alert');
    expect(negativeAlert).toHaveTextContent('Negative balance');
    expect(negativeAlert).toHaveTextContent('This account has a negative balance.');

    // Card: amount owed, credit limit, available credit, due day and clamped next due date.
    const card = screen.getByRole('article', { name: 'Visa card' });
    expect(within(card).getByText('Card · LKR')).toBeInTheDocument();
    expect(within(card).getByText('Current balance')).toBeInTheDocument();
    expect(within(card).getByText('LKR -6,000.00')).toBeInTheDocument();
    expect(within(card).getByText('Amount owed')).toBeInTheDocument();
    expect(within(card).getByText('LKR 6,000.00')).toBeInTheDocument();
    expect(within(card).getByText('Credit limit')).toBeInTheDocument();
    expect(within(card).getByText('LKR 10,000.00')).toBeInTheDocument();
    expect(within(card).getByText('Available credit')).toBeInTheDocument();
    expect(within(card).getByText('LKR 4,000.00')).toBeInTheDocument();
    expect(within(card).getByText('Due day')).toBeInTheDocument();
    expect(within(card).getByText('31')).toBeInTheDocument();
    expect(within(card).getByText('Next due date')).toBeInTheDocument();
    expect(within(card).getByText('31/12/2026')).toBeInTheDocument();
    expect(within(card).queryByRole('alert')).not.toBeInTheDocument();

    // Archived accounts are visually separated in their own section.
    const archivedSection = screen.getByRole('region', { name: /Archived accounts \(1\)/ });
    const archivedCard = within(archivedSection).getByRole('article', { name: 'Old e-wallet' });
    expect(within(archivedCard).getByText('Archived')).toBeInTheDocument();
    expect(
      within(archivedCard).getByRole('button', { name: 'Unarchive for Old e-wallet' }),
    ).toBeInTheDocument();
    expect(
      within(archivedCard).queryByRole('button', { name: 'Archive for Old e-wallet' }),
    ).not.toBeInTheDocument();
    const activeSection = screen.getByRole('region', { name: /Active accounts/ });
    expect(within(activeSection).queryByText('Old e-wallet')).not.toBeInTheDocument();
  });

  it('renders card warnings and hides optional card fields when they are not set', async () => {
    const cards: Account[] = [
      makeAccount({
        id: 'card-overpaid',
        name: 'Overpaid card',
        type: 'CARD',
        balance: '100.00',
        card: {
          amountOwed: '-100.00',
          creditLimit: '5000.00',
          availableCredit: '5100.00',
          dueDay: null,
          nextDueDate: null,
        },
        warnings: ['CARD_OVERPAID'],
      }),
      makeAccount({
        id: 'card-over-limit',
        name: 'Over limit card',
        type: 'CARD',
        balance: '-6500.00',
        card: {
          amountOwed: '6500.00',
          creditLimit: '5000.00',
          availableCredit: '-1500.00',
          dueDay: 15,
          nextDueDate: '2027-01-15',
        },
        warnings: ['OVER_CREDIT_LIMIT'],
      }),
      makeAccount({
        id: 'card-plain',
        name: 'Simple card',
        type: 'CARD',
        balance: '0.00',
        card: {
          amountOwed: '0.00',
          creditLimit: null,
          availableCredit: null,
          dueDay: null,
          nextDueDate: null,
        },
      }),
    ];
    stubListApi(() => ({ items: cards }));
    renderAccountsScreen();

    const overpaid = await screen.findByRole('article', { name: 'Overpaid card' });
    const overpaidAlert = within(overpaid).getByRole('alert');
    expect(overpaidAlert).toHaveTextContent('Card overpaid');
    expect(overpaidAlert).toHaveTextContent('positive balance');
    expect(within(overpaid).getByText('LKR -100.00')).toBeInTheDocument();
    expect(within(overpaid).getByText('Credit limit')).toBeInTheDocument();
    expect(within(overpaid).getByText('Available credit')).toBeInTheDocument();
    expect(within(overpaid).queryByText('Due day')).not.toBeInTheDocument();
    expect(within(overpaid).queryByText('Next due date')).not.toBeInTheDocument();

    const overLimit = screen.getByRole('article', { name: 'Over limit card' });
    const overLimitAlert = within(overLimit).getByRole('alert');
    expect(overLimitAlert).toHaveTextContent('Over credit limit');
    expect(overLimitAlert).toHaveTextContent('LKR 5,000.00');
    expect(within(overLimit).getByText('LKR -1,500.00')).toBeInTheDocument();
    expect(within(overLimit).getByText('15')).toBeInTheDocument();
    expect(within(overLimit).getByText('15/01/2027')).toBeInTheDocument();

    // No limit and no due day: available credit and the due-day reminder are omitted.
    const plain = screen.getByRole('article', { name: 'Simple card' });
    expect(within(plain).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(plain).getAllByText('LKR 0.00')).toHaveLength(2);
    expect(within(plain).queryByText('Credit limit')).not.toBeInTheDocument();
    expect(within(plain).queryByText('Available credit')).not.toBeInTheDocument();
    expect(within(plain).queryByText('Due day')).not.toBeInTheDocument();
    expect(within(plain).queryByText('Next due date')).not.toBeInTheDocument();
  });

  it('shows the empty state with an add action when there are no accounts', async () => {
    stubListApi(() => ({ items: [] }));
    renderAccountsScreen();

    expect(
      await screen.findByRole('heading', { level: 2, name: 'No accounts yet' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add your first account' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add your first account' }));
    expect(await screen.findByRole('dialog', { name: 'Add account' })).toBeInTheDocument();
  });

  it('shows a loading state while the accounts request is pending', async () => {
    let resolveAccounts!: (value: AccountList) => void;
    const pending = new Promise<AccountList>((resolve) => {
      resolveAccounts = resolve;
    });
    stubApiGet((path) => {
      if (path === '/meta/currencies') return Promise.resolve(currencyListFixture);
      if (path === '/accounts') return pending;
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });
    renderAccountsScreen();

    expect(await screen.findByText('Loading accounts…')).toBeInTheDocument();
    await act(async () => {
      resolveAccounts({ items: [] });
    });
    expect(await screen.findByRole('heading', { name: 'No accounts yet' })).toBeInTheDocument();
  });

  it('shows an error state with retry and refetches when retried', async () => {
    let failFirst = true;
    stubApiGet((path) => {
      if (path === '/meta/currencies') return Promise.resolve(currencyListFixture);
      if (path === '/accounts') {
        if (failFirst) {
          failFirst = false;
          return Promise.reject(
            new ApiError({
              status: 500,
              code: 'INTERNAL_ERROR',
              message: 'An unexpected error occurred.',
              requestId: 'req-list',
            }),
          );
        }
        return Promise.resolve({ items: sampleAccounts() });
      }
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });
    renderAccountsScreen();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load accounts');
    expect(alert).toHaveTextContent('An unexpected error occurred.');
    expect(alert).toHaveTextContent('Reference: req-list');
    expect(accountsGetCount()).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('article', { name: 'Cash wallet' })).toBeInTheDocument();
    await waitFor(() => expect(accountsGetCount()).toBe(2));
  });

  it('renders the Retry-After message when the list request is rate limited', async () => {
    stubApiGet((path) => {
      if (path === '/meta/currencies') return Promise.resolve(currencyListFixture);
      if (path === '/accounts') {
        return Promise.reject(
          new ApiError({
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Too many requests.',
            retryAfterSeconds: 12,
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });
    renderAccountsScreen();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load accounts');
    expect(alert).toHaveTextContent('Too many requests. Try again in 12 seconds.');
  });

  it('selects the account named by ?id, updates the hash from Details links and clears selection', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    renderAccountsScreen(`/accounts?id=${cardId}`);

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Account details: Visa card' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Set or correct opening balance' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove opening balance' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Details for Visa card' })).toHaveAttribute(
      'href',
      `#/accounts?id=${cardId}`,
    );

    fireEvent.click(screen.getByRole('link', { name: 'Clear selection' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'Account details: Visa card' }),
      ).not.toBeInTheDocument(),
    );
    expect(window.location.hash).toBe('#/accounts');

    fireEvent.click(screen.getByRole('link', { name: 'Details for Cash wallet' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Account details: Cash wallet' }),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/accounts?id=${cashId}`);
  });

  it('explains an unknown ?id and keeps opening balance controls off archived accounts', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    const view = renderAccountsScreen('/accounts?id=missing-id');

    await screen.findByRole('article', { name: 'Cash wallet' });
    expect(
      screen.getByText(/That account was not found in your accounts list\./),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show all accounts' })).toHaveAttribute(
      'href',
      '#/accounts',
    );
    view.unmount();

    window.history.replaceState(null, '', `/#/accounts?id=${archivedId}`);
    renderAccountsScreen(`/accounts?id=${archivedId}`);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Account details: Old e-wallet' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('This account is archived. Unarchive it before changing its opening balance.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Set or correct opening balance' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove opening balance' })).not.toBeInTheDocument();
  });

  it('has no axe violations for the list and selected-account detail', async () => {
    stubListApi(() => ({ items: sampleAccounts() }));
    renderAccountsScreen(`/accounts?id=${cashId}`);
    await screen.findByRole('heading', { level: 2, name: 'Account details: Cash wallet' });
    await screen.findByRole('article', { name: 'Bank account' });
    await expectNoA11yViolations(document.body);
  });
});
