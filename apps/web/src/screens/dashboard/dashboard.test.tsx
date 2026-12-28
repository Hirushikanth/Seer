import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, type RequestOptions } from '../../lib/api-client';
import { todayIsoDate } from '../../lib/format';
import type { User } from '../../lib/types';
import type {
  AccountDto,
  Budget,
  Category,
  Dashboard,
  Rate,
  TransactionDto,
} from '../../lib/ledger-types';
import { expectNoA11yViolations } from '../../test/axe';
import { createTestQueryClient } from '../../test/utils';
import DashboardScreen from './index';

const mocks = vi.hoisted(() => ({
  session: {
    status: 'authenticated' as const,
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      username: 'alice',
      reportingCurrency: 'LKR',
      timeZone: 'Asia/Colombo',
      preferences: {
        dateFormat: 'DD/MM/YYYY',
        numberFormat: '1,234.56',
        theme: 'system',
        defaultAccountId: null,
      },
      createdAt: '2026-01-01T00:00:00.000Z',
    } as User,
  },
}));

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return { ...actual, apiGet: vi.fn() };
});

vi.mock('../../lib/session-context', () => ({
  useSession: () => mocks.session,
}));

const CURRENCIES = {
  items: [
    { code: 'LKR', decimalPlaces: 2 },
    { code: 'USD', decimalPlaces: 2 },
    { code: 'EUR', decimalPlaces: 2 },
    { code: 'JPY', decimalPlaces: 0 },
    { code: 'INR', decimalPlaces: 2 },
  ],
};

const FOOD_ID = '11111111-1111-4111-8111-111111111111';
const TRANSPORT_ID = '22222222-2222-4222-8222-222222222222';
const HOBBY_ID = '33333333-3333-4333-8333-333333333333';
const USD_ACCOUNT_ID = 'a1000000-0000-4000-8000-000000000001';
const EUR_ACCOUNT_ID = 'a1000000-0000-4000-8000-000000000002';
const LKR_ACCOUNT_ID = 'a1000000-0000-4000-8000-000000000003';

const CATEGORIES: readonly Category[] = [
  {
    id: FOOD_ID,
    name: 'Food',
    kind: 'EXPENSE',
    parentId: null,
    archivedAt: null,
    systemKey: 'expense_food',
    builtIn: true,
  },
  {
    id: TRANSPORT_ID,
    name: 'Transport',
    kind: 'EXPENSE',
    parentId: null,
    archivedAt: null,
    systemKey: 'expense_transport',
    builtIn: true,
  },
  {
    id: HOBBY_ID,
    name: 'Old hobby',
    kind: 'EXPENSE',
    parentId: null,
    archivedAt: '2026-06-01T00:00:00.000Z',
    systemKey: null,
    builtIn: false,
  },
];

const MANUAL_RATE: Rate = {
  id: '1',
  base: 'USD',
  quote: 'LKR',
  date: '2026-12-27',
  rate: '300',
  source: 'MANUAL',
};

const BUDGET_RATE: Rate = {
  id: '2',
  base: 'EUR',
  quote: 'LKR',
  date: '2026-12-26',
  rate: '330',
  source: 'CBSL',
};

const ACCOUNTS: readonly AccountDto[] = [
  {
    id: USD_ACCOUNT_ID,
    name: 'Bank USD',
    type: 'BANK',
    currency: 'USD',
    status: 'ACTIVE',
    description: null,
    balance: '100.00',
    reportingValue: {
      amount: '30000.00',
      currency: 'LKR',
      rate: '300',
      rateDate: '2026-12-27',
      source: 'MANUAL',
    },
    withdrawalFee: '2.00',
    card: null,
    warnings: [],
  },
  {
    id: EUR_ACCOUNT_ID,
    name: 'Wallet EUR',
    type: 'EWALLET',
    currency: 'EUR',
    status: 'ACTIVE',
    description: null,
    balance: '50.00',
    reportingValue: null,
    withdrawalFee: null,
    card: null,
    warnings: [],
  },
  {
    id: LKR_ACCOUNT_ID,
    name: 'Cash LKR',
    type: 'CASH',
    currency: 'LKR',
    status: 'ACTIVE',
    description: null,
    balance: '5000.00',
    reportingValue: {
      amount: '5000.00',
      currency: 'LKR',
      rate: '1',
      rateDate: '2026-12-27',
      source: 'SAME_CURRENCY',
    },
    withdrawalFee: null,
    card: null,
    warnings: [],
  },
];

