// App-level cross-screen flows for the M3 daily-use plan item "Integration/E2E tests"
// (jsdom + mocked api-client; real-browser E2E is M7). Screen-scoped tests cover each lane's
// own behaviour; these flows cover the seams no single lane owned:
// - History row "Correct" → #/entry?correct=id → prefilled correction → submit → success panel.
// - History row "Refund" → #/entry?type=refund&original=id → prefilled linked refund.
// - Entry "Save draft" → #/drafts lists it → post → exactly one draft-post call, no /transactions.
// - Settings theme change applies globally and is persisted in the PATCH /settings payload.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import {
  ApiError,
  apiDelete,
  apiDeleteIdempotent,
  apiGet,
  apiPatch,
  apiPatchIdempotent,
  apiPost,
  apiPostDownload,
  apiPostIdempotent,
  apiPutIdempotent,
  setCsrfToken,
} from './lib/api-client';
import { endSession, fetchSession } from './lib/auth-api';
import type {
  CorrectionResultDto,
  DraftDto,
  TransactionDto,
  TransactionListDto,
} from './lib/ledger-types';
import { SessionProvider } from './lib/session';
import type { SessionView, User } from './lib/types';
import {
  ACCOUNTS,
  CAT_FOOD,
  CAT_TRANSPORT,
  CATEGORIES,
  CURRENCIES,
  PURCHASE_ID,
  TAGS,
  makeDraft,
  makePurchase,
  tagId,
} from './screens/entry/test-support';
import { createTestQueryClient } from './test/utils';

vi.mock('./lib/auth-api', () => ({
  signUp: vi.fn(),
  signIn: vi.fn(),
  recoverAccount: vi.fn(),
  fetchSession: vi.fn(),
  endSession: vi.fn(),
}));

vi.mock('./lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPatch: vi.fn(),
    apiPatchIdempotent: vi.fn(),
    apiPost: vi.fn(),
    apiPostDownload: vi.fn(),
    apiPostIdempotent: vi.fn(),
    apiPutIdempotent: vi.fn(),
    apiDelete: vi.fn(),
    apiDeleteIdempotent: vi.fn(),
  };
});

const FLOW_RATE = {
  id: '1',
  base: 'USD',
  quote: 'LKR',
  date: '2026-12-27',
  rate: '300',
  source: 'MANUAL',
};

