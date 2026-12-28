// Shared harness for the colocated accounts screen tests: authenticated session through the
// mocked fetchSession path, a fresh TanStack Query client per render, deterministic account
// fixtures, and typed stubs for the mocked api-client request helpers.
import { QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import { vi } from 'vitest';
import {
  apiDeleteIdempotent,
  apiGet,
  apiPatchIdempotent,
  apiPostIdempotent,
  apiPutIdempotent,
  type RequestOptions,
} from '../../lib/api-client';
import { SessionProvider } from '../../lib/session';
import { createTestQueryClient } from '../../test/utils';
import type { CurrencyItem, CurrencyList, SessionView, User } from '../../lib/types';
import { AccountsTestGate } from './AccountsTestGate';
import AccountsScreen from './index';
import type { Account, AccountList } from '../../lib/ledger-types';

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

export const testUser: User = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  username: 'alice',
  reportingCurrency: 'LKR',
  timeZone: 'Asia/Colombo',
  preferences: { dateFormat: 'DD/MM/YYYY', numberFormat: '1,234.56', theme: 'system' },
  createdAt: '2026-01-01T00:00:00.000Z',
};

export const sessionFixture: SessionView = {
  user: testUser,
  csrfToken: 'csrf-accounts',
  reauthenticatedUntil: null,
  expiresAt: '2026-12-31T00:00:00.000Z',
  pendingDeviceReset: null,
};

export const currencyItemsFixture: readonly CurrencyItem[] = [
  { code: 'LKR', decimalPlaces: 2 },
  { code: 'USD', decimalPlaces: 2 },
  { code: 'EUR', decimalPlaces: 2 },
  { code: 'GBP', decimalPlaces: 2 },
  { code: 'INR', decimalPlaces: 2 },
  { code: 'AUD', decimalPlaces: 2 },
  { code: 'JPY', decimalPlaces: 0 },
  { code: 'SGD', decimalPlaces: 2 },
  { code: 'AED', decimalPlaces: 2 },
  { code: 'CAD', decimalPlaces: 2 },
];

export const currencyListFixture: CurrencyList = { items: [...currencyItemsFixture] };

export const cashId = '11111111-1111-4111-8111-111111111111';
export const bankId = '22222222-2222-4222-8222-222222222222';
export const cardId = '33333333-3333-4333-8333-333333333333';
export const archivedId = '44444444-4444-4444-8444-444444444444';

export function makeAccount(overrides: Partial<Account> = {}): Account {
  const base: Account = {
    id: '99999999-9999-4999-8999-999999999999',
    name: 'Cash wallet',
    type: 'CASH',
    currency: 'LKR',
    status: 'ACTIVE',
    description: null,
    balance: '0.00',
    reportingValue: null,
    withdrawalFee: null,
    card: null,
    warnings: [],
  };
  return { ...base, ...overrides };
}

export function sampleAccounts(): Account[] {
  return [
    makeAccount({
      id: cashId,
      name: 'Cash wallet',
      type: 'CASH',
      currency: 'LKR',
      description: 'Everyday cash',
      balance: '125000.50',
      reportingValue: {
        amount: '125000.50',
        currency: 'LKR',
        rate: '1',
        rateDate: '2026-12-28',
        source: 'SAME_CURRENCY',
      },
    }),
    makeAccount({
      id: bankId,
      name: 'Bank account',
      type: 'BANK',
      currency: 'USD',
      balance: '-250.00',
      withdrawalFee: '25.00',
      reportingValue: {
        amount: '75000.00',
        currency: 'LKR',
        rate: '300',
        rateDate: '2026-12-27',
        source: 'MANUAL',
      },
      warnings: ['NEGATIVE_BALANCE'],
    }),
    makeAccount({
      id: cardId,
      name: 'Visa card',
      type: 'CARD',
      currency: 'LKR',
      balance: '-6000.00',
      card: {
        amountOwed: '6000.00',
        creditLimit: '10000.00',
        availableCredit: '4000.00',
        dueDay: 31,
        nextDueDate: '2026-12-31',
      },
    }),
    makeAccount({
      id: archivedId,
      name: 'Old e-wallet',
      type: 'EWALLET',
      currency: 'LKR',
      status: 'ARCHIVED',
      balance: '0.00',
    }),
  ];
}