const RECENT: readonly TransactionDto[] = [
  {
    id: 'd1000000-0000-4000-8000-000000000001',
    type: 'EXPENSE',
    date: '2026-12-10',
    postedAt: '2026-12-10T09:00:00.000Z',
    postings: [
      { amount: '-10.00', currency: 'USD', accountId: USD_ACCOUNT_ID },
      { amount: '10.00', currency: 'USD', categoryId: FOOD_ID },
    ],
    payee: 'Cafe',
    notes: null,
    tagIds: [],
    fx: null,
    originalTransactionId: null,
    reversedById: null,
    correction: null,
    warnings: [],
  },
  {
    id: 'e1000000-0000-4000-8000-000000000002',
    type: 'REVERSAL',
    date: '2026-12-01',
    postedAt: '2026-12-15T10:00:00.000Z',
    postings: [{ amount: '5.00', currency: 'LKR', accountId: LKR_ACCOUNT_ID }],
    payee: null,
    notes: null,
    tagIds: [],
    fx: null,
    originalTransactionId: 'f1000000-0000-4000-8000-000000000001',
    reversedById: null,
    correction: null,
    warnings: [],
  },
];

function makeBudget(overrides: Partial<Budget> = {}): Budget {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    month: '2026-12-01',
    categoryId: null,
    limit: '50000.00',
    currency: 'LKR',
    spent: '40000.00',
    percentUsed: '80',
    state: 'NEAR',
    uncovered: [],
    ratesUsed: [],
    limitConversion: null,
    ...overrides,
  };
}

function sampleDashboard(): Dashboard {
  return {
    accounts: [...ACCOUNTS],
    netWorth: { amount: '35000.00', currency: 'LKR', uncovered: [] },
    exchangeDifference: { amount: '-1000.00', currency: 'LKR', uncovered: [] },
    income: { amount: '50000.00', currency: 'LKR', uncovered: [] },
    expenses: { amount: '12000.50', currency: 'LKR', uncovered: [] },
    netCashFlow: { amount: '38000.50', currency: 'LKR', uncovered: [] },
    spendingByCategory: [
      { categoryId: FOOD_ID, total: { amount: '12000.50', currency: 'LKR', uncovered: [] } },
      {
        categoryId: TRANSPORT_ID,
        total: {
          amount: '5000.00',
          currency: 'LKR',
          uncovered: [{ currency: 'EUR', amount: '30.00' }],
        },
      },
      {
        categoryId: HOBBY_ID,
        total: {
          amount: null,
          currency: 'LKR',
          uncovered: [
            { currency: 'USD', amount: '10.00' },
            { currency: 'INR', amount: '500.00' },
          ],
        },
      },
    ],
    recent: [...RECENT],
    budgets: [
      makeBudget({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }),
      makeBudget({
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        categoryId: TRANSPORT_ID,
        limit: '200.00',
        currency: 'USD',
        spent: '25.00',
        percentUsed: '12.5',
        state: 'OK',
        uncovered: [{ currency: 'EUR', amount: '30.00' }],
        ratesUsed: [BUDGET_RATE],
        limitConversion: {
          amount: '60000.00',
          currency: 'LKR',
          rate: '300',
          rateDate: '2026-12-27',
          source: 'MANUAL',
        },
      }),
    ],
    ratesUsed: [MANUAL_RATE],
  };
}

function emptyDashboard(): Dashboard {
  return {
    accounts: [],
    netWorth: { amount: '0.00', currency: 'LKR', uncovered: [] },
    exchangeDifference: { amount: '0.00', currency: 'LKR', uncovered: [] },
    income: { amount: '0.00', currency: 'LKR', uncovered: [] },
    expenses: { amount: '0.00', currency: 'LKR', uncovered: [] },
    netCashFlow: { amount: '0.00', currency: 'LKR', uncovered: [] },
    spendingByCategory: [],
    recent: [],
    budgets: [],
    ratesUsed: [],
  };
}