const FLOW_DASHBOARD = {
  accounts: [
    {
      id: 'a1000000-0000-4000-8000-000000000009',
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
  ],
  netWorth: { amount: '30000.00', currency: 'LKR', uncovered: [] },
  exchangeDifference: { amount: '-1000.00', currency: 'LKR', uncovered: [] },
  income: { amount: '50000.00', currency: 'LKR', uncovered: [] },
  expenses: { amount: '12000.50', currency: 'LKR', uncovered: [] },
  netCashFlow: { amount: '37999.50', currency: 'LKR', uncovered: [] },
  spendingByCategory: [],
  recent: [],
  budgets: [],
  ratesUsed: [FLOW_RATE],
};

function makeUser(preferences: Partial<User['preferences']> = {}): User {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    username: 'alice',
    reportingCurrency: 'LKR',
    timeZone: 'Asia/Colombo',
    preferences: {
      dateFormat: 'DD/MM/YYYY',
      numberFormat: '1,234.56',
      theme: 'light',
      ...preferences,
    },
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function sessionView(user: User, overrides: Partial<SessionView> = {}): SessionView {
  return {
    user,
    csrfToken: 'csrf-flows',
    reauthenticatedUntil: null,
    expiresAt: '2026-12-31T00:00:00.000Z',
    pendingDeviceReset: null,
    ...overrides,
  };
}

interface FlowApiOptions {
  readonly user?: User;
  readonly transactions?: readonly TransactionDto[];
  readonly drafts?: () => readonly DraftDto[];
  readonly devices?: readonly unknown[];
}

function installFlowApi(options: FlowApiOptions = {}): void {
  const user = options.user ?? makeUser();
  const purchase = makePurchase();
  const transactions = options.transactions ?? [purchase];
  vi.mocked(apiGet).mockImplementation(
    async (path: string, request?: { readonly query?: Record<string, unknown> }) => {
      switch (path) {
        case '/meta/currencies':
          return CURRENCIES as never;
        case '/accounts':
          return { items: ACCOUNTS } as never;
        case '/categories':
          return { items: CATEGORIES } as never;
        case '/tags':
          return { items: TAGS } as never;
        case '/transactions': {
          const type = request?.query?.['type'];
          if (type === 'EXPENSE') {
            return { items: transactions, nextCursor: null } as TransactionListDto as never;
          }
          if (type === 'REFUND') {
            return { items: [], nextCursor: null } as TransactionListDto as never;
          }
          return { items: transactions, nextCursor: null } as TransactionListDto as never;
        }
        case '/transaction-drafts':
          return { items: options.drafts?.() ?? [], nextCursor: null } as never;
        case '/settings':
          return user as never;
        case '/meta/legal':
          return { termsVersion: '2026-01', privacyNoticeVersion: '2026-01' } as never;
        case '/dashboard':
          return FLOW_DASHBOARD as never;
        case '/reports/income-expense':
          return {
            periods: [
              {
                from: '2026-11-01',
                to: '2026-11-30',
                income: { amount: '50000.00', currency: 'LKR', uncovered: [] },
                expenses: { amount: '12000.50', currency: 'LKR', uncovered: [] },
                netCashFlow: { amount: '37999.50', currency: 'LKR', uncovered: [] },
              },
            ],
            ratesUsed: [FLOW_RATE],
          } as never;
        case '/reports/categories':
          return {
            items: [
              {
                categoryId: CAT_FOOD.id,
                total: { amount: '12000.50', currency: 'LKR', uncovered: [] },
              },
            ],
            ratesUsed: [FLOW_RATE],
          } as never;
        case '/reports/balance-history':
          return {
            points: [
              {
                date: '2026-11-30',
                netWorth: { amount: '75000.00', currency: 'LKR', uncovered: [] },
                exchangeDifference: { amount: '-1000.00', currency: 'LKR', uncovered: [] },
              },
            ],
            ratesUsed: [FLOW_RATE],
          } as never;
        case '/sessions':
          return {
            items: [
              {
                id: 'sess-flow-1',
                current: true,
                createdAt: '2026-12-01T00:00:00.000Z',
                lastSeenAt: '2026-12-28T10:00:00.000Z',
                deviceName: 'Flow browser',
              },
            ],
          } as never;
        case '/trusted-devices':
          return { items: options.devices ?? [] } as never;
        case '/auth/device-reset':
          throw new ApiError({
            status: 404,
            code: 'NOT_FOUND',
            message: 'No device reset request exists.',
            requestId: 'req-reset-404',
          });
        default:
          if (path.startsWith('/transactions/')) {
            const id = path.slice('/transactions/'.length);
            const found = transactions.find((transaction) => transaction.id === id);
            if (found !== undefined) return found as never;
          }
          throw new Error(`Unexpected GET ${path}`);
      }
    },
  );
}

function renderAppAt(hashPath: string): void {
  window.history.replaceState(null, '', `/#${hashPath}`);
  const queryClient = createTestQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <App />
      </SessionProvider>
    </QueryClientProvider>,
  );
}

function renderAuthenticated(hashPath: string, user: User = makeUser()): void {
  vi.mocked(fetchSession).mockResolvedValue(sessionView(user));
  renderAppAt(hashPath);
}

beforeEach(() => {
  vi.mocked(fetchSession).mockReset();
  vi.mocked(endSession).mockReset();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPatch).mockReset();
  vi.mocked(apiPatchIdempotent).mockReset();
  vi.mocked(apiPost).mockReset();
  vi.mocked(apiPostDownload).mockReset();
  vi.mocked(apiPostIdempotent).mockReset();
  vi.mocked(apiPutIdempotent).mockReset();
  vi.mocked(apiDelete).mockReset();
  vi.mocked(apiDeleteIdempotent).mockReset();
  vi.mocked(endSession).mockResolvedValue(undefined);
  setCsrfToken(null);
  window.history.replaceState(null, '', '/');
  document.documentElement.removeAttribute('data-theme');
});

