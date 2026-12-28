import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiGet, type RequestOptions } from '../../lib/api-client';
import { todayIsoDate } from '../../lib/format';
import type { User } from '../../lib/types';
import type {
  BalanceReport,
  Category,
  CategoryReport,
  IncomeExpenseReport,
  Rate,
} from '../../lib/ledger-types';
import { expectNoA11yViolations } from '../../test/axe';
import { createTestQueryClient } from '../../test/utils';
import ReportsScreen from './index';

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
    { code: 'INR', decimalPlaces: 2 },
  ],
};

const FOOD_ID = '11111111-1111-4111-8111-111111111111';
const TRANSPORT_ID = '22222222-2222-4222-8222-222222222222';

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
];

const RATE: Rate = {
  id: '7',
  base: 'USD',
  quote: 'LKR',
  date: '2026-11-20',
  rate: '300',
  source: 'MANUAL',
};

const INCOME_EXPENSE: IncomeExpenseReport = {
  periods: [
    {
      from: '2026-11-01',
      to: '2026-11-30',
      income: { amount: '50000.00', currency: 'LKR', uncovered: [] },
      expenses: { amount: '12000.50', currency: 'LKR', uncovered: [] },
      netCashFlow: { amount: '37999.50', currency: 'LKR', uncovered: [] },
    },
    {
      from: '2026-11-01',
      to: '2026-11-15',
      income: {
        amount: '30000.00',
        currency: 'LKR',
        uncovered: [{ currency: 'EUR', amount: '30.00' }],
      },
      expenses: {
        amount: null,
        currency: 'LKR',
        uncovered: [{ currency: 'USD', amount: '10.00' }],
      },
      netCashFlow: {
        amount: null,
        currency: 'LKR',
        uncovered: [{ currency: 'USD', amount: '10.00' }],
      },
    },
  ],
  ratesUsed: [RATE],
};

const CATEGORY_REPORT: CategoryReport = {
  items: [
    { categoryId: FOOD_ID, total: { amount: '12000.50', currency: 'LKR', uncovered: [] } },
    {
      categoryId: TRANSPORT_ID,
      total: {
        amount: null,
        currency: 'LKR',
        uncovered: [{ currency: 'EUR', amount: '30.00' }],
      },
    },
  ],
  ratesUsed: [RATE],
};

const BALANCE_REPORT: BalanceReport = {
  points: [
    {
      date: '2026-11-30',
      netWorth: { amount: '75000.00', currency: 'LKR', uncovered: [] },
      exchangeDifference: { amount: '-1000.00', currency: 'LKR', uncovered: [] },
    },
    {
      date: '2026-11-15',
      netWorth: {
        amount: '100.00',
        currency: 'LKR',
        uncovered: [{ currency: 'USD', amount: '10.00' }],
      },
      exchangeDifference: {
        amount: null,
        currency: 'LKR',
        uncovered: [{ currency: 'EUR', amount: '5.00' }],
      },
    },
  ],
  ratesUsed: [RATE],
};

interface StubOptions {
  readonly incomeExpense?: () => IncomeExpenseReport | Promise<IncomeExpenseReport>;
  readonly categories?: () => CategoryReport | Promise<CategoryReport>;
  readonly balance?: () => BalanceReport | Promise<BalanceReport>;
}

function stubApi(options: StubOptions = {}): void {
  vi.mocked(apiGet).mockImplementation(((path: string) =>
    Promise.resolve().then(() => {
      if (path === '/meta/currencies') return CURRENCIES;
      if (path === '/categories') return { items: CATEGORIES };
      if (path === '/reports/income-expense') {
        return options.incomeExpense?.() ?? INCOME_EXPENSE;
      }
      if (path === '/reports/categories') return options.categories?.() ?? CATEGORY_REPORT;
      if (path === '/reports/balance-history') return options.balance?.() ?? BALANCE_REPORT;
      throw new Error(`Unexpected GET ${path}`);
    })) as unknown as typeof apiGet);
}

