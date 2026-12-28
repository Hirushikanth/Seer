import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDeleteIdempotent,
  apiGet,
  apiPatchIdempotent,
  apiPostIdempotent,
  type RequestOptions,
} from '../../lib/api-client';
import { todayIsoDate } from '../../lib/format';
import type { User } from '../../lib/types';
import type { Budget, Category } from '../../lib/ledger-types';
import { expectNoA11yViolations } from '../../test/axe';
import { createTestQueryClient } from '../../test/utils';
import BudgetsScreen from './index';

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
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPostIdempotent: vi.fn(),
    apiPatchIdempotent: vi.fn(),
    apiDeleteIdempotent: vi.fn(),
  };
});

vi.mock('../../lib/session-context', () => ({
  useSession: () => mocks.session,
}));

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

const FOOD_ID = '11111111-1111-4111-8111-111111111111';
const TRANSPORT_ID = '22222222-2222-4222-8222-222222222222';
const SALARY_ID = '33333333-3333-4333-8333-333333333333';
const SUBSCRIPTIONS_ID = '44444444-4444-4444-8444-444444444444';
const OLD_HOBBY_ID = '55555555-5555-4555-8555-555555555555';
const ARCHIVED_AT = '2026-06-01T00:00:00.000Z';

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
    id: SALARY_ID,
    name: 'Salary',
    kind: 'INCOME',
    parentId: null,
    archivedAt: null,
    systemKey: 'income_salary',
    builtIn: true,
  },
  {
    id: SUBSCRIPTIONS_ID,
    name: 'Subscriptions',
    kind: 'EXPENSE',
    parentId: null,
    archivedAt: null,
    systemKey: null,
    builtIn: false,
  },
  {
    id: OLD_HOBBY_ID,
    name: 'Old hobby',
    kind: 'EXPENSE',
    parentId: null,
    archivedAt: ARCHIVED_AT,
    systemKey: null,
    builtIn: false,
  },
];

const CURRENCIES = [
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

const OVERALL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FOOD_BUDGET_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TRANSPORT_BUDGET_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const HOBBY_BUDGET_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function makeBudget(overrides: Partial<Budget> = {}): Budget {
  const base: Budget = {
    id: OVERALL_ID,
    month: '2026-12-01',
    categoryId: null,
    limit: '50000.00',
    currency: 'LKR',
    spent: '0.00',
    percentUsed: '0',
    state: 'OK',
    uncovered: [],
    ratesUsed: [],
    limitConversion: null,
  };
  return { ...base, ...overrides };
}

function sampleBudgets(month: string): Budget[] {
  return [
    makeBudget({
      id: OVERALL_ID,
      month,
      categoryId: null,
      limit: '50000.00',
      currency: 'LKR',
      spent: '40000.00',
      percentUsed: '80',
      state: 'NEAR',
    }),
    makeBudget({
      id: FOOD_BUDGET_ID,
      month,
      categoryId: FOOD_ID,
      limit: '10000.00',
      currency: 'LKR',
      spent: '10000.00',
      percentUsed: '100',
      state: 'OVER',
    }),
    makeBudget({
      id: TRANSPORT_BUDGET_ID,
      month,
      categoryId: TRANSPORT_ID,
      limit: '200.00',
      currency: 'USD',
      spent: '25.00',
      percentUsed: '12.5',
      state: 'OK',
      uncovered: [{ currency: 'EUR', amount: '30.00' }],
    }),
    makeBudget({
      id: HOBBY_BUDGET_ID,
      month,
      categoryId: OLD_HOBBY_ID,
      limit: '1000.00',
      currency: 'LKR',
      spent: '750.00',
      percentUsed: '75',
      state: 'OK',
    }),
  ];
}

function stubApiGet(
  impl: (path: string, options?: RequestOptions) => Promise<unknown>,
): void {
  vi.mocked(apiGet).mockImplementation(((path: string, options?: RequestOptions) =>
    impl(path, options)) as unknown as typeof apiGet);
}

function stubBudgetApi(
  budgetsFor: (month: string) => unknown | Promise<unknown> = (month) => ({
    items: sampleBudgets(month),
  }),
): void {
  stubApiGet((path, options) => {
    if (path === '/meta/currencies') return Promise.resolve({ items: CURRENCIES });
    if (path === '/categories') return Promise.resolve({ items: CATEGORIES });
    if (path === '/budgets') {
      const month = String(options?.query?.['month'] ?? '');
      return Promise.resolve(budgetsFor(month));
    }
    return Promise.reject(new Error(`Unexpected GET ${path}`));
  });
}

function budgetsGetCalls(): number {
  return vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/budgets').length;
}

function lastBudgetsGetMonth(): unknown {
  const call = vi
    .mocked(apiGet)
    .mock.calls.filter(([path]) => path === '/budgets')
    .at(-1);
  const options = call?.[1] as RequestOptions | undefined;
  return options?.query?.['month'];
}

function mockPostResolved(budget: Budget): void {
  vi.mocked(apiPostIdempotent).mockResolvedValue({
    data: budget,
    idempotencyKey: 'test-key',
    replayed: false,
  } as never);
}

function mockPatchResolved(budget: Budget): void {
  vi.mocked(apiPatchIdempotent).mockResolvedValue({
    data: budget,
    idempotencyKey: 'test-key',
    replayed: false,
  } as never);
}

function mockDeleteResolved(replayed = false): void {
  vi.mocked(apiDeleteIdempotent).mockResolvedValue({
    data: undefined,
    idempotencyKey: 'test-key',
    replayed,
  } as never);
}

function renderBudgets(hash = '/budgets') {
  window.history.replaceState(null, '', `/#${hash}`);
  const queryClient = createTestQueryClient();
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <main>
        <BudgetsScreen />
      </main>
    </QueryClientProvider>,
  );
  return { ...utils, queryClient, invalidateSpy };
}