describe('History → Entry correction flow', () => {
  it('opens a prefilled correction from the History "Correct" link and posts it', async () => {
    const user = makeUser();
    const purchase = makePurchase();
    installFlowApi({ user, transactions: [purchase] });
    renderAuthenticated('/history', user);

    await screen.findByRole('heading', { level: 1, name: 'History' });
    const correctLink = await screen.findByRole('link', {
      name: `Correct transaction ${PURCHASE_ID.slice(0, 8)}`,
    });
    expect(correctLink).toHaveAttribute('href', `#/entry?correct=${PURCHASE_ID}`);

    fireEvent.click(correctLink);
    await screen.findByRole('button', { name: 'Post correction' });
    expect(window.location.hash).toBe(`#/entry?correct=${PURCHASE_ID}`);
    expect(
      screen.getByText(
        `Correcting transaction ${PURCHASE_ID} — this reverses and replaces it atomically`,
      ),
    ).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith(`/transactions/${PURCHASE_ID}`);
    expect(screen.getByRole('radio', { name: 'Expense' })).toBeChecked();
    expect(screen.getByLabelText('Effective date')).toHaveValue('2026-12-01');
    expect(screen.getByLabelText('Amount')).toHaveValue('50.00');
    expect(screen.getByLabelText('Payee')).toHaveValue('Grocery store');

    const correctionResult: CorrectionResultDto = {
      correctionId: 'corr-flow-1',
      reversal: makePurchase({ id: 'rev-flow-1', type: 'REVERSAL' }),
      replacement: makePurchase({ id: 'rep-flow-1', type: 'EXPENSE' }),
    };
    vi.mocked(apiPostIdempotent).mockResolvedValue({
      data: correctionResult,
      idempotencyKey: 'key',
      replayed: false,
    } as never);

    fireEvent.click(screen.getByRole('button', { name: 'Post correction' }));
    await waitFor(() => expect(apiPostIdempotent).toHaveBeenCalledTimes(1));
    const [path, body, options] = vi.mocked(apiPostIdempotent).mock.calls[0] as [
      string,
      { replacement: Record<string, unknown> },
      { idempotencyKey: string },
    ];
    expect(path).toBe(`/transactions/${PURCHASE_ID}/correct`);
    expect(body.replacement).toEqual({
      type: 'EXPENSE',
      date: '2026-12-01',
      accountId: 'a1000000-0000-4000-8000-000000000002',
      amount: '50.00',
      categories: [
        { categoryId: CAT_FOOD.id, amount: '30.00' },
        { categoryId: CAT_TRANSPORT.id, amount: '20.00' },
      ],
      payee: 'Grocery store',
      notes: 'Weekly shop',
    });
    expect(options.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{16,128}$/);

    expect(await screen.findByText('Transaction corrected')).toBeInTheDocument();
    expect(screen.getByText('corr-flow-1')).toBeInTheDocument();
    expect(screen.getByText('rev-flow-1')).toBeInTheDocument();
    expect(screen.getByText('rep-flow-1')).toBeInTheDocument();
  });
});