function reportCalls(path?: string): { path: string; query: Record<string, unknown> | undefined }[] {
  return vi
    .mocked(apiGet)
    .mock.calls.filter(([called]) => called.startsWith('/reports'))
    .filter(([called]) => path === undefined || called === path)
    .map(([called, request]) => ({
      path: called,
      query: (request as RequestOptions | undefined)?.query as Record<string, unknown> | undefined,
    }));
}

function renderReports(hash = '/reports?from=2026-11-01&to=2026-11-30&interval=month') {
  window.history.replaceState(null, '', `/#${hash}`);
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <main>
        <ReportsScreen />
      </main>
    </QueryClientProvider>,
  );
}

async function renderLoaded(
  hash = '/reports?from=2026-11-01&to=2026-11-30&interval=month',
): Promise<void> {
  renderReports(hash);
  await screen.findByRole('heading', { level: 1, name: 'Reports' });
  await waitFor(() => expect(screen.queryByText(/Loading reports…/)).not.toBeInTheDocument());
}

const NOVEMBER_HASH = '/reports?from=2026-11-01&to=2026-11-30&interval=month';

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  window.history.replaceState(null, '', '/');
  stubApi();
});

describe('ReportsScreen views and range', () => {
  it('renders the income vs expense view with exact query params, money strings, missing-rate cases and rates used', async () => {
    await renderLoaded();

    expect(reportCalls('/reports/income-expense')).toEqual([
      {
        path: '/reports/income-expense',
        query: { from: '2026-11-01', to: '2026-11-30', interval: 'month' },
      },
    ]);
    expect(screen.getByText(/Showing/)).toHaveTextContent('01/11/2026 to 30/11/2026');
    expect(screen.getByText(/Showing/)).toHaveTextContent('grouped by month');

    const panel = screen.getByRole('tabpanel', { name: 'Income vs expense' });
    expect(panel).toHaveTextContent(
      "Flows use each transaction's effective date. A reversal is counted in the period of the original transaction's effective date; its posting date is shown on the History row.",
    );
    const first = within(panel).getByRole('article', { name: '01/11/2026 – 30/11/2026' });
    expect(within(first).getByText('LKR 50,000.00')).toBeInTheDocument();
    expect(within(first).getByText('LKR 12,000.50')).toBeInTheDocument();
    expect(within(first).getByText('LKR 37,999.50')).toBeInTheDocument();

    const second = within(panel).getByRole('article', { name: '01/11/2026 – 15/11/2026' });
    expect(within(second).getByText('LKR 30,000.00')).toBeInTheDocument();
    const alerts = within(second).getAllByRole('alert');
    expect(alerts).toHaveLength(3);
    expect(alerts[0]).toHaveTextContent('Rate missing — some amounts are not included');
    expect(alerts[0]).toHaveTextContent('EUR 30.00');
    expect(alerts[1]).toHaveTextContent('Rate missing — no combined total');
    expect(alerts[1]).toHaveTextContent('USD 10.00');
    expect(alerts[2]).toHaveTextContent('Rate missing — no combined total');
    expect(within(alerts[1]!).queryByText(/^LKR\s?[\d,]+/)).not.toBeInTheDocument();
    expect(within(alerts[2]!).queryByText(/^LKR\s?[\d,]+/)).not.toBeInTheDocument();
    expect(within(second).queryByText(/LKR 30,010/)).not.toBeInTheDocument();

    expect(panel).toHaveTextContent('Rates used (1)');
    expect(panel).toHaveTextContent('USD → LKR · rate 300 · 20/11/2026 · MANUAL');
    await expectNoA11yViolations(document.body);
  });

  it('switches views by click and keyboard, loading category and balance reports with the same range', async () => {
    await renderLoaded();

    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Income vs expense',
      'Category breakdown',
      'Balance history',
    ]);
    const incomeTab = screen.getByRole('tab', { name: 'Income vs expense' });
    const categoryTab = screen.getByRole('tab', { name: 'Category breakdown' });
    const balanceTab = screen.getByRole('tab', { name: 'Balance history' });
    expect(incomeTab).toHaveAttribute('aria-selected', 'true');
    expect(incomeTab).toHaveAttribute('tabindex', '0');
    expect(categoryTab).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel', { name: 'Income vs expense' })).toBeVisible();

    fireEvent.click(categoryTab);
    await waitFor(() => expect(categoryTab).toHaveAttribute('aria-selected', 'true'));
    expect(reportCalls('/reports/categories')).toEqual([
      {
        path: '/reports/categories',
        query: { from: '2026-11-01', to: '2026-11-30', interval: 'month' },
      },
    ]);
    const categoryPanel = screen.getByRole('tabpanel', { name: 'Category breakdown' });
    const food = await within(categoryPanel).findByRole('article', { name: 'Food' });
    expect(within(food).getByText('LKR 12,000.50')).toBeInTheDocument();
    const transport = within(categoryPanel).getByRole('article', { name: 'Transport' });
    expect(within(transport).getByRole('alert')).toHaveTextContent('Rate missing — no combined total');
    expect(within(transport).getByRole('alert')).toHaveTextContent('EUR 30.00');
    expect(categoryPanel).toHaveTextContent('USD → LKR · rate 300 · 20/11/2026 · MANUAL');
    await expectNoA11yViolations(document.body);

    categoryTab.focus();
    fireEvent.keyDown(categoryTab, { key: 'ArrowRight' });
    expect(balanceTab).toHaveFocus();
    expect(balanceTab).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(reportCalls('/reports/balance-history')).toHaveLength(1));
    expect(reportCalls('/reports/balance-history')[0]?.query).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      interval: 'month',
    });
    const balancePanel = screen.getByRole('tabpanel', { name: 'Balance history' });
    const point = await within(balancePanel).findByRole('article', {
      name: 'Period end 30/11/2026',
    });
    expect(within(point).getByText('LKR 75,000.00')).toBeInTheDocument();
    expect(within(point).getByText('LKR -1,000.00')).toBeInTheDocument();
    expect(balancePanel).toHaveTextContent('shown separately from net worth');
    const missing = within(balancePanel).getByRole('article', { name: 'Period end 15/11/2026' });
    expect(within(missing).getAllByRole('alert')).toHaveLength(2);
    expect(missing).toHaveTextContent('USD 10.00');
    expect(missing).toHaveTextContent('EUR 5.00');
    await expectNoA11yViolations(document.body);

    fireEvent.keyDown(balanceTab, { key: 'Home' });
    expect(incomeTab).toHaveFocus();
    expect(incomeTab).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(incomeTab, { key: 'ArrowLeft' });
    expect(balanceTab).toHaveFocus();
    fireEvent.keyDown(balanceTab, { key: 'End' });
    expect(balanceTab).toHaveFocus();
    expect(balanceTab).toHaveAttribute('aria-selected', 'true');
    await expectNoA11yViolations(document.body);
  });

  it('uses the current month as the default range in the user time zone', async () => {
    const today = todayIsoDate('Asia/Colombo');
    stubApi({
      incomeExpense: () => ({ periods: [], ratesUsed: [] }),
    });
    await renderLoaded('/reports');
    await waitFor(() => expect(reportCalls('/reports/income-expense')).toHaveLength(1));
    expect(reportCalls('/reports/income-expense')[0]?.query).toEqual({
      from: `${today.slice(0, 7)}-01`,
      to: today,
      interval: 'month',
    });
    expect(screen.getByLabelText('From')).toHaveValue(`${today.slice(0, 7)}-01`);
    expect(screen.getByLabelText('To')).toHaveValue(today);
    expect(screen.getByLabelText('Interval')).toHaveValue('month');
  });

  it('validates dates client-side (from > to, out of range) and updates the URL and query on submit', async () => {
    await renderLoaded();
    const fromInput = screen.getByLabelText('From');
    const toInput = screen.getByLabelText('To');
    expect(fromInput).toHaveValue('2026-11-01');
    expect(toInput).toHaveValue('2026-11-30');

    fireEvent.change(fromInput, { target: { value: '2026-11-20' } });
    fireEvent.change(toInput, { target: { value: '2026-11-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show report' }));
    expect(screen.getByText('The end date must not be before the start date.')).toBeInTheDocument();
    expect(toInput).toHaveAttribute('aria-invalid', 'true');
    expect(window.location.hash).toBe(`#${NOVEMBER_HASH}`);
    expect(reportCalls('/reports/income-expense')).toHaveLength(1);

    fireEvent.change(fromInput, { target: { value: '1999-12-31' } });
    fireEvent.change(toInput, { target: { value: '2026-11-30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show report' }));
    expect(
      screen.getAllByText(/Date must be between 2000-01-01 and \d{4}-\d{2}-\d{2}\./).length,
    ).toBeGreaterThan(0);
    expect(fromInput).toHaveAttribute('aria-invalid', 'true');
    expect(reportCalls('/reports/income-expense')).toHaveLength(1);

    fireEvent.change(fromInput, { target: { value: '2026-11-10' } });
    fireEvent.change(toInput, { target: { value: '2026-11-10' } });
    fireEvent.change(screen.getByLabelText('Interval'), { target: { value: 'week' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show report' }));
    await waitFor(() =>
      expect(window.location.hash).toBe('#/reports?from=2026-11-10&to=2026-11-10&interval=week'),
    );
    await waitFor(() =>
      expect(reportCalls('/reports/income-expense').at(-1)?.query).toEqual({
        from: '2026-11-10',
        to: '2026-11-10',
        interval: 'week',
      }),
    );
    expect(screen.getByLabelText('Interval')).toHaveValue('week');
  });

  it('shows loading, empty, 429 and retry states for the active view', async () => {
    let pending = true;
    let fail = true;
    stubApi({
      incomeExpense: () => {
        if (pending) return new Promise<IncomeExpenseReport>(() => undefined);
        if (fail) {
          return Promise.reject(
            new ApiError({
              status: 429,
              code: 'RATE_LIMITED',
              message: 'Too many requests.',
              requestId: 'req-report-429',
              retryAfterSeconds: 5,
            }),
          );
        }
        return { periods: [], ratesUsed: [] };
      },
      categories: () => ({ items: [], ratesUsed: [] }),
      balance: () => ({ points: [], ratesUsed: [] }),
    });
    const first = renderReports(NOVEMBER_HASH);
    expect(await screen.findByText('Loading income and expenses…')).toBeInTheDocument();
    first.unmount();

    pending = false;
    renderReports(NOVEMBER_HASH);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load report');
    expect(alert).toHaveTextContent('Too many requests. Try again in 5 seconds.');
    expect(alert).toHaveTextContent('Reference: req-report-429');

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No periods in this range')).toBeInTheDocument();
    expect(screen.getByText('No exchange rates were used in these figures.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Category breakdown' }));
    expect(await screen.findByText('No category activity in this range')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Balance history' }));
    expect(await screen.findByText('No balance history points in this range')).toBeInTheDocument();
    await expectNoA11yViolations(document.body);
  });

  it('surfaces server 422 field errors on the range controls and non-field errors in the error state', async () => {
    stubApi({
      incomeExpense: () =>
        Promise.reject(
          new ApiError({
            status: 422,
            code: 'VALIDATION_FAILED',
            message: 'Check the report range.',
            requestId: 'req-report-422',
            fields: [
              { path: 'from', code: 'OUT_OF_RANGE', message: 'From date is out of range.' },
              { path: 'to', code: 'OUT_OF_RANGE', message: 'To date is out of range.' },
            ],
          }),
        ),
    });
    await renderLoaded();
    expect(await screen.findByText('From date is out of range.')).toBeInTheDocument();
    expect(screen.getByText('To date is out of range.')).toBeInTheDocument();
    expect(screen.getByLabelText('From')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('To')).toHaveAttribute('aria-invalid', 'true');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Check the report range');
    expect(alert).toHaveTextContent('Reference: req-report-422');

    stubApi({
      incomeExpense: () =>
        Promise.reject(
          new ApiError({
            status: 422,
            code: 'DATE_OUT_OF_RANGE',
            message: 'The date is out of range.',
            requestId: 'req-report-date',
          }),
        ),
    });
    const second = renderReports(NOVEMBER_HASH);
    expect(await screen.findByText('The date is out of range.')).toBeInTheDocument();
    expect(screen.getByText('Could not load report')).toBeInTheDocument();
    expect(second.container.querySelector('main')).not.toBeNull();
    expect(reportCalls('/reports/income-expense').length).toBeGreaterThanOrEqual(2);
  });
});