function stubApi(
  dashboardFor: (month: string) => Dashboard | Promise<Dashboard> = () => sampleDashboard(),
  options: { readonly categories?: readonly Category[] } = {},
): void {
  vi.mocked(apiGet).mockImplementation(((path: string, request?: RequestOptions) =>
    Promise.resolve().then(() => {
      if (path === '/meta/currencies') return CURRENCIES;
      if (path === '/categories') return { items: options.categories ?? CATEGORIES };
      if (path === '/dashboard') {
        return dashboardFor(String(request?.query?.['month'] ?? ''));
      }
      throw new Error(`Unexpected GET ${path}`);
    })) as unknown as typeof apiGet);
}

function dashboardGetMonths(): unknown[] {
  return vi
    .mocked(apiGet)
    .mock.calls.filter(([path]) => path === '/dashboard')
    .map(([, request]) => (request as RequestOptions | undefined)?.query?.['month']);
}

function renderDashboard(hash = '/dashboard') {
  window.history.replaceState(null, '', `/#${hash}`);
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <main>
        <DashboardScreen />
      </main>
    </QueryClientProvider>,
  );
}

async function renderLoaded(hash = '/dashboard?month=2026-12-01'): Promise<void> {
  renderDashboard(hash);
  await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
  await waitFor(() => expect(screen.queryByText('Loading dashboard…')).not.toBeInTheDocument());
}

const currentColomboMonth = () => `${todayIsoDate('Asia/Colombo').slice(0, 7)}-01`;

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  window.history.replaceState(null, '', '/');
  stubApi();
});

