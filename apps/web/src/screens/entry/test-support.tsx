// Shared fixtures and render helpers for the entry and drafts screen tests. Not imported by
// production code.
import { QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { vi } from 'vitest';
import { ApiError, apiGet } from '../../lib/api-client';
import { SessionContext, type SessionContextValue } from '../../lib/session-context';
import type { User } from '../../lib/types';
import { createTestQueryClient } from '../../test/utils';
import type {
  AccountDto,
  AccountList,
  CategoryDto,
  CategoryList,
  DraftDto,
  TagDto,
  TagList,
  TransactionDto,
  TransactionListDto,
} from '../../lib/ledger-types';

export const USER: User = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'alice',
  reportingCurrency: 'LKR',
  timeZone: 'Asia/Colombo',
  preferences: { dateFormat: 'DD/MM/YYYY', numberFormat: '1,234.56', theme: 'system' },
  createdAt: '2026-01-01T00:00:00.000Z',
};

export const ACC_BANK_LKR: AccountDto = {
  id: 'a1000000-0000-4000-8000-000000000001',
  name: 'Bank LKR',
  type: 'BANK',
  currency: 'LKR',
  status: 'ACTIVE',
  description: null,
  balance: '100000.00',
  reportingValue: null,
  withdrawalFee: '100.00',
  card: null,
  warnings: [],
};

export const ACC_CASH_LKR: AccountDto = {
  id: 'a1000000-0000-4000-8000-000000000002',
  name: 'Cash LKR',
  type: 'CASH',
  currency: 'LKR',
  status: 'ACTIVE',
  description: null,
  balance: '5000.00',
  reportingValue: null,
  withdrawalFee: null,
  card: null,
  warnings: [],
};

export const ACC_WALLET_LKR: AccountDto = {
  id: 'a1000000-0000-4000-8000-000000000003',
  name: 'Wallet LKR',
  type: 'EWALLET',
  currency: 'LKR',
  status: 'ACTIVE',
  description: null,
  balance: '2000.00',
  reportingValue: null,
  withdrawalFee: null,
  card: null,
  warnings: [],
};

export const ACC_USD: AccountDto = {
  id: 'a1000000-0000-4000-8000-000000000004',
  name: 'Bank USD',
  type: 'BANK',
  currency: 'USD',
  status: 'ACTIVE',
  description: null,
  balance: '1000.00',
  reportingValue: null,
  withdrawalFee: '2.00',
  card: null,
  warnings: [],
};

export const ACC_ARCHIVED: AccountDto = {
  id: 'a1000000-0000-4000-8000-000000000005',
  name: 'Old LKR',
  type: 'CASH',
  currency: 'LKR',
  status: 'ARCHIVED',
  description: null,
  balance: '0.00',
  reportingValue: null,
  withdrawalFee: null,
  card: null,
  warnings: [],
};

export const ACC_CASH_JPY: AccountDto = {
  id: 'a1000000-0000-4000-8000-000000000006',
  name: 'Cash JPY',
  type: 'CASH',
  currency: 'JPY',
  status: 'ACTIVE',
  description: null,
  balance: '0',
  reportingValue: null,
  withdrawalFee: null,
  card: null,
  warnings: [],
};

export const ACCOUNTS: readonly AccountDto[] = [
  ACC_BANK_LKR,
  ACC_CASH_LKR,
  ACC_WALLET_LKR,
  ACC_USD,
  ACC_ARCHIVED,
  ACC_CASH_JPY,
];

export const CAT_SALARY: CategoryDto = {
  id: 'c1000000-0000-4000-8000-000000000001',
  name: 'Salary',
  kind: 'INCOME',
  parentId: null,
  archivedAt: null,
  systemKey: 'income_salary',
  builtIn: true,
};

export const CAT_FOOD: CategoryDto = {
  id: 'c1000000-0000-4000-8000-000000000002',
  name: 'Food',
  kind: 'EXPENSE',
  parentId: null,
  archivedAt: null,
  systemKey: null,
  builtIn: false,
};

export const CAT_TRANSPORT: CategoryDto = {
  id: 'c1000000-0000-4000-8000-000000000003',
  name: 'Transport',
  kind: 'EXPENSE',
  parentId: null,
  archivedAt: null,
  systemKey: null,
  builtIn: false,
};

export const CAT_ARCHIVED: CategoryDto = {
  id: 'c1000000-0000-4000-8000-000000000004',
  name: 'Old expense',
  kind: 'EXPENSE',
  parentId: null,
  archivedAt: '2026-01-01T00:00:00.000Z',
  systemKey: null,
  builtIn: false,
};

export const CATEGORIES: readonly CategoryDto[] = [
  CAT_SALARY,
  CAT_FOOD,
  CAT_TRANSPORT,
  CAT_ARCHIVED,
];

export function tagId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

export const TAGS: readonly TagDto[] = [
  ...Array.from({ length: 22 }, (_, index) => ({
    id: tagId(index + 1),
    name: `Tag ${String(index + 1).padStart(2, '0')}`,
    archivedAt: null,
    used: false,
  })),
  { id: tagId(90), name: 'Old tag 1', archivedAt: '2026-01-01T00:00:00.000Z', used: true },
  { id: tagId(91), name: 'Old tag 2', archivedAt: '2026-01-02T00:00:00.000Z', used: true },
];

