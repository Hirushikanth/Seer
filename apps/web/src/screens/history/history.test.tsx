import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, apiPatch, apiPostIdempotent } from '../../lib/api-client';
import { expectNoA11yViolations } from '../../test/axe';
import { renderWithQuery } from '../../test/utils';
import HistoryScreen from './index';
import type {
  AccountDto,
  CategoryDto,
  TagDto,
  TransactionDto,
  TransactionListDto,
} from '../../lib/ledger-types';

const mocks = vi.hoisted(() => ({
  useCurrencies: vi.fn(),
}));

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPatch: vi.fn(),
    apiPostIdempotent: vi.fn(),
  };
});

vi.mock('../../lib/meta', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/meta')>();
  return { ...actual, useCurrencies: () => mocks.useCurrencies() };
});

vi.mock('../../lib/session-context', () => ({
  useSession: () => ({
    status: 'authenticated',
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      username: 'alice',
      reportingCurrency: 'LKR',
      timeZone: 'Asia/Colombo',
      preferences: {
        dateFormat: 'DD/MM/YYYY',
        numberFormat: '1,234.56',
        theme: 'system',
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    csrfToken: 'csrf-1',
    pendingDeviceReset: null,
    reauthenticatedUntil: null,
    expiresAt: null,
    error: null,
    establishSession: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
    refresh: vi.fn(),
  }),
}));

const CURRENCIES = [
  { code: 'LKR', decimalPlaces: 2 },
  { code: 'USD', decimalPlaces: 2 },
  { code: 'JPY', decimalPlaces: 0 },
];

const ACC_CASH = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACC_USD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAT_FOOD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CAT_GROCERIES = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CAT_SALARY = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const TAG_URGENT = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const TAG_HOME = '12121212-1212-4121-8121-121212121212';
const TX_EXPENSE = 'e0000000-0000-4000-8000-000000000001';
const TX_INCOME = 'a0000000-0000-4000-8000-000000000002';
const TX_REVERSED = 'c0000000-0000-4000-8000-000000000003';
const TX_REVERSAL = 'd0000000-0000-4000-8000-000000000004';
const TX_CORRECTION = 'f0000000-0000-4000-8000-000000000005';
const CORRECTION_ID = '20000000-0000-4000-8000-000000000001';

const ACCOUNTS: readonly AccountDto[] = [
  {
    id: ACC_CASH,
    name: 'Cash',
    type: 'CASH',
    currency: 'LKR',
    status: 'ACTIVE',
    description: null,
    balance: '0.00',
    reportingValue: null,
    withdrawalFee: null,
    card: null,
    warnings: [],
  },
  {
    id: ACC_USD,
    name: 'Bank USD',
    type: 'BANK',
    currency: 'USD',
    status: 'ACTIVE',
    description: null,
    balance: '0.00',
    reportingValue: null,
    withdrawalFee: null,
    card: null,
    warnings: [],
  },
];

const CATEGORIES: readonly CategoryDto[] = [
  {
    id: CAT_FOOD,
    name: 'Food',
    kind: 'EXPENSE',
    parentId: null,
    archivedAt: null,
    systemKey: null,
    builtIn: false,
  },
  {
    id: CAT_GROCERIES,
    name: 'Groceries',
    kind: 'EXPENSE',
    parentId: CAT_FOOD,
    archivedAt: null,
    systemKey: null,
    builtIn: false,
  },
  {
    id: CAT_SALARY,
    name: 'Salary',
    kind: 'INCOME',
    parentId: null,
    archivedAt: null,
    systemKey: null,
    builtIn: false,
  },
];

const TAGS: readonly TagDto[] = [
  { id: TAG_URGENT, name: 'urgent', archivedAt: null, used: true },
  { id: TAG_HOME, name: 'home', archivedAt: null, used: true },
];

function makeTx(
  overrides: Partial<TransactionDto> & Pick<TransactionDto, 'id' | 'type' | 'date'>,
): TransactionDto {
  return {
    postedAt: `${overrides.date}T10:00:00.000Z`,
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

const TX_EXPENSE_TX = makeTx({
  id: TX_EXPENSE,
  type: 'EXPENSE',
  date: '2026-12-20',
  postedAt: '2026-12-21T10:15:00.000Z',
  postings: [
    { amount: '-1500.00', currency: 'LKR', accountId: ACC_CASH },
    { amount: '1500.00', currency: 'LKR', categoryId: CAT_FOOD },
  ],
  payee: 'Keells',
  notes: 'Weekly groceries',
  tagIds: [TAG_URGENT],
});

const TX_INCOME_TX = makeTx({
  id: TX_INCOME,
  type: 'INCOME',
  date: '2026-12-19',
  postedAt: '2026-12-19T08:00:00.000Z',
  postings: [
    { amount: '250000.00', currency: 'LKR', accountId: ACC_CASH },
    { amount: '-250000.00', currency: 'LKR', categoryId: CAT_SALARY },
  ],
  payee: 'Employer',
  tagIds: [TAG_HOME],
});

const TX_REVERSED_TX = makeTx({
  id: TX_REVERSED,
  type: 'EXPENSE',
  date: '2026-12-15',
  postedAt: '2026-12-15T12:00:00.000Z',
  postings: [
    { amount: '-500.00', currency: 'LKR', accountId: ACC_CASH },
    { amount: '500.00', currency: 'LKR', categoryId: CAT_FOOD },
  ],
  payee: 'Pharmacy',
  reversedById: TX_REVERSAL,
});

const TX_REVERSAL_TX = makeTx({
  id: TX_REVERSAL,
  type: 'REVERSAL',
  date: '2026-12-15',
  postedAt: '2026-12-16T09:00:00.000Z',
  postings: [
    { amount: '500.00', currency: 'LKR', accountId: ACC_CASH },
    { amount: '-500.00', currency: 'LKR', categoryId: CAT_FOOD },
  ],
  payee: 'Pharmacy',
  originalTransactionId: TX_REVERSED,
  correction: { id: CORRECTION_ID, role: 'REVERSAL' },
});

const TX_CORRECTION_TX = makeTx({
  id: TX_CORRECTION,
  type: 'EXPENSE',
  date: '2026-12-15',
  postedAt: '2026-12-16T09:00:00.000Z',
  postings: [
    { amount: '-750.00', currency: 'LKR', accountId: ACC_CASH },
    { amount: '750.00', currency: 'LKR', categoryId: CAT_FOOD },
  ],
  payee: 'Pharmacy',
  correction: { id: CORRECTION_ID, role: 'REPLACEMENT' },
});

const REVERSAL_RESULT = makeTx({
  id: '90000000-0000-4000-8000-000000000009',
  type: 'REVERSAL',
  date: '2026-12-20',
  postedAt: '2026-12-28T10:00:00.000Z',
  postings: [
    { amount: '1500.00', currency: 'LKR', accountId: ACC_CASH },
    { amount: '-1500.00', currency: 'LKR', categoryId: CAT_FOOD },
  ],
  payee: 'Keells',
  originalTransactionId: TX_EXPENSE,
});

type Query = Record<string, string>;

function installApi(
  transactionHandler: (query: Query) => TransactionListDto | Promise<TransactionListDto>,
  linked?: TransactionDto,
): void {
  vi.mocked(apiGet).mockImplementation(async (path: string, options) => {
    if (path === '/accounts') return { items: ACCOUNTS } as never;
    if (path === '/categories') return { items: CATEGORIES } as never;
    if (path === '/tags') return { items: TAGS } as never;
    if (path === '/transactions') {
      return (await transactionHandler((options?.query ?? {}) as Query)) as never;
    }
    if (path.startsWith('/transactions/')) {
      if (linked === undefined) {
        throw new ApiError({ status: 404, code: 'NOT_FOUND', message: 'Not found.' });
      }
      return linked as never;
    }
    throw new Error(`Unexpected GET ${path}`);
  });
}

function transactionQueries(): Query[] {
  return vi
    .mocked(apiGet)
    .mock.calls.filter((call) => call[0] === '/transactions')
    .map((call) => ((call[1]?.query ?? {}) as Query));
}

function renderHistory() {
  window.history.replaceState(null, '', '/#/history');
  return renderWithQuery(
    <main>
      <HistoryScreen />
    </main>,
  );
}

function transactionRows(): HTMLElement[] {
  const list = screen.getByRole('list', { name: 'Transactions' });
  return Array.from(list.children).filter(
    (element): element is HTMLElement => element instanceof HTMLElement,
  );
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPatch).mockReset();
  vi.mocked(apiPostIdempotent).mockReset();
  mocks.useCurrencies.mockReset();
  mocks.useCurrencies.mockReturnValue({
    data: { items: CURRENCIES },
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });
  window.history.replaceState(null, '', '/');
  installApi(() => ({ items: [TX_EXPENSE_TX, TX_INCOME_TX], nextCursor: null }));
});

describe('HistoryScreen — filters', () => {
  it('renders an accessible filter bar and results, loading with no query parameters', async () => {
    renderHistory();
    expect(await screen.findByRole('heading', { level: 1, name: 'History' })).toBeInTheDocument();
    expect(await screen.findByText('Keells')).toBeInTheDocument();
    expect(transactionQueries()).toEqual([{}]);
    expect(screen.getByLabelText('Search history')).toBeInTheDocument();
    expect(screen.getByLabelText('From date')).toBeInTheDocument();
    expect(screen.getByLabelText('Category (includes subcategories)')).toBeInTheDocument();
    expect(
      screen.getByText('Includes the selected category and all of its subcategories.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Food/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /— Groceries/ })).toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('builds the exact GET /transactions query with only the filters that are set', async () => {
    renderHistory();
    await screen.findByText('Keells');

    fireEvent.change(screen.getByLabelText('Search history'), {
      target: { value: '  cafe\u0301  ' },
    });
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2020-01-01' } });
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2020-12-31' } });
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'EXPENSE' } });
    fireEvent.change(screen.getByLabelText('Account'), { target: { value: ACC_CASH } });
    fireEvent.change(screen.getByLabelText('Category (includes subcategories)'), {
      target: { value: CAT_FOOD },
    });
    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: TAG_URGENT } });
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'LKR' } });
    fireEvent.change(screen.getByLabelText('Minimum amount'), { target: { value: '10.50' } });
    fireEvent.change(screen.getByLabelText('Maximum amount'), { target: { value: '1000.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => expect(transactionQueries()).toHaveLength(2));
    expect(transactionQueries().at(-1)).toEqual({
      from: '2020-01-01',
      to: '2020-12-31',
      type: 'EXPENSE',
      accountId: ACC_CASH,
      categoryId: CAT_FOOD,
      tagId: TAG_URGENT,
      currency: 'LKR',
      minAmount: '10.50',
      maxAmount: '1000.00',
      q: 'caf\u00e9',
    });
  });

  it('submits the filter form, clears filters on reset, and supports keyboard form submission', async () => {
    renderHistory();
    await screen.findByText('Keells');
    fireEvent.change(screen.getByLabelText('Search history'), { target: { value: 'coffee' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Filters' }));
    await waitFor(() =>
      expect(transactionQueries().at(-1)).toEqual({ q: 'coffee' }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    await waitFor(() => expect(transactionQueries().at(-1)).toEqual({}));
    expect(screen.getByLabelText('Search history')).toHaveValue('');
  });

  it('requires a currency when min/max amount is set and blocks submission', async () => {
    renderHistory();
    await screen.findByText('Keells');
    fireEvent.change(screen.getByLabelText('Minimum amount'), { target: { value: '10.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));

    expect(await screen.findByText('Choose a currency to filter by amount.')).toBeInTheDocument();
    expect(screen.getByLabelText('Currency')).toHaveAttribute('aria-invalid', 'true');
    expect(transactionQueries()).toHaveLength(1);

    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'JPY' } });
    fireEvent.change(screen.getByLabelText('Minimum amount'), { target: { value: '10.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(await screen.findByText('JPY allows 0 decimal places.')).toBeInTheDocument();
    expect(transactionQueries()).toHaveLength(1);
  });

  it('blocks from > to, future to dates, min > max and overly long searches client-side', async () => {
    renderHistory();
    await screen.findByText('Keells');

    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2020-01-02' } });
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2020-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(
      await screen.findByText('The end date must not be before the start date.'),
    ).toBeInTheDocument();
    expect(transactionQueries()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2099-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(
      await screen.findByText(/Date must be between 2000-01-01 and \d{4}-\d{2}-\d{2}\./),
    ).toBeInTheDocument();
    expect(transactionQueries()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'LKR' } });
    fireEvent.change(screen.getByLabelText('Minimum amount'), { target: { value: '100.00' } });
    fireEvent.change(screen.getByLabelText('Maximum amount'), { target: { value: '50.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(
      await screen.findByText('The maximum amount must not be less than the minimum amount.'),
    ).toBeInTheDocument();
    expect(transactionQueries()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    fireEvent.change(screen.getByLabelText('Search history'), {
      target: { value: 'a'.repeat(121) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(
      await screen.findByText('Search text must be at most 120 characters.'),
    ).toBeInTheDocument();
    expect(transactionQueries()).toHaveLength(1);
  });
});

describe('HistoryScreen — results', () => {
  it('renders formatted dates, amounts, tags and all reversal/correction links', async () => {
    installApi(() => ({
      items: [TX_EXPENSE_TX, TX_INCOME_TX, TX_REVERSED_TX, TX_REVERSAL_TX, TX_CORRECTION_TX],
      nextCursor: null,
    }));
    renderHistory();
    await screen.findByText('Keells');
    const [expenseRow, incomeRow, reversedRow, reversalRow, correctionRow] = transactionRows();

    expect(within(expenseRow!).getByText('Expense')).toBeInTheDocument();
    expect(within(expenseRow!).getByText('Effective 20/12/2026')).toBeInTheDocument();
    expect(within(expenseRow!).getByText('Posted 21/12/2026')).toBeInTheDocument();
    expect(within(expenseRow!).getByText('LKR -1,500.00')).toBeInTheDocument();
    expect(within(expenseRow!).getByText('Weekly groceries')).toBeInTheDocument();
    expect(within(expenseRow!).getByText('Tags: urgent')).toBeInTheDocument();
    expect(within(expenseRow!).getByText('Categories: Food')).toBeInTheDocument();

    expect(within(incomeRow!).getByText('LKR 250,000.00')).toBeInTheDocument();
    expect(within(incomeRow!).getByText('Effective 19/12/2026')).toBeInTheDocument();
    expect(within(incomeRow!).getByText('Posted 19/12/2026')).toBeInTheDocument();

    // Reversal row shows BOTH effective and posting dates and links to the original.
    expect(within(reversalRow!).getByText('Reversal')).toBeInTheDocument();
    expect(within(reversalRow!).getByText('Effective 15/12/2026')).toBeInTheDocument();
    expect(within(reversalRow!).getByText('Posted 16/12/2026')).toBeInTheDocument();
    const originalLink = within(reversalRow!).getByRole('link', {
      name: `original transaction ${TX_REVERSED.slice(0, 8)}`,
    });
    expect(originalLink).toHaveAttribute('href', `#/history?transaction=${TX_REVERSED}`);
    const correctionLink = within(reversalRow!).getByRole('link', {
      name: `correction ${CORRECTION_ID.slice(0, 8)}`,
    });
    expect(correctionLink).toHaveAttribute('href', `#/history?transaction=${CORRECTION_ID}`);
    expect(reversalRow!.textContent).toContain('Correction reversal');

    // Corrected original links to its reversal.
    const reversalLink = within(reversedRow!).getByRole('link', {
      name: `reversal ${TX_REVERSAL.slice(0, 8)}`,
    });
    expect(reversalLink).toHaveAttribute('href', `#/history?transaction=${TX_REVERSAL}`);

    // Replacement links to the shared correction id.
    expect(correctionRow!.textContent).toContain('Correction replacement');
    expect(
      within(correctionRow!).getByRole('link', {
        name: `correction ${CORRECTION_ID.slice(0, 8)}`,
      }),
    ).toHaveAttribute('href', `#/history?transaction=${CORRECTION_ID}`);
  });

  it('links row actions with the exact cross-lane entry URLs', async () => {
    renderHistory();
    await screen.findByText('Keells');
    const [expenseRow, incomeRow] = transactionRows();

    expect(within(expenseRow!).getByRole('link', { name: `Correct transaction ${TX_EXPENSE.slice(0, 8)}` })).toHaveAttribute(
      'href',
      `#/entry?correct=${TX_EXPENSE}`,
    );
    expect(within(expenseRow!).getByRole('link', { name: `Refund transaction ${TX_EXPENSE.slice(0, 8)}` })).toHaveAttribute(
      'href',
      `#/entry?type=refund&original=${TX_EXPENSE}`,
    );
    expect(
      within(expenseRow!).getByRole('button', { name: /reverse transaction/i }),
    ).toBeInTheDocument();

    expect(within(incomeRow!).getByRole('link', { name: `Correct transaction ${TX_INCOME.slice(0, 8)}` })).toHaveAttribute(
      'href',
      `#/entry?correct=${TX_INCOME}`,
    );
    expect(within(incomeRow!).queryByRole('link', { name: /^Refund transaction/ })).not.toBeInTheDocument();
  });

  it('hides actions on reversal and already-reversed rows and links back to the original', async () => {
    installApi(() => ({
      items: [TX_REVERSED_TX, TX_REVERSAL_TX],
      nextCursor: null,
    }));
    renderHistory();
    await screen.findAllByText('Pharmacy');
    const [reversedRow, reversalRow] = transactionRows();

    expect(within(reversalRow!).queryByRole('link', { name: /^Correct transaction/ })).not.toBeInTheDocument();
    expect(within(reversalRow!).queryByRole('link', { name: /^Refund transaction/ })).not.toBeInTheDocument();
    expect(
      within(reversalRow!).queryByRole('button', { name: /reverse transaction/i }),
    ).not.toBeInTheDocument();

    expect(within(reversedRow!).queryByRole('link', { name: /^Correct transaction/ })).not.toBeInTheDocument();
    expect(within(reversedRow!).queryByRole('link', { name: /^Refund transaction/ })).not.toBeInTheDocument();
    expect(
      within(reversedRow!).queryByRole('button', { name: /reverse transaction/i }),
    ).not.toBeInTheDocument();
    expect(
      within(reversedRow!).getByRole('link', { name: `reversal ${TX_REVERSAL.slice(0, 8)}` }),
    ).toHaveAttribute('href', `#/history?transaction=${TX_REVERSAL}`);
  });

  it('shows the empty state when nothing matches', async () => {
    installApi(() => ({ items: [], nextCursor: null }));
    renderHistory();
    expect(
      await screen.findByRole('heading', { name: 'No transactions match these filters' }),
    ).toBeInTheDocument();
  });

  it('opens a linked reversal/original transaction from #/history?transaction=id', async () => {
    installApi(
      () => ({ items: [TX_EXPENSE_TX], nextCursor: null }),
      TX_REVERSAL_TX,
    );
    window.history.replaceState(null, '', `/#/history?transaction=${TX_REVERSAL}`);
    renderWithQuery(
      <main>
        <HistoryScreen />
      </main>,
    );
    expect(
      await screen.findByRole('heading', { name: 'Linked transaction' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('link', {
        name: `original transaction ${TX_REVERSED.slice(0, 8)}`,
      }),
    ).toHaveAttribute('href', `#/history?transaction=${TX_REVERSED}`);
    expect(apiGet).toHaveBeenCalledWith(`/transactions/${TX_REVERSAL}`);
    fireEvent.click(screen.getByRole('button', { name: 'Close linked transaction' }));
    await waitFor(() => expect(window.location.hash).toBe('#/history'));
  });
});

describe('HistoryScreen — server errors and 429', () => {
  it('surfaces a 404 for a foreign/missing account, category or tag filter', async () => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/accounts') return { items: ACCOUNTS } as never;
      if (path === '/categories') return { items: CATEGORIES } as never;
      if (path === '/tags') return { items: TAGS } as never;
      if (path === '/transactions') {
        throw new ApiError({
          status: 404,
          code: 'NOT_FOUND',
          message: 'The requested resource was not found.',
          requestId: 'req-404',
        });
      }
      throw new Error(`Unexpected GET ${path}`);
    });
    renderHistory();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load history');
    expect(alert).toHaveTextContent('The requested resource was not found.');
    expect(alert).toHaveTextContent('Reference: req-404');
  });

  it('maps 422 server field errors back onto the filter controls', async () => {
    installApi(() => {
      throw new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        fields: [
          {
            path: 'from',
            code: 'DATE_OUT_OF_RANGE',
            message: 'The date is outside the allowed range.',
          },
        ],
      });
    });
    renderHistory();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Check the filters');
    expect(alert).toHaveTextContent('Check the highlighted fields.');
    expect(screen.getByText('The date is outside the allowed range.')).toBeInTheDocument();
    expect(screen.getByLabelText('From date')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows Retry-After messaging for 429 responses', async () => {
    installApi(() => {
      throw new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        retryAfterSeconds: 45,
      });
    });
    renderHistory();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 45 seconds.');
  });
});

describe('HistoryScreen — pagination', () => {
  it('passes the opaque next cursor verbatim, supports Newer, and hides Next at the end', async () => {
    const opaqueCursor = 'b3BhcXVlLWN1cnNvcg+/x';
    installApi((query) => {
      if (query['cursor'] === opaqueCursor) {
        return { items: [TX_INCOME_TX], nextCursor: null };
      }
      return { items: [TX_EXPENSE_TX], nextCursor: opaqueCursor };
    });
    renderHistory();
    await screen.findByText('Keells');
    expect(screen.queryByRole('button', { name: 'Newer' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Employer')).toBeInTheDocument();
    expect(transactionQueries().at(-1)).toEqual({ cursor: opaqueCursor });
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Newer' }));
    expect(await screen.findByText('Keells')).toBeInTheDocument();
    expect(transactionQueries().at(-1)).toEqual({});
    expect(screen.getByText('Page 1')).toBeInTheDocument();
  });

  it('resets to the first page with an error on 400 INVALID_CURSOR', async () => {
    installApi((query) => {
      if (query['cursor'] !== undefined) {
        throw new ApiError({
          status: 400,
          code: 'INVALID_CURSOR',
          message: 'The cursor is not valid.',
          requestId: 'req-cursor',
        });
      }
      return { items: [TX_EXPENSE_TX], nextCursor: 'stale-cursor' };
    });
    renderHistory();
    await screen.findByText('Keells');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('History reset to the newest entries');
    expect(alert).toHaveTextContent('That page link is no longer valid.');
    expect(await screen.findByText('Keells')).toBeInTheDocument();
    expect(transactionQueries().at(-1)).toEqual({});
    expect(screen.getByText('Page 1')).toBeInTheDocument();
  });
});

describe('HistoryScreen — reversal confirm dialog', () => {
  function openReverseDialog(): HTMLElement {
    fireEvent.click(
      screen.getByRole('button', { name: `Reverse transaction ${TX_EXPENSE.slice(0, 8)}` }),
    );
    return screen.getByRole('dialog', { name: 'Reverse transaction' });
  }

  it('explains the mirror reversal and effective date, and Escape closes returning focus', async () => {
    renderHistory();
    await screen.findByText('Keells');
    const trigger = screen.getByRole('button', {
      name: `Reverse transaction ${TX_EXPENSE.slice(0, 8)}`,
    });
    trigger.focus();
    const dialog = openReverseDialog();
    expect(dialog).toHaveTextContent(
      'An exact mirror reversal will be posted with the same effective date (20/12/2026).',
    );
    expect(dialog).toHaveTextContent(
      'Purchases with unreversed linked refunds cannot be reversed.',
    );
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await expectNoA11yViolations(document.body, { disableRules: ['region'] });

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(apiPostIdempotent).not.toHaveBeenCalled();
  });

  it('posts an idempotent reversal, refetches and shows the new reversal', async () => {
    vi.mocked(apiPostIdempotent).mockResolvedValue({
      data: REVERSAL_RESULT,
      idempotencyKey: 'key',
      replayed: false,
    });
    renderHistory();
    await screen.findByText('Keells');
    const dialog = openReverseDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse transaction' }));

    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith(
        `/transactions/${TX_EXPENSE}/reverse`,
        undefined,
        { idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/) },
      ),
    );
    expect(await screen.findByText('Transaction reversed')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View reversal/ })).toHaveAttribute(
      'href',
      `#/history?transaction=${REVERSAL_RESULT.id}`,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        vi.mocked(apiGet).mock.calls.filter((call) => call[0] === '/transactions').length,
      ).toBeGreaterThanOrEqual(2),
    );
  });

  it('surfaces ALREADY_REVERSED as an alert in the dialog', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'ALREADY_REVERSED',
        message: 'This transaction has already been reversed.',
        requestId: 'req-409-a',
      }),
    );
    renderHistory();
    await screen.findByText('Keells');
    const dialog = openReverseDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse transaction' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('This transaction has already been reversed.');
    expect(alert).toHaveTextContent('Could not reverse the transaction');
    expect(alert).toHaveTextContent('Reference: req-409-a');
    await expectNoA11yViolations(document.body, { disableRules: ['region'] });
  });

  it('surfaces LINKED_REFUNDS_EXIST as an alert in the dialog', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'LINKED_REFUNDS_EXIST',
        message: 'Linked refunds exist.',
        requestId: 'req-409-b',
      }),
    );
    renderHistory();
    await screen.findByText('Keells');
    const dialog = openReverseDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse transaction' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This purchase has linked refunds that are not reversed. Reverse its linked refunds first, then reverse the purchase.',
    );
  });

  it('shows Retry-After messaging for a 429 on reverse', async () => {
    vi.mocked(apiPostIdempotent).mockRejectedValue(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        retryAfterSeconds: 20,
      }),
    );
    renderHistory();
    await screen.findByText('Keells');
    const dialog = openReverseDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reverse transaction' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 20 seconds.');
  });
});