describe('History → Entry linked refund flow', () => {
  it('opens a prefilled linked refund from the History "Refund" link', async () => {
    const user = makeUser();
    installFlowApi({ user });
    renderAuthenticated('/history', user);

    await screen.findByRole('heading', { level: 1, name: 'History' });
    const refundLink = await screen.findByRole('link', {
      name: `Refund transaction ${PURCHASE_ID.slice(0, 8)}`,
    });
    expect(refundLink).toHaveAttribute(
      'href',
      `#/entry?type=refund&original=${PURCHASE_ID}`,
    );

    fireEvent.click(refundLink);
    await screen.findByRole('radio', { name: 'Refund' });
    expect(window.location.hash).toBe(`#/entry?type=refund&original=${PURCHASE_ID}`);
    expect(screen.getByRole('radio', { name: 'Refund' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Linked to a purchase' })).toBeChecked();
    expect(apiGet).toHaveBeenCalledWith(`/transactions/${PURCHASE_ID}`);

    // The original purchase is loaded and shown with its formatted date, payee and amount.
    expect(await screen.findByText(/Grocery store/)).toBeInTheDocument();
    expect(screen.getByText(/01\/12\/2026/)).toBeInTheDocument();
    expect(screen.getByText(/LKR 50\.00/)).toBeInTheDocument();
    // Refund line categories come from the purchase with the remaining refundable caps.
    expect(
      await screen.findByRole('option', { name: 'Food — refundable LKR 30.00' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'Transport — refundable LKR 20.00' }),
    ).toBeInTheDocument();
  });
});

describe('Entry draft → Drafts → post flow', () => {
  it('saves a draft, lists it, and posts it with exactly one draft-post request and no /transactions POST', async () => {
    const user = makeUser();
    const draft: DraftDto = makeDraft('f1000000-0000-4000-8000-000000000001', {
      data: {
        type: 'EXPENSE',
        date: '2026-12-20',
        accountId: 'a1000000-0000-4000-8000-000000000002',
        amount: '12.50',
        payee: 'Cafe',
      },
      expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString(),
    });
    let drafts: DraftDto[] = [];
    installFlowApi({ user, drafts: () => drafts });

    const posted: TransactionDto = makePurchase({ id: 'posted-from-draft-1' });
    vi.mocked(apiPostIdempotent).mockImplementation((async (path: string) => {
      if (path === '/transaction-drafts') {
        drafts = [draft];
        return { data: draft, idempotencyKey: 'draft-key', replayed: false };
      }
      if (path === `/transaction-drafts/${draft.id}/post`) {
        drafts = [];
        return { data: posted, idempotencyKey: 'post-key', replayed: false };
      }
      throw new Error(`Unexpected POST ${path}`);
    }) as unknown as typeof apiPostIdempotent);

    renderAuthenticated('/entry', user);
    const saveDraft = await screen.findByRole('button', { name: 'Save draft' });
    fireEvent.change(screen.getByLabelText('Account'), {
      target: { value: 'a1000000-0000-4000-8000-000000000002' },
    });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '12.50' } });
    fireEvent.change(screen.getByLabelText('Payee'), { target: { value: 'Cafe' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tag 01' }));
    fireEvent.click(saveDraft);

    expect(await screen.findByText('Draft saved')).toBeInTheDocument();
    expect(apiPostIdempotent).toHaveBeenCalledTimes(1);
    expect(vi.mocked(apiPostIdempotent).mock.calls[0]?.[0]).toBe('/transaction-drafts');

    fireEvent.click(screen.getByRole('link', { name: 'Go to Drafts' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Drafts' })).toBeInTheDocument();
    expect(await screen.findByText('Expense — Cafe')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Post draft Cafe' }));
    await waitFor(() =>
      expect(apiPostIdempotent).toHaveBeenCalledWith(
        `/transaction-drafts/${draft.id}/post`,
        undefined,
        expect.objectContaining({
          idempotencyKey: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/),
        }),
      ),
    );
    expect(await screen.findByText('Draft posted')).toBeInTheDocument();
    expect(screen.getByText('Transaction ID: posted-from-draft-1')).toBeInTheDocument();
    expect(await screen.findByText('No saved drafts')).toBeInTheDocument();

    const calls = vi.mocked(apiPostIdempotent).mock.calls;
    const paths = calls.map((call) => call[0]);
    expect(paths.filter((path) => path === '/transactions')).toHaveLength(0);
    expect(
      paths.filter((path) => path === `/transaction-drafts/${draft.id}/post`),
    ).toHaveLength(1);
    // The draft save body carried the tag selection; the post call carried no body.
    expect(calls[0]?.[1]).toEqual({
      type: 'EXPENSE',
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      accountId: 'a1000000-0000-4000-8000-000000000002',
      amount: '12.50',
      payee: 'Cafe',
      tagIds: [tagId(1)],
    });
    expect(calls[1]?.[1]).toBeUndefined();
  });
});

describe('Settings theme flow', () => {
  it('applies the theme globally on change and persists it in the PATCH payload', async () => {
    const lightUser = makeUser({ theme: 'light' });
    const darkUser = makeUser({ theme: 'dark' });
    installFlowApi({ user: lightUser });
    vi.mocked(fetchSession)
      .mockResolvedValueOnce(sessionView(lightUser))
      .mockResolvedValue(sessionView(darkUser));
    vi.mocked(apiPatch).mockResolvedValue(darkUser as never);

    renderAppAt('/settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    const themeSelect = await screen.findByLabelText('Theme');
    expect(themeSelect).toHaveValue('light');
    expect(document.documentElement.dataset.theme).toBe('light');

    fireEvent.change(themeSelect, { target: { value: 'dark' } });
    expect(document.documentElement.dataset.theme).toBe('dark');

    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith('/settings', { preferences: { theme: 'dark' } }),
    );
    expect(await screen.findByText('Settings saved')).toBeInTheDocument();
    await waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(2));
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});

describe('Dashboard flow', () => {
  it('loads the dashboard and renders per-account valuations with rate labels and rates used', async () => {
    const user = makeUser();
    installFlowApi({ user });
    renderAuthenticated('/dashboard', user);

    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith(
        '/dashboard',
        expect.objectContaining({ query: { month: expect.stringMatching(/^\d{4}-\d{2}-01$/) } }),
      ),
    );
    await waitFor(() => expect(screen.queryByText('Loading dashboard…')).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');

    const accountsRegion = screen.getByRole('region', { name: 'Accounts' });
    const bank = within(accountsRegion).getByRole('article', { name: 'Bank USD' });
    expect(within(bank).getByText('USD 100.00')).toBeInTheDocument();
    expect(within(bank).getByText('LKR 30,000.00')).toBeInTheDocument();
    expect(bank).toHaveTextContent('Rate 300 · rate date 27/12/2026 · source MANUAL');

    const ratesRegion = screen.getByRole('region', { name: 'Rates used' });
    expect(ratesRegion).toHaveTextContent('Rates used (1)');
    expect(ratesRegion).toHaveTextContent('USD → LKR · rate 300 · 27/12/2026 · MANUAL');
    expect(screen.queryByText(/Could not load dashboard/)).not.toBeInTheDocument();
  });
});

describe('Reports flow', () => {
  it('loads the income vs expense report and switches to the category breakdown', async () => {
    const user = makeUser();
    installFlowApi({ user });
    renderAuthenticated('/reports?from=2026-11-01&to=2026-11-30&interval=month', user);

    await screen.findByRole('heading', { level: 1, name: 'Reports' });
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith(
        '/reports/income-expense',
        expect.objectContaining({
          query: { from: '2026-11-01', to: '2026-11-30', interval: 'month' },
        }),
      ),
    );
    const panel = screen.getByRole('tabpanel', { name: 'Income vs expense' });
    const period = await within(panel).findByRole('article', {
      name: '01/11/2026 – 30/11/2026',
    });
    expect(within(period).getByText('LKR 50,000.00')).toBeInTheDocument();
    expect(within(period).getByText('LKR 12,000.50')).toBeInTheDocument();
    expect(panel).toHaveTextContent('USD → LKR · rate 300 · 27/12/2026 · MANUAL');

    fireEvent.click(screen.getByRole('tab', { name: 'Category breakdown' }));
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith(
        '/reports/categories',
        expect.objectContaining({
          query: { from: '2026-11-01', to: '2026-11-30' },
        }),
      ),
    );
    const categoryPanel = screen.getByRole('tabpanel', { name: 'Category breakdown' });
    const food = await within(categoryPanel).findByRole('article', { name: 'Food' });
    expect(within(food).getByText('LKR 12,000.50')).toBeInTheDocument();
  });
});

describe('Public privacy page flow', () => {
  it('renders the notice without a session, validates the form and submits the privacy request', async () => {
    vi.mocked(fetchSession).mockRejectedValue(
      new ApiError({ status: 401, code: 'UNAUTHENTICATED', message: 'Authentication is required.' }),
    );
    installFlowApi();
    renderAppAt('/privacy');
    await screen.findByRole('heading', { level: 1, name: 'Privacy Notice' });
    expect(await screen.findByText(/Current notice version:/)).toHaveTextContent('2026-01');
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '#/signin');

    fireEvent.click(screen.getByRole('button', { name: 'Send privacy request' }));
    expect(screen.getAllByText('This field is required.')).toHaveLength(2);
    expect(apiPost).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Contact details'), {
      target: { value: 'not-an-account@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Please tell me what data you hold.' },
    });
    vi.mocked(apiPost).mockResolvedValue({ accepted: true } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Send privacy request' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/privacy-requests',
        {
          contact: 'not-an-account@example.com',
          message: 'Please tell me what data you hold.',
        },
        { skipSessionEvents: true },
      ),
    );
    expect(await screen.findByText('Privacy request accepted')).toBeInTheDocument();
    expect(
      screen.getByText('Your privacy request has been accepted. We aim to respond within one month.'),
    ).toBeInTheDocument();
  });
});

describe('Settings → Security settings navigation flow', () => {
  it('reaches the Security settings screen from the link on the Settings screen', async () => {
    const user = makeUser();
    installFlowApi({ user });
    renderAuthenticated('/settings', user);

    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    const link = await screen.findByRole('link', { name: 'Security settings' });
    expect(link).toHaveAttribute('href', '#/settings/security');

    link.focus();
    expect(link).toHaveFocus();
    fireEvent.click(link);

    await screen.findByRole('heading', { level: 1, name: 'Security' });
    expect(window.location.hash).toBe('#/settings/security');
    await waitFor(() => expect(screen.queryByText('Loading sessions…')).not.toBeInTheDocument());
    expect(apiGet).toHaveBeenCalledWith('/sessions');
    expect(apiGet).toHaveBeenCalledWith('/trusted-devices');
  });
});

describe('Security settings password-change flow', () => {
  it('changes the password, rotates the CSRF token, shows new recovery codes once and confirms', async () => {
    const user = makeUser();
    installFlowApi({ user });
    const codes = [
      'ABCDEFGHIJKLMNOPQRSTUVWXY2',
      'BCDEFGHIJKLMNOPQRSTUVWXY23',
      'CDEFGHIJKLMNOPQRSTUVWXY234',
      'DEFGHIJKLMNOPQRSTUVWXY2345',
      'EFGHIJKLMNOPQRSTUVWXY23456',
      'FGHIJKLMNOPQRSTUVWXY234567',
      'GHIJKLMNOPQRSTUVWXY2345672',
      'HIJKLMNOPQRSTUVWXY23456723',
      'IJKLMNOPQRSTUVWXY234567234',
      'JKLMNOPQRSTUVWXY2345672345',
    ];
    renderAuthenticated('/settings/security', user);
    await screen.findByRole('heading', { level: 1, name: 'Security' });
    await waitFor(() => expect(screen.queryByText('Loading sessions…')).not.toBeInTheDocument());
    expect(apiGet).toHaveBeenCalledWith('/sessions');
    expect(apiGet).toHaveBeenCalledWith('/trusted-devices');

    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'old password' },
    });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'correct horse battery staple' },
    });
    vi.mocked(apiPost).mockResolvedValue({
      csrfToken: 'csrf-flow-rotated',
      recoveryCodes: codes,
    } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/security/password', {
        currentPassword: 'old password',
        newPassword: 'correct horse battery staple',
      }),
    );
    const list = await screen.findByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    fireEvent.click(screen.getByRole('checkbox', { name: /stored these recovery codes/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    await waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(2));
  });
});