export const CURRENCIES = {
  items: [
    { code: 'LKR' as const, decimalPlaces: 2 },
    { code: 'USD' as const, decimalPlaces: 2 },
    { code: 'JPY' as const, decimalPlaces: 0 },
  ],
};

export const PURCHASE_ID = 'd1000000-0000-4000-8000-000000000001';
export const REFUND_ID = 'd1000000-0000-4000-8000-000000000002';

export function makePurchase(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: PURCHASE_ID,
    type: 'EXPENSE',
    date: '2026-12-01',
    postedAt: '2026-12-01T10:00:00.000Z',
    postings: [
      { amount: '-50.00', currency: 'LKR', accountId: ACC_CASH_LKR.id },
      { amount: '30.00', currency: 'LKR', categoryId: CAT_FOOD.id },
      { amount: '20.00', currency: 'LKR', categoryId: CAT_TRANSPORT.id },
    ],
    payee: 'Grocery store',
    notes: 'Weekly shop',
    tagIds: [],
    fx: null,
    originalTransactionId: null,
    reversedById: null,
    correction: null,
    warnings: [],
    ...overrides,
  };
}

export function makeRefund(overrides: Partial<TransactionDto> = {}): TransactionDto {
  return {
    id: REFUND_ID,
    type: 'REFUND',
    date: '2026-12-05',
    postedAt: '2026-12-05T10:00:00.000Z',
    postings: [
      { amount: '10.00', currency: 'LKR', accountId: ACC_CASH_LKR.id },
      { amount: '-10.00', currency: 'LKR', categoryId: CAT_FOOD.id },
    ],
    payee: 'Grocery store',
    notes: null,
    tagIds: [],
    fx: null,
    originalTransactionId: PURCHASE_ID,
    reversedById: null,
    correction: null,
    warnings: [],
    ...overrides,
  };
}

export function makeDraft(id: string, overrides: Partial<DraftDto> = {}): DraftDto {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  return {
    id,
    data: {
      type: 'EXPENSE',
      date: '2026-12-20',
      accountId: ACC_CASH_LKR.id,
      amount: '12.50',
      payee: 'Cafe',
    },
    createdAt: new Date(now - day).toISOString(),
    updatedAt: new Date(now - day).toISOString(),
    expiresAt: new Date(now + 60 * day).toISOString(),
    ...overrides,
  };
}

export interface ApiMockOptions {
  readonly accounts?: readonly AccountDto[];
  readonly categories?: readonly CategoryDto[];
  readonly tags?: readonly TagDto[];
  readonly transactions?: Readonly<Record<string, TransactionDto>>;
  readonly expenses?: readonly TransactionDto[];
  readonly refunds?: readonly TransactionDto[];
}

export function installGetMock(options: ApiMockOptions = {}): void {
  const accounts = options.accounts ?? ACCOUNTS;
  const categories = options.categories ?? CATEGORIES;
  const tags = options.tags ?? TAGS;
  const transactions = options.transactions ?? {};
  const expenses = options.expenses ?? [makePurchase()];
  const refunds = options.refunds ?? [];
  vi.mocked(apiGet).mockImplementation(async (path: string, request?: { readonly query?: Record<string, unknown> }) => {
    if (path === '/meta/currencies') return CURRENCIES as never;
    if (path === '/accounts') return { items: accounts } as AccountList as never;
    if (path === '/categories') return { items: categories } as CategoryList as never;
    if (path === '/tags') return { items: tags } as TagList as never;
    if (path === '/transactions') {
      const type = request?.query?.['type'];
      if (type === 'EXPENSE') {
        const list: TransactionListDto = { items: expenses, nextCursor: null };
        return list as never;
      }
      if (type === 'REFUND') {
        const list: TransactionListDto = { items: refunds, nextCursor: null };
        return list as never;
      }
    }
    if (path.startsWith('/transactions/')) {
      const id = path.slice('/transactions/'.length);
      const transaction = transactions[id] ?? (id === PURCHASE_ID ? makePurchase() : undefined);
      if (transaction !== undefined) return transaction as never;
      throw new ApiError({ status: 404, code: 'NOT_FOUND', message: 'Not found.' });
    }
    throw new Error(`Unexpected apiGet call: ${path}`);
  });
}

export function makeSession(user: User = USER): SessionContextValue {
  return {
    status: 'authenticated',
    user,
    csrfToken: 'csrf-test',
    pendingDeviceReset: null,
    reauthenticatedUntil: null,
    expiresAt: null,
    error: null,
    establishSession: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
    refresh: vi.fn(),
  };
}

export function renderWithSession(
  ui: ReactElement,
  options: { readonly user?: User } = {},
): RenderResult {
  const queryClient = createTestQueryClient();
  const session = makeSession(options.user ?? USER);
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionContext.Provider value={session}>{ui}</SessionContext.Provider>
    </QueryClientProvider>,
  );
}