async function renderLoaded(hash = '/budgets?month=2026-12-01') {
  const rendered = renderBudgets(hash);
  await screen.findByRole('heading', { name: 'Budgets' });
  await waitFor(() => {
    expect(screen.queryByText(/Loading budgets/)).not.toBeInTheDocument();
  });
  return rendered;
}

function openCreateDialog(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Add budget' }));
  return screen.getByRole('dialog', { name: 'Add budget' });
}

const currentColomboMonth = () => `${todayIsoDate('Asia/Colombo').slice(0, 7)}-01`;

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPostIdempotent).mockReset();
  vi.mocked(apiPatchIdempotent).mockReset();
  vi.mocked(apiDeleteIdempotent).mockReset();
  window.history.replaceState(null, '', '/');
  stubBudgetApi();
});

describe('BudgetsScreen listing', () => {
  it('defaults to the current month in the user time zone and renders progress, states and uncovered spending', async () => {
    renderBudgets('/budgets');
    await screen.findByText(/Showing budgets for/);
    const currentMonth = currentColomboMonth();
    expect(lastBudgetsGetMonth()).toBe(currentMonth);
    expect(screen.getByText(/Showing budgets for/)).toHaveTextContent(currentMonth);

    const overall = await screen.findByRole('article', { name: 'Overall budget' });
    expect(within(overall).getByText('LKR 50,000.00')).toBeInTheDocument();
    expect(within(overall).getByText('LKR 40,000.00')).toBeInTheDocument();
    expect(within(overall).getByText('NEAR')).toBeInTheDocument();
    expect(overall).toHaveTextContent('80% used · Near limit');
    const overallBar = within(overall).getByRole('progressbar', {
      name: 'Overall budget progress',
    });
    expect(overallBar).toHaveAttribute('aria-valuenow', '80');
    expect(overallBar).toHaveAttribute('aria-valuetext', '80% used, NEAR (Near limit)');

    const food = screen.getByRole('article', { name: 'Food' });
    expect(within(food).getAllByText('LKR 10,000.00')).toHaveLength(2);
    expect(within(food).getByText('OVER')).toBeInTheDocument();
    expect(food).toHaveTextContent('100% used · Limit reached');
    expect(within(food).queryByRole('alert')).not.toBeInTheDocument();

    const transport = screen.getByRole('article', { name: 'Transport' });
    expect(within(transport).getByText('USD 200.00')).toBeInTheDocument();
    expect(within(transport).getByText('USD 25.00')).toBeInTheDocument();
    expect(within(transport).getByText('OK')).toBeInTheDocument();
    expect(transport).toHaveTextContent('12.5% used · Within budget');
    const uncovered = within(transport).getByRole('alert');
    expect(uncovered).toHaveTextContent('Rate missing — some spending is not included');
    expect(uncovered).toHaveTextContent('EUR 30.00');
    expect(uncovered).toHaveTextContent(
      'These amounts could not be converted to USD, so they are not added to the spent total above:',
    );
    // No invented combined total: uncovered 30.00 is never folded into the 25.00 spent amount.
    expect(within(transport).queryByText(/USD 55\.00/)).not.toBeInTheDocument();

    const hobby = screen.getByRole('article', { name: 'Old hobby' });
    expect(within(hobby).getByText('Archived category')).toBeInTheDocument();
    expect(within(hobby).getByText(/read-only and can only be deleted/)).toBeInTheDocument();
    expect(
      within(hobby).queryByRole('button', { name: 'Edit budget for Old hobby' }),
    ).not.toBeInTheDocument();
    expect(
      within(hobby).getByRole('button', { name: 'Delete budget for Old hobby' }),
    ).toBeInTheDocument();

    await expectNoA11yViolations(document.body);
  });

  it('uses the month query parameter and changes month through the selector with validation', async () => {
    stubBudgetApi((month) => {
      if (month === '2026-11-01') {
        return {
          items: [
            makeBudget({
              id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
              month: '2026-11-01',
              categoryId: null,
              limit: '111.00',
              spent: '11.00',
              percentUsed: '9.91',
            }),
          ],
        };
      }
      if (month === '2026-12-01') {
        return { items: [makeBudget({ id: OVERALL_ID, month: '2026-12-01' })] };
      }
      return { items: [] };
    });
    renderBudgets('/budgets?month=2026-11-01');
    await screen.findByText('November 2026');
    expect(lastBudgetsGetMonth()).toBe('2026-11-01');
    expect(await screen.findByRole('article', { name: 'Overall budget' })).toBeInTheDocument();
    expect(screen.getByText('LKR 111.00')).toBeInTheDocument();

    const monthInput = screen.getByLabelText('Month');
    fireEvent.change(monthInput, { target: { value: '2026-13' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show month' }));
    expect(screen.getByText('Enter a month as YYYY-MM.')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/budgets?month=2026-11-01');
    expect(budgetsGetCalls()).toBe(1);

    fireEvent.change(monthInput, { target: { value: '2026-12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show month' }));
    await waitFor(() => expect(window.location.hash).toBe('#/budgets?month=2026-12-01'));
    await waitFor(() => expect(lastBudgetsGetMonth()).toBe('2026-12-01'));
    expect(await screen.findByText('December 2026')).toBeInTheDocument();
    expect(await screen.findByRole('article', { name: 'Overall budget' })).toBeInTheDocument();
  });

  it('shows loading, an error state with rate-limit retry copy, and an empty state', async () => {
    let budgetsPending = true;
    stubApiGet((path) => {
      if (path === '/meta/currencies') return Promise.resolve({ items: CURRENCIES });
      if (path === '/categories') return Promise.resolve({ items: CATEGORIES });
      if (path === '/budgets') {
        return budgetsPending
          ? new Promise(() => undefined)
          : Promise.resolve({ items: [] });
      }
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });
    const first = renderBudgets('/budgets?month=2026-12-01');
    expect(await screen.findByText('Loading budgets…')).toBeInTheDocument();
    first.unmount();

    let fail = true;
    stubApiGet((path) => {
      if (path === '/meta/currencies') return Promise.resolve({ items: CURRENCIES });
      if (path === '/categories') return Promise.resolve({ items: CATEGORIES });
      if (path === '/budgets') {
        if (fail) {
          return Promise.reject(
            new ApiError({
              status: 429,
              code: 'RATE_LIMITED',
              message: 'Too many requests.',
              requestId: 'req-list',
              retryAfterSeconds: 20,
            }),
          );
        }
        return Promise.resolve({ items: [] });
      }
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });
    budgetsPending = false;
    renderBudgets('/budgets?month=2026-12-01');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load budgets');
    expect(alert).toHaveTextContent('Too many requests. Try again in 20 seconds.');
    expect(alert).toHaveTextContent('Reference: req-list');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No budgets for December 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add your first budget' })).toBeInTheDocument();
    // Initial pending render + error render + retry = 3 GET /budgets calls.
    expect(budgetsGetCalls()).toBe(3);
  });
});

describe('BudgetsScreen create', () => {
  it('offers only active expense categories plus Overall budget, and creates an overall budget with the exact payload', async () => {
    const created = makeBudget({
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      month: '2026-12-01',
      categoryId: null,
      limit: '50000.00',
      currency: 'LKR',
    });
    mockPostResolved(created);
    const { invalidateSpy } = await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Add budget' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add budget' });
    const categorySelect = within(dialog).getByLabelText('Category');
    expect(categorySelect).toHaveFocus();

    const optionNames = within(categorySelect)
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(optionNames).toEqual([
      'Overall budget',
      'Food (built-in)',
      'Transport (built-in)',
      'Subscriptions',
    ]);
    expect(within(categorySelect).queryByRole('option', { name: /Salary/ })).not.toBeInTheDocument();
    expect(
      within(categorySelect).queryByRole('option', { name: /Old hobby/ }),
    ).not.toBeInTheDocument();

    expect(within(dialog).getByLabelText('Month')).toHaveValue('2026-12');
    expect(within(dialog).getByLabelText('Currency')).toHaveValue('LKR');
    expect(within(dialog).getByLabelText('Limit')).toHaveValue('');

    fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '50000.00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create budget' }));

    await waitFor(() => expect(apiPostIdempotent).toHaveBeenCalledTimes(1));
    const expectedBody = {
      month: '2026-12-01',
      categoryId: null,
      limit: '50000.00',
      currency: 'LKR',
    };
    expect(apiPostIdempotent).toHaveBeenCalledWith(
      '/budgets',
      expectedBody,
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    const sent = vi.mocked(apiPostIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(['categoryId', 'currency', 'limit', 'month']);
    expect(typeof sent['limit']).toBe('string');

    expect(await screen.findByText('Budget created: Overall budget.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['budgets'] }));
    await waitFor(() => expect(budgetsGetCalls()).toBe(2));
  });

  it('creates a category budget in an explicit currency with categoryId, currency and limit as strings', async () => {
    const created = makeBudget({
      id: 'abababab-abab-4bab-8bab-abababababab',
      month: '2026-12-01',
      categoryId: FOOD_ID,
      limit: '120.50',
      currency: 'USD',
      spent: '0.00',
      percentUsed: '0',
    });
    mockPostResolved(created);
    const { invalidateSpy } = await renderLoaded();
    const dialog = openCreateDialog();

    fireEvent.change(within(dialog).getByLabelText('Category'), { target: { value: FOOD_ID } });
    fireEvent.change(within(dialog).getByLabelText('Month'), { target: { value: '2027-01' } });
    fireEvent.change(within(dialog).getByLabelText('Currency'), { target: { value: 'USD' } });
    fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '120.50' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create budget' }));

    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith(
        '/budgets',
        {
          month: '2027-01-01',
          categoryId: FOOD_ID,
          limit: '120.50',
          currency: 'USD',
        },
        expect.objectContaining({
          idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN),
        }),
      ),
    );
    expect(await screen.findByText('Budget created: Food.')).toBeInTheDocument();
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['budgets'] }));
  });

  it('validates month, positive limit and currency scale before submitting', async () => {
    await renderLoaded();
    const dialog = openCreateDialog();

    fireEvent.change(within(dialog).getByLabelText('Month'), { target: { value: '2026-13' } });
    fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create budget' }));
    expect(within(dialog).getByText('Enter a month as YYYY-MM.')).toBeInTheDocument();
    expect(within(dialog).getByText('Amount must be greater than zero.')).toBeInTheDocument();
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Month'), { target: { value: '2026-12' } });
    fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '12.345' } });
    expect(within(dialog).getByText('LKR allows 2 decimal places.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create budget' }));
    expect(within(dialog).getByText('LKR allows 2 decimal places.')).toBeInTheDocument();
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Currency'), { target: { value: 'JPY' } });
    fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '10.50' } });
    expect(within(dialog).getByText('JPY allows 0 decimal places.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create budget' }));
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    mockPostResolved(
      makeBudget({ id: '12121212-1212-4121-8121-121212121212', limit: '10', currency: 'JPY' }),
    );
    fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '10' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create budget' }));
    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith(
        '/budgets',
        { month: '2026-12-01', categoryId: null, limit: '10', currency: 'JPY' },
        expect.anything(),
      ),
    );
  });

  it('surfaces BUDGET_EXISTS 409, maps 422 field errors, and describes 429 rate limits', async () => {
    await renderLoaded();
    const dialog = openCreateDialog();
    fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '500.00' } });

    vi.mocked(apiPostIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'BUDGET_EXISTS',
        message: 'A budget already exists.',
        requestId: 'req-exists',
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create budget' }));
    const existsAlert = await within(dialog).findByRole('alert');
    expect(existsAlert).toHaveTextContent(
      'A budget already exists for this category and month. Edit the existing budget instead.',
    );
    expect(existsAlert).toHaveTextContent('Reference: req-exists');
    expect(screen.getByRole('dialog', { name: 'Add budget' })).toBeInTheDocument();
    expect(budgetsGetCalls()).toBe(1);

    vi.mocked(apiPostIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422',
        fields: [
          { path: 'limit', code: 'TOO_MANY_DECIMALS', message: 'LKR allows 2 decimal places.' },
          { path: 'month', code: 'INVALID_MONTH', message: 'Month must be the first day of a calendar month.' },
          { path: 'unexpected', code: 'INVALID_TYPE', message: 'Unknown field.' },
        ],
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create budget' }));
    expect(await within(dialog).findByText('Month must be the first day of a calendar month.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Limit')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByLabelText('Month')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Check the highlighted fields.');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Reference: req-422');

    vi.mocked(apiPostIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-429',
        retryAfterSeconds: 45,
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create budget' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'Too many requests. Try again in 45 seconds.',
      ),
    );
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Reference: req-429');
    expect(apiPostIdempotent).toHaveBeenCalledTimes(3);
  });
});

