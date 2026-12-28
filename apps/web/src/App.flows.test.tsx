// App-level cross-screen flows for the M3 daily-use plan item "Integration/E2E tests"
// (jsdom + mocked api-client; real-browser E2E is M7). Screen-scoped tests cover each lane's
// own behaviour; these flows cover the seams no single lane owned:
// - History row "Correct" → #/entry?correct=id → prefilled correction → submit → success panel.
// - History row "Refund" → #/entry?type=refund&original=id → prefilled linked refund.
// - Entry "Save draft" → #/drafts lists it → post → exactly one draft-post call, no /transactions.
// - Settings theme change applies globally and is persisted in the PATCH /settings payload.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import {
  apiDeleteIdempotent,
  apiGet,
  apiPatch,
  apiPatchIdempotent,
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
    apiPostIdempotent: vi.fn(),
    apiPutIdempotent: vi.fn(),
    apiDeleteIdempotent: vi.fn(),
  };
});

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

function sessionView(user: User): SessionView {
  return {
    user,
    csrfToken: 'csrf-flows',
    reauthenticatedUntil: null,
    expiresAt: '2026-12-31T00:00:00.000Z',
    pendingDeviceReset: null,
  };
}

interface FlowApiOptions {
  readonly user?: User;
  readonly transactions?: readonly TransactionDto[];
  readonly drafts?: () => readonly DraftDto[];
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
  vi.mocked(apiPostIdempotent).mockReset();
  vi.mocked(apiPutIdempotent).mockReset();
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
    const correctLink = await screen.findByRole('link', { name: 'Correct' });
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
    const refundLink = await screen.findByRole('link', { name: 'Refund' });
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