describe('Trusted-device reset flow', () => {
  const PENDING_RESET = {
    status: 'PENDING' as const,
    requestedAt: '2026-12-29T00:00:00.000Z',
    effectiveAt: '2030-12-31T00:00:00.000Z',
    expiresAt: '2031-01-07T00:00:00.000Z',
  };

  it('requests a reset from the security screen and shows the persistent banner in every active session', async () => {
    const user = makeUser();
    installFlowApi({
      user,
      devices: [
        {
          id: 'dev-flow-1',
          name: 'Flow browser',
          platform: 'macOS',
          current: true,
          lastUsedAt: '2026-12-28T10:00:00.000Z',
          expiresAt: '2027-03-28T10:00:00.000Z',
        },
      ],
    });
    vi.mocked(fetchSession)
      .mockResolvedValueOnce(sessionView(user))
      .mockResolvedValue(sessionView(user, { pendingDeviceReset: PENDING_RESET }));
    vi.mocked(apiPost).mockResolvedValue(PENDING_RESET as never);

    renderAppAt('/settings/security');
    await screen.findByRole('heading', { level: 1, name: 'Security' });
    await waitFor(() =>
      expect(screen.queryByText('Loading reset status…')).not.toBeInTheDocument(),
    );
    const resetRegion = screen.getByRole('region', {
      name: 'Password reset from a trusted device',
    });
    const request = within(resetRegion).getByRole('button', { name: 'Request password reset' });
    expect(request).toBeEnabled();
    fireEvent.click(request);

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/auth/device-reset', undefined, {
        skipSessionEvents: true,
      }),
    );
    await waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Trusted-device reset pending')).toBeInTheDocument();
    expect(screen.getByText('Trusted-device reset pending').closest('[role="alert"]')).toHaveTextContent(
      'It becomes effective at 31/12/2030 05:30',
    );
    expect(within(resetRegion).getByText('Pending')).toBeInTheDocument();

    // Navigating to another screen keeps the banner (persistent across every active session).
    fireEvent.click(screen.getByRole('link', { name: 'Dashboard' }));
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(screen.getByText('Trusted-device reset pending')).toBeInTheDocument();
  });

  it('completes a reset from the requesting device, shows fresh recovery codes once and returns to sign-in', async () => {
    const user = makeUser();
    installFlowApi({
      user,
      devices: [
        {
          id: 'dev-flow-1',
          name: 'Flow browser',
          platform: 'macOS',
          current: true,
          lastUsedAt: '2026-12-28T10:00:00.000Z',
          expiresAt: '2027-03-28T10:00:00.000Z',
        },
      ],
    });
    const effectiveAt = new Date(Date.now() - 60_000).toISOString();
    const reset = {
      status: 'PENDING' as const,
      requestedAt: '2026-12-01T00:00:00.000Z',
      effectiveAt,
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    };
    vi.mocked(fetchSession)
      .mockResolvedValueOnce(sessionView(user))
      .mockRejectedValue(
        new ApiError({ status: 401, code: 'UNAUTHENTICATED', message: 'Authentication is required.' }),
      );
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === '/meta/legal') {
        return { termsVersion: '2026-01', privacyNoticeVersion: '2026-01' } as never;
      }
      if (path === '/sessions') return { items: [] } as never;
      if (path === '/trusted-devices') {
        return {
          items: [
            {
              id: 'dev-flow-1',
              name: 'Flow browser',
              platform: 'macOS',
              current: true,
              lastUsedAt: '2026-12-28T10:00:00.000Z',
              expiresAt: '2027-03-28T10:00:00.000Z',
            },
          ],
        } as never;
      }
      if (path === '/auth/device-reset') return reset as never;
      throw new Error(`Unexpected GET ${path}`);
    });
    const codes = [
      'ABCDEFGHIJKLMNOPQRSTUVWXY2',
      'BCDEFGHIJKLMNOPQRSTUVWXY23',
      'CDEFGHIJKLMNOPQRSTUVWXY234',
      'DEFGHIJKLMNOPQRSTUVWXY2345',
      'EFGHIJKLMNOPQRSTUVWXY23456',
      'FGHIJKLMNOPQRSTUVWXY234567',
      'GHIJKLMNOPQRSTUVWXY2345672',
      'HIJKLMNOPQRSTUVWXY23456723',
      'IJKLMNOPQRSTUVWXY234567234',
      'JKLMNOPQRSTUVWXY2345672345',
    ];
    vi.mocked(apiPost).mockResolvedValue({ recoveryCodes: codes } as never);

    renderAppAt('/settings/security');
    await screen.findByRole('heading', { level: 1, name: 'Security' });
    const submit = await screen.findByRole('button', { name: 'Set new password' });
    fireEvent.change(screen.getByLabelText('New password for device reset'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password for device reset'), {
      target: { value: 'correct horse battery staple' },
    });
    fireEvent.click(submit);

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/auth/device-reset/complete',
        { newPassword: 'correct horse battery staple' },
        { skipSessionEvents: true },
      ),
    );
    const list = await screen.findByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    fireEvent.click(screen.getByRole('checkbox', { name: /stored these recovery codes/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to sign in' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/signin');
  });
});