describe('DashboardScreen listing and presentation', () => {
  it('renders summary totals, per-account valuations with rate labels, categories, budgets, recent activity and rates used', async () => {
    await renderLoaded();

    expect(dashboardGetMonths()).toEqual(['2026-12-01']);
    expect(screen.getByText(/Showing figures for/)).toHaveTextContent('December 2026');

    const netWorth = screen.getByRole('article', { name: 'Net worth' });
    expect(within(netWorth).getByText('LKR 35,000.00')).toBeInTheDocument();
    expect(netWorth).toHaveTextContent('Exchange difference is not included.');

    const exchange = screen.getByRole('article', { name: 'Exchange difference' });
    expect(within(exchange).getByText('LKR -1,000.00')).toBeInTheDocument();
    expect(exchange).toHaveTextContent('hidden clearing accounts');
    expect(exchange).toHaveTextContent('shown separately from your account net worth');

    expect(within(screen.getByRole('article', { name: 'Income' })).getByText('LKR 50,000.00')).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Net expenses' })).getByText('LKR 12,000.50')).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Net cash flow' })).getByText('LKR 38,000.50')).toBeInTheDocument();

    const accountsRegion = screen.getByRole('region', { name: 'Accounts' });
    const usdCard = within(accountsRegion).getByRole('article', { name: 'Bank USD' });
    expect(within(usdCard).getByText('USD 100.00')).toBeInTheDocument();
    expect(within(usdCard).getByText('LKR 30,000.00')).toBeInTheDocument();
    expect(usdCard).toHaveTextContent('Rate 300 · rate date 27/12/2026 · source MANUAL');
    const eurCard = within(accountsRegion).getByRole('article', { name: 'Wallet EUR' });
    expect(within(eurCard).getByText('EUR 50.00')).toBeInTheDocument();
    expect(eurCard).toHaveTextContent('Rate missing — shown in EUR only, not included in converted totals.');
    const lkrCard = within(accountsRegion).getByRole('article', { name: 'Cash LKR' });
    expect(lkrCard).toHaveTextContent('source SAME_CURRENCY');

    const spendingRegion = screen.getByRole('region', { name: 'Spending by category' });
    const food = within(spendingRegion).getByRole('article', { name: 'Food' });
    expect(within(food).getByText('LKR 12,000.50')).toBeInTheDocument();
    const transport = within(spendingRegion).getByRole('article', { name: 'Transport' });
    expect(within(transport).getByText('LKR 5,000.00')).toBeInTheDocument();
    const transportAlert = within(transport).getByRole('alert');
    expect(transportAlert).toHaveTextContent('Rate missing — some amounts are not included');
    expect(transportAlert).toHaveTextContent('EUR 30.00');
    expect(transportAlert).toHaveTextContent('not added to the converted subtotal above');
    expect(within(transport).queryByText('LKR 5,030.00')).not.toBeInTheDocument();
    const hobby = within(spendingRegion).getByRole('article', { name: 'Old hobby (archived)' });
    const hobbyAlert = within(hobby).getByRole('alert');
    expect(hobbyAlert).toHaveTextContent('Rate missing — no combined total');
    expect(hobbyAlert).toHaveTextContent('shown separately by currency and never added together');
    expect(hobbyAlert).toHaveTextContent('USD 10.00');
    expect(hobbyAlert).toHaveTextContent('INR 500.00');

    const budgetsRegion = screen.getByRole('region', { name: 'Budgets' });
    const overall = within(budgetsRegion).getByRole('article', { name: 'Overall budget' });
    expect(within(overall).getByText('LKR 50,000.00')).toBeInTheDocument();
    expect(within(overall).getByText('LKR 40,000.00')).toBeInTheDocument();
    expect(overall).toHaveTextContent('80% used · Near limit');
    const overallBar = within(overall).getByRole('progressbar', { name: 'Overall budget progress' });
    expect(overallBar).toHaveAttribute('aria-valuemin', '0');
    expect(overallBar).toHaveAttribute('aria-valuemax', '100');
    expect(overallBar).toHaveAttribute('aria-valuenow', '80');
    expect(overallBar).toHaveAttribute('aria-valuetext', '80% used, NEAR (Near limit)');
    const transportBudget = within(budgetsRegion).getByRole('article', { name: 'Transport' });
    expect(transportBudget).toHaveTextContent('Converted limit: LKR 60,000.00 at rate 300 · rate date 27/12/2026 · source MANUAL');
    const budgetBar = within(transportBudget).getByRole('progressbar', { name: 'Transport progress' });
    expect(budgetBar).toHaveAttribute('aria-valuenow', '12');
    expect(budgetBar).toHaveAttribute('aria-valuetext', '12.5% used, OK (Within budget)');
    expect(within(transportBudget).getByRole('alert')).toHaveTextContent('EUR 30.00');

    const recentRegion = screen.getByRole('region', { name: 'Recent transactions' });
    const recentList = within(recentRegion).getByRole('list', { name: 'Recent transactions' });
    const items = Array.from(recentList.children) as HTMLElement[];
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Expense');
    expect(items[0]).toHaveTextContent('Cafe');
    expect(items[0]).toHaveTextContent('Effective 10/12/2026');
    expect(items[0]).toHaveTextContent('Bank USD: USD -10.00');
    expect(within(items[0]!).getByRole('link', { name: 'View transaction d1000000 in history' })).toHaveAttribute(
      'href',
      '#/history?transaction=d1000000-0000-4000-8000-000000000001',
    );
    expect(items[1]).toHaveTextContent('Reversal');
    expect(items[1]).toHaveTextContent('Effective 01/12/2026');
    expect(items[1]).toHaveTextContent('Posted 15/12/2026');

    const ratesRegion = screen.getByRole('region', { name: 'Rates used' });
    expect(within(ratesRegion).getByText('Rates used (2)')).toBeInTheDocument();
    expect(ratesRegion).toHaveTextContent('USD → LKR · rate 300 · 27/12/2026 · MANUAL');
    expect(ratesRegion).toHaveTextContent('EUR → LKR · rate 330 · 26/12/2026 · CBSL');

    await expectNoA11yViolations(document.body);
  });

  it('shows uncovered currencies and null amounts separately for totals, never a combined total', async () => {
    stubApi(() => ({
      ...sampleDashboard(),
      netWorth: {
        amount: '100.00',
        currency: 'LKR',
        uncovered: [{ currency: 'EUR', amount: '30.00' }],
      },
      netCashFlow: {
        amount: null,
        currency: 'LKR',
        uncovered: [
          { currency: 'USD', amount: '10.00' },
          { currency: 'INR', amount: '500.00' },
        ],
      },
    }));
    await renderLoaded();

    const netWorth = screen.getByRole('article', { name: 'Net worth' });
    expect(within(netWorth).getByText('LKR 100.00')).toBeInTheDocument();
    const netWorthAlert = within(netWorth).getByRole('alert');
    expect(netWorthAlert).toHaveTextContent('Rate missing — some amounts are not included');
    expect(netWorthAlert).toHaveTextContent('EUR 30.00');
    expect(within(netWorth).queryByText('LKR 130.00')).not.toBeInTheDocument();

    const cashFlow = screen.getByRole('article', { name: 'Net cash flow' });
    const cashFlowAlert = within(cashFlow).getByRole('alert');
    expect(cashFlowAlert).toHaveTextContent('Rate missing — no combined total');
    expect(cashFlowAlert).toHaveTextContent('USD 10.00');
    expect(cashFlowAlert).toHaveTextContent('INR 500.00');
    expect(within(cashFlow).queryByText(/^LKR\s?[\d,]+/)).not.toBeInTheDocument();
  });

  it('defaults to the current month in the user time zone and updates the month via the selector', async () => {
    stubApi((month) => ({
      ...sampleDashboard(),
      netWorth: { amount: month === '2026-11-01' ? '111.00' : '222.00', currency: 'LKR', uncovered: [] },
    }));
    renderDashboard('/dashboard');
    await screen.findByText(/Showing figures for/);
    expect(dashboardGetMonths()).toEqual([currentColomboMonth()]);
    expect(dashboardGetMonths()[0]).toBe(currentColomboMonth());

    const monthInput = screen.getByLabelText('Month');
    fireEvent.change(monthInput, { target: { value: '2026-13' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show month' }));
    expect(screen.getByText('Enter a month as YYYY-MM.')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/dashboard');

    fireEvent.change(monthInput, { target: { value: '2026-11' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Choose dashboard month' }));
    await waitFor(() => expect(window.location.hash).toBe('#/dashboard?month=2026-11-01'));
    await waitFor(() => expect(dashboardGetMonths()).toContain('2026-11-01'));
    expect(await screen.findByText('LKR 111.00')).toBeInTheDocument();
    expect(screen.getByText(/Showing figures for/)).toHaveTextContent('November 2026');
  });

  it('shows loading, error with Retry-After and retry, and all empty states', async () => {
    let pending = true;
    let fail = true;
    stubApi(() => {
      if (pending) return new Promise<Dashboard>(() => undefined);
      if (fail) {
        return Promise.reject(
          new ApiError({
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Too many requests.',
            requestId: 'req-dash-429',
            retryAfterSeconds: 20,
          }),
        );
      }
      return emptyDashboard();
    });
    const first = renderDashboard('/dashboard?month=2026-12-01');
    expect(await screen.findByText('Loading dashboard…')).toBeInTheDocument();
    first.unmount();

    pending = false;
    renderDashboard('/dashboard?month=2026-12-01');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load dashboard');
    expect(alert).toHaveTextContent('Too many requests. Try again in 20 seconds.');
    expect(alert).toHaveTextContent('Reference: req-dash-429');

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No accounts yet')).toBeInTheDocument();
    expect(screen.getByText('No spending for December 2026')).toBeInTheDocument();
    expect(screen.getByText('No budgets for December 2026')).toBeInTheDocument();
    expect(screen.getByText('No transactions yet')).toBeInTheDocument();
    expect(screen.getByText('No exchange rates were used in these figures.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Accounts' })).toHaveAttribute('href', '#/accounts');
    expect(screen.getByRole('link', { name: 'Go to Budgets' })).toHaveAttribute('href', '#/budgets');
    expect(screen.getByRole('link', { name: 'New entry' })).toHaveAttribute('href', '#/entry');
    await expectNoA11yViolations(document.body);
  });
});