export function stubApiGet(
  impl: (path: string, options?: RequestOptions) => Promise<unknown>,
): void {
  vi.mocked(apiGet).mockImplementation(((path: string, options?: RequestOptions) =>
    impl(path, options)) as unknown as typeof apiGet);
}

/** Serves /meta/currencies from the fixture and /accounts from the supplied list source. */
export function stubListApi(getAccounts: () => AccountList | Promise<AccountList>): void {
  stubApiGet((path) => {
    if (path === '/meta/currencies') return Promise.resolve(currencyListFixture);
    if (path === '/accounts') return Promise.resolve().then(getAccounts);
    return Promise.reject(new Error(`Unexpected GET ${path}`));
  });
}

export function resetAccountApiMocks(): void {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPatchIdempotent).mockReset();
  vi.mocked(apiPostIdempotent).mockReset();
  vi.mocked(apiPutIdempotent).mockReset();
  vi.mocked(apiDeleteIdempotent).mockReset();
}

export function accountsGetCount(): number {
  return vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/accounts').length;
}

export function mockPostIdempotentResolved(account: Account): void {
  vi.mocked(apiPostIdempotent).mockImplementation((() =>
    Promise.resolve({ data: account, idempotencyKey: 'mock-key', replayed: false })) as unknown as typeof apiPostIdempotent);
}

export function mockPostIdempotentRejected(error: unknown): void {
  vi.mocked(apiPostIdempotent).mockImplementation((() =>
    Promise.reject(error)) as unknown as typeof apiPostIdempotent);
}

export function mockPutIdempotentResolved(account: Account): void {
  vi.mocked(apiPutIdempotent).mockImplementation((() =>
    Promise.resolve({ data: account, idempotencyKey: 'mock-key', replayed: false })) as unknown as typeof apiPutIdempotent);
}

export function mockPutIdempotentRejected(error: unknown): void {
  vi.mocked(apiPutIdempotent).mockImplementation((() =>
    Promise.reject(error)) as unknown as typeof apiPutIdempotent);
}

export function mockPatchResolved(account: Account): void {
  vi.mocked(apiPatchIdempotent).mockImplementation((() =>
    Promise.resolve({
      data: account,
      idempotencyKey: 'mock-key',
      replayed: false,
    })) as unknown as typeof apiPatchIdempotent);
}

export function mockPatchRejected(error: unknown): void {
  vi.mocked(apiPatchIdempotent).mockImplementation((() =>
    Promise.reject(error)) as unknown as typeof apiPatchIdempotent);
}

export function mockDeleteIdempotentResolved(): void {
  vi.mocked(apiDeleteIdempotent).mockImplementation((() =>
    Promise.resolve({ data: undefined, idempotencyKey: 'mock-key', replayed: false })) as unknown as typeof apiDeleteIdempotent);
}

export function mockDeleteIdempotentRejected(error: unknown): void {
  vi.mocked(apiDeleteIdempotent).mockImplementation((() =>
    Promise.reject(error)) as unknown as typeof apiDeleteIdempotent);
}

/**
 * Renders the accounts screen at the given hash path inside a <main> landmark (so axe's
 * region rule passes), behind an authenticated SessionProvider that bootstraps through the
 * mocked fetchSession. Callers await a heading or article before interacting.
 */
export function renderAccountsScreen(hash = '/accounts'): RenderResult {
  window.history.replaceState(null, '', `/#${hash}`);
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <AccountsTestGate>
          <main>
            <AccountsScreen />
          </main>
        </AccountsTestGate>
      </SessionProvider>
    </QueryClientProvider>,
  );
}