describe('Profile deletion flow', () => {
  it('schedules deletion, shows requestedAt/effectiveAt and continues to the sign-in screen', async () => {
    const user = makeUser();
    installFlowApi({ user });
    vi.mocked(apiPost).mockResolvedValue({
      requestedAt: '2026-12-29T00:00:00.000Z',
      effectiveAt: '2027-01-28T00:00:00.000Z',
    } as never);

    renderAuthenticated('/settings/security', user);
    await screen.findByRole('heading', { level: 1, name: 'Security' });
    await waitFor(() =>
      expect(screen.queryByText('Loading trusted devices…')).not.toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText('Account password'), {
      target: { value: 'my current password' },
    });
    fireEvent.change(screen.getByLabelText('Type DELETE MY ACCOUNT to confirm'), {
      target: { value: 'DELETE MY ACCOUNT' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close my profile' }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/profile/deletion', {
        password: 'my current password',
        confirm: 'DELETE MY ACCOUNT',
      }),
    );
    expect(await screen.findByText('Profile deletion scheduled')).toBeInTheDocument();
    expect(screen.getByText('29/12/2026 05:30')).toBeInTheDocument();
    expect(screen.getByText('28/01/2027 05:30')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Continue to sign in' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/signin');
    expect(endSession).toHaveBeenCalled();
  });
});