describe('BudgetsScreen edit and delete', () => {
  it('edits only the limit through PATCH, shows read-only category/month, and refetches', async () => {
    const updated = makeBudget({
      id: OVERALL_ID,
      month: '2026-12-01',
      limit: '60000.00',
      spent: '40000.00',
      percentUsed: '66.67',
      state: 'OK',
    });
    mockPatchResolved(updated);
    const { invalidateSpy } = await renderLoaded();
    const overall = await screen.findByRole('article', { name: 'Overall budget' });
    fireEvent.click(within(overall).getByRole('button', { name: 'Edit budget for Overall budget' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit budget' });

    expect(within(dialog).getByLabelText('Limit')).toHaveFocus();
    expect(within(dialog).getByLabelText('Limit')).toHaveValue('50000.00');
    expect(within(dialog).getByLabelText('Currency')).toHaveValue('LKR');
    expect(within(dialog).queryByLabelText('Category')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Month')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Category: Overall budget · Month: December 2026/)).toBeInTheDocument();
    const saveButton = within(dialog).getByRole('button', { name: 'Save changes' });
    expect(saveButton).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '60000.00' } });
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);

    await waitFor(() =>
      expect(apiPatchIdempotent).toHaveBeenCalledWith(
        `/budgets/${OVERALL_ID}`,
        { limit: '60000.00' },
        expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
      ),
    );
    const body = vi.mocked(apiPatchIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(['limit']);
    expect(await screen.findByText('Budget updated: Overall budget.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['budgets'] }));
    await waitFor(() => expect(budgetsGetCalls()).toBe(2));
  });

  it('sends only currency when the currency changes, and surfaces CATEGORY_ARCHIVED 409 on edit', async () => {
    const updated = makeBudget({
      id: OVERALL_ID,
      month: '2026-12-01',
      currency: 'USD',
      limit: '50000.00',
    });
    mockPatchResolved(updated);
    await renderLoaded();
    const overall = await screen.findByRole('article', { name: 'Overall budget' });
    fireEvent.click(within(overall).getByRole('button', { name: 'Edit budget for Overall budget' }));
    let dialog = await screen.findByRole('dialog', { name: 'Edit budget' });
    fireEvent.change(within(dialog).getByLabelText('Currency'), { target: { value: 'USD' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(apiPatchIdempotent).toHaveBeenCalledWith(
        `/budgets/${OVERALL_ID}`,
        { currency: 'USD' },
        expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // A budget whose category became archived after load (or raced) gets 409 CATEGORY_ARCHIVED.
    vi.mocked(apiPatchIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'CATEGORY_ARCHIVED',
        message: 'The category is archived.',
        requestId: 'req-arch',
      }),
    );
    const food = await screen.findByRole('article', { name: 'Food' });
    fireEvent.click(within(food).getByRole('button', { name: 'Edit budget for Food' }));
    dialog = await screen.findByRole('dialog', { name: 'Edit budget' });
    fireEvent.change(within(dialog).getByLabelText('Limit'), { target: { value: '9000.00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This budget’s category is archived, so the budget is read-only. Delete the budget if you no longer need it.',
    );
    expect(alert).toHaveTextContent('Reference: req-arch');
    expect(screen.getByRole('dialog', { name: 'Edit budget' })).toBeInTheDocument();
  });

  it('deletes a budget, treats a replayed 204 as success, and invalidates the cache', async () => {
    mockDeleteResolved(true);
    const { invalidateSpy } = await renderLoaded();
    const overall = await screen.findByRole('article', { name: 'Overall budget' });
    const trigger = within(overall).getByRole('button', { name: 'Delete budget for Overall budget' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', {
      name: 'Delete budget for Overall budget?',
    });
    expect(within(dialog).getByText(/December 2026/)).toBeInTheDocument();
    expect(within(dialog).getByText(/limit/)).toBeInTheDocument();
    expect(within(dialog).getByText('LKR 50,000.00')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete budget' }));
    await waitFor(() =>
      expect(apiDeleteIdempotent).toHaveBeenCalledWith(
        `/budgets/${OVERALL_ID}`,
        expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
      ),
    );
    expect(await screen.findByText('Budget deleted: Overall budget.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['budgets'] }));
    await waitFor(() => expect(budgetsGetCalls()).toBe(2));
  });

  it('maps delete 404 NOT_FOUND and 429 rate limits, and allows deleting an archived-category budget', async () => {
    await renderLoaded();
    const hobby = await screen.findByRole('article', { name: 'Old hobby' });
    fireEvent.click(within(hobby).getByRole('button', { name: 'Delete budget for Old hobby' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete budget for Old hobby?' });
    expect(within(dialog).getByText('LKR 1,000.00')).toBeInTheDocument();

    vi.mocked(apiDeleteIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: 'Budget not found.',
        requestId: 'req-404',
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete budget' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'This budget no longer exists. Refresh the budget list and try again.',
    );
    expect(alert).toHaveTextContent('Reference: req-404');
    expect(screen.getByRole('dialog', { name: 'Delete budget for Old hobby?' })).toBeInTheDocument();
    expect(budgetsGetCalls()).toBe(1);

    vi.mocked(apiDeleteIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-429-del',
        retryAfterSeconds: 30,
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete budget' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'Too many requests. Try again in 30 seconds.',
      ),
    );
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Reference: req-429-del');

    mockDeleteResolved(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete budget' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Budget deleted: Old hobby.')).toBeInTheDocument();
  });
});

describe('BudgetsScreen accessibility', () => {
  it('has no axe violations in the create dialog, focuses Category, traps Tab and closes on Escape returning focus', async () => {
    await renderLoaded();
    const trigger = screen.getByRole('button', { name: 'Add budget' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Add budget' });
    expect(within(dialog).getByLabelText('Category')).toHaveFocus();
    await expectNoA11yViolations(document.body);

    const close = within(dialog).getByRole('button', { name: 'Close dialog' });
    const create = within(dialog).getByRole('button', { name: 'Create budget' });
    create.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(close).toHaveFocus();
    close.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(create).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
