import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDeleteIdempotent,
  apiGet,
  apiPostIdempotent,
  apiPutIdempotent,
  type QueryParams,
} from '../../lib/api-client';
import { expectNoA11yViolations } from '../../test/axe';
import DraftsScreen from './index';
import type { DraftDto, DraftListDto, TransactionDto } from '../../lib/ledger-types';
import { formatExpiryDate } from '../entry/form-values';
import {
  ACC_BANK_LKR,
  ACC_CASH_LKR,
  ACC_USD,
  CAT_FOOD,
  CAT_TRANSPORT,
  PURCHASE_ID,
  USER,
  installGetMock,
  makeDraft,
  makePurchase,
  renderWithSession,
  tagId,
  type ApiMockOptions,
} from '../entry/test-support';

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return {
    ...actual,
    apiGet: vi.fn(),
    apiPostIdempotent: vi.fn(),
    apiPutIdempotent: vi.fn(),
    apiDeleteIdempotent: vi.fn(),
  };
});

const getMock = vi.mocked(apiGet);
const postMock = vi.mocked(apiPostIdempotent);
const putMock = vi.mocked(apiPutIdempotent);
const deleteMock = vi.mocked(apiDeleteIdempotent);

const DAY_MS = 24 * 60 * 60 * 1000;
const DRAFT_ID = 'f1000000-0000-4000-8000-000000000001';
const DRAFT_ID_2 = 'f1000000-0000-4000-8000-000000000002';

function draftExpense(overrides: Partial<DraftDto> = {}): DraftDto {
  return makeDraft(DRAFT_ID, {
    data: {
      type: 'EXPENSE',
      date: '2026-12-20',
      accountId: ACC_CASH_LKR.id,
      amount: '12.50',
      payee: 'Cafe',
    },
    expiresAt: new Date(Date.now() + 60 * DAY_MS).toISOString(),
    ...overrides,
  });
}

function draftSplit(): DraftDto {
  return makeDraft(DRAFT_ID_2, {
    data: {
      type: 'EXPENSE',
      date: '2026-12-20',
      accountId: ACC_CASH_LKR.id,
      amount: '50.00',
      categories: [
        { categoryId: CAT_FOOD.id, amount: '30.25' },
        { categoryId: CAT_TRANSPORT.id, amount: '19.75' },
      ],
      payee: 'Split shop',
      notes: 'Weekly split',
      tagIds: [tagId(1), tagId(2)],
    },
  });
}

type DraftHandler = (query: QueryParams | undefined) => DraftListDto;

function installDraftsGet(handler: DraftHandler, api: ApiMockOptions = {}): void {
  installGetMock(api);
  const base = getMock.getMockImplementation();
  getMock.mockImplementation(async (path: string, request?: { readonly query?: QueryParams }) => {
    if (path === '/transaction-drafts') {
      return handler(request?.query) as never;
    }
    if (base === undefined) throw new Error('missing base mock');
    return base(path, request);
  });
}

function page(items: readonly DraftDto[], nextCursor: string | null = null): DraftListDto {
  return { items, nextCursor };
}

async function renderDrafts(handler: DraftHandler, api: ApiMockOptions = {}): Promise<void> {
  installDraftsGet(handler, api);
  window.history.replaceState(null, '', '/#/drafts');
  renderWithSession(<DraftsScreen />);
  await screen.findByRole('heading', { level: 1, name: 'Drafts' });
}

beforeEach(() => {
  getMock.mockReset();
  postMock.mockReset();
  putMock.mockReset();
  deleteMock.mockReset();
  window.history.replaceState(null, '', '/');
});

describe('DraftsScreen — list', () => {
  it('renders drafts with type, date, amount summary, expiry, expiring cue and no expired drafts', async () => {
    const expiring = makeDraft('f1000000-0000-4000-8000-000000000003', {
      data: { type: 'INCOME', date: '2026-12-22', amount: '900.00', payee: 'Bonus' },
      expiresAt: new Date(Date.now() + 3 * DAY_MS).toISOString(),
    });
    const expired = makeDraft('f1000000-0000-4000-8000-000000000004', {
      data: { type: 'EXPENSE', date: '2026-12-01', amount: '1.00', payee: 'Expired shop' },
      expiresAt: new Date(Date.now() - DAY_MS).toISOString(),
    });
    const cross = makeDraft('f1000000-0000-4000-8000-000000000005', {
      data: {
        type: 'TRANSFER',
        date: '2026-12-21',
        sourceAccountId: ACC_BANK_LKR.id,
        destinationAccountId: ACC_USD.id,
        amountSent: '30000',
        amountReceived: '100.50',
      },
      expiresAt: new Date(Date.now() + 45 * DAY_MS).toISOString(),
    });
    const cafe = draftExpense();
    await renderDrafts(() => page([cafe, draftSplit(), expiring, expired, cross]));

    expect(getMock).toHaveBeenCalledWith('/transaction-drafts', { query: { limit: 20 } });
    expect(await screen.findByText('Expense — Cafe')).toBeInTheDocument();
    expect(screen.getByText('Expense — Split shop')).toBeInTheDocument();
    expect(screen.getByText('Income — Bonus')).toBeInTheDocument();
    expect(screen.getByText('Transfer')).toBeInTheDocument();
    expect(screen.getByText('20/12/2026 · Amount 12.50')).toBeInTheDocument();
    expect(screen.getByText('21/12/2026 · Sent 30,000 → received 100.50')).toBeInTheDocument();
    expect(
      screen.getAllByText(`Expires ${formatExpiryDate(cafe.expiresAt, USER.timeZone, 'DD/MM/YYYY')}`)
        .length,
    ).toBeGreaterThan(0);
    expect(screen.getByText('Expiring soon')).toBeInTheDocument();
    expect(screen.queryByText(/Expired shop/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);

    await expectNoA11yViolations(document.body);
  });

  it('shows an empty state with a link to New entry', async () => {
    await renderDrafts(() => page([]));
    expect(await screen.findByText('No saved drafts')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New entry' })).toHaveAttribute('href', '#/entry');
  });

  it('shows a retryable error when the first page fails', async () => {
    let fail = true;
    installDraftsGet(() => {
      if (fail) {
        throw new ApiError({ status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Try again shortly.' });
      }
      return page([draftExpense()]);
    });
    window.history.replaceState(null, '', '/#/drafts');
    renderWithSession(<DraftsScreen />);
    expect(await screen.findByText('Could not load drafts')).toBeInTheDocument();
    expect(screen.getByText('Try again shortly.')).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Expense — Cafe')).toBeInTheDocument();
  });

  it('paginates with nextCursor and appends the next page', async () => {
    const first = draftExpense();
    const second = makeDraft('f1000000-0000-4000-8000-000000000006', {
      data: { type: 'EXPENSE', date: '2026-12-19', amount: '8.00', payee: 'Bakery' },
    });
    let moreFails = true;
    await renderDrafts((query) => {
      if (query?.['cursor'] === 'cursor-1') {
        if (moreFails) {
          moreFails = false;
          throw new ApiError({ status: 500, code: 'INTERNAL_ERROR', message: 'Could not load more.' });
        }
        return page([second], null);
      }
      return page([first], 'cursor-1');
    });
    expect(await screen.findByText('Expense — Cafe')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more drafts' }));
    expect(await screen.findByText('Could not load more drafts')).toBeInTheDocument();
    expect(getMock).toHaveBeenCalledWith('/transaction-drafts', {
      query: { limit: 20, cursor: 'cursor-1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Expense — Bakery')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more drafts' })).not.toBeInTheDocument();
  });
});

describe('DraftsScreen — edit restores every saved field', () => {
  it('restores a split expense draft, saves with PUT and returns to the updated list', async () => {
    const draft = draftSplit();
    const updated: DraftDto = {
      ...draft,
      updatedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 90 * DAY_MS).toISOString(),
    };
    await renderDrafts(() => page([draft]));
    const editButton = await screen.findByRole('button', { name: 'Edit draft Split shop' });
    fireEvent.click(editButton);

    expect(await screen.findByRole('heading', { level: 2, name: 'Edit draft' })).toBeInTheDocument();
    expect(await screen.findByRole('radio', { name: 'Expense' })).toBeChecked();
    expect(screen.getByLabelText('Effective date')).toHaveValue('2026-12-20');
    expect(screen.getByLabelText('Account')).toHaveValue(ACC_CASH_LKR.id);
    expect(screen.getByLabelText('Amount')).toHaveValue('50.00');
    expect(screen.getByLabelText('Category 1')).toHaveValue(CAT_FOOD.id);
    expect(screen.getByLabelText('Amount 1')).toHaveValue('30.25');
    expect(screen.getByLabelText('Category 2')).toHaveValue(CAT_TRANSPORT.id);
    expect(screen.getByLabelText('Amount 2')).toHaveValue('19.75');
    expect(screen.getByLabelText('Payee')).toHaveValue('Split shop');
    expect(screen.getByLabelText('Notes')).toHaveValue('Weekly split');
    expect(screen.getByRole('checkbox', { name: 'Tag 01' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Tag 02' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Expense' })).toBeEnabled();
    await expectNoA11yViolations(document.body);

    putMock.mockResolvedValue({ data: updated, idempotencyKey: 'key', replayed: false } as never);
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Weekly split updated' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    expect(putMock.mock.calls[0]?.[0]).toBe(`/transaction-drafts/${DRAFT_ID_2}`);
    expect(putMock.mock.calls[0]?.[1]).toEqual({
      type: 'EXPENSE',
      date: '2026-12-20',
      accountId: ACC_CASH_LKR.id,
      amount: '50.00',
      categories: [
        { categoryId: CAT_FOOD.id, amount: '30.25' },
        { categoryId: CAT_TRANSPORT.id, amount: '19.75' },
      ],
      payee: 'Split shop',
      notes: 'Weekly split updated',
      tagIds: [tagId(1), tagId(2)],
    });
    expect(
      (putMock.mock.calls[0]?.[2] as { idempotencyKey: string }).idempotencyKey,
    ).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(postMock).not.toHaveBeenCalled();

    expect(await screen.findByText('Draft saved')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Edit draft' })).not.toBeInTheDocument();
    expect(
      screen.getByText(`Expires ${formatExpiryDate(updated.expiresAt, USER.timeZone, 'DD/MM/YYYY')}`),
    ).toBeInTheDocument();
  });

  it('restores a cross-currency transfer draft and keeps the derived rate', async () => {
    const draft = makeDraft(DRAFT_ID, {
      data: {
        type: 'TRANSFER',
        date: '2026-12-21',
        sourceAccountId: ACC_BANK_LKR.id,
        destinationAccountId: ACC_USD.id,
        amountSent: '30000',
        amountReceived: '100.50',
        fee: '0',
        payee: 'Bank',
        notes: 'Wire transfer',
        tagIds: [tagId(5)],
      },
    });
    await renderDrafts(() => page([draft]));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit draft Bank' }));
    expect(await screen.findByRole('radio', { name: 'Transfer' })).toBeChecked();
    expect(screen.getByLabelText('Source account')).toHaveValue(ACC_BANK_LKR.id);
    expect(screen.getByLabelText('Destination account')).toHaveValue(ACC_USD.id);
    expect(screen.getByLabelText('Amount sent')).toHaveValue('30000');
    expect(screen.getByLabelText('Amount received')).toHaveValue('100.50');
    expect(screen.getByLabelText('Fee')).toHaveValue('0');
    expect(screen.getByRole('status')).toHaveTextContent('1 LKR = 0.00335 USD');
    expect(screen.getByLabelText('Payee')).toHaveValue('Bank');
    expect(screen.getByLabelText('Notes')).toHaveValue('Wire transfer');
    expect(screen.getByRole('checkbox', { name: 'Tag 05' })).toBeChecked();

    putMock.mockResolvedValue({ data: draft, idempotencyKey: 'key', replayed: false } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    expect(putMock.mock.calls[0]?.[1]).toEqual(draft.data);
  });

  it('restores a linked refund draft including its original purchase', async () => {
    const draft = makeDraft(DRAFT_ID, {
      data: {
        type: 'REFUND',
        date: '2026-12-10',
        accountId: ACC_CASH_LKR.id,
        amount: '5.00',
        categories: [{ categoryId: CAT_FOOD.id, amount: '5.00' }],
        originalTransactionId: PURCHASE_ID,
        payee: 'Grocery store',
        tagIds: [tagId(3)],
      },
    });
    await renderDrafts(() => page([draft]));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit draft Grocery store' }));
    expect(await screen.findByRole('radio', { name: 'Refund' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Linked to a purchase' })).toBeChecked();
    expect(await screen.findByText(/Grocery store/)).toBeInTheDocument();
    expect(screen.getByLabelText('Category 1')).toHaveValue(CAT_FOOD.id);
    expect(screen.getByLabelText('Amount 1')).toHaveValue('5.00');
    expect(screen.getByLabelText('Tag 03')).toBeChecked();

    putMock.mockResolvedValue({ data: draft, idempotencyKey: 'key', replayed: false } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    expect(putMock.mock.calls[0]?.[1]).toEqual(draft.data);
  });

  it('treats a 404 on draft save as gone with a clear message and refreshes on return', async () => {
    const draft = draftExpense();
    let calls = 0;
    await renderDrafts(() => {
      calls += 1;
      return page(calls === 1 ? [draft] : []);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit draft Cafe' }));
    await screen.findByRole('heading', { level: 2, name: 'Edit draft' });
    await screen.findByRole('button', { name: 'Save changes' });
    putMock.mockRejectedValue(
      new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: 'Not found.',
        requestId: 'req-gone',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No longer available');
    expect(alert).toHaveTextContent('This draft has expired or is no longer available.');
    expect(alert).toHaveTextContent('Reference: req-gone');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('No saved drafts')).toBeInTheDocument();
  });
});

describe('DraftsScreen — post', () => {
  it('posts a draft in one request, removes it and shows transaction warnings', async () => {
    const draft = draftExpense();
    await renderDrafts(() => page([draft]));
    const txn: TransactionDto = makePurchase({
      id: 'posted-txn-1',
      warnings: ['NEGATIVE_BALANCE'],
    });
    postMock.mockResolvedValue({ data: txn, idempotencyKey: 'key', replayed: false } as never);
    fireEvent.click(await screen.findByRole('button', { name: 'Post draft Cafe' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe(`/transaction-drafts/${DRAFT_ID}/post`);
    expect(postMock.mock.calls[0]?.[1]).toBeUndefined();
    expect(
      (postMock.mock.calls[0]?.[2] as { idempotencyKey: string }).idempotencyKey,
    ).toMatch(/^[A-Za-z0-9_-]{16,128}$/);

    expect(await screen.findByText('Draft posted')).toBeInTheDocument();
    expect(screen.getByText('Transaction ID: posted-txn-1')).toBeInTheDocument();
    expect(screen.getByText('An account balance is now negative.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View history' })).toHaveAttribute('href', '#/history');
    expect(screen.queryByRole('button', { name: 'Post draft Cafe' })).not.toBeInTheDocument();
    expect(await screen.findByText('No saved drafts')).toBeInTheDocument();
  });

  it('keeps the draft visible when posting fails with a stale-draft 409', async () => {
    const draft = draftExpense();
    await renderDrafts(() => page([draft]));
    postMock.mockRejectedValue(
      new ApiError({
        status: 409,
        code: 'ACCOUNT_ARCHIVED',
        message: 'The account is archived.',
        requestId: 'req-stale',
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Post draft Cafe' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not post draft — the draft was kept');
    expect(alert).toHaveTextContent('That account is archived and cannot be used for a new entry.');
    expect(alert).toHaveTextContent('The draft was kept in your list.');
    expect(alert).toHaveTextContent('Reference: req-stale');
    expect(screen.getByRole('button', { name: 'Post draft Cafe' })).toBeInTheDocument();
    expect(screen.getByText('Expense — Cafe')).toBeInTheDocument();
  });

  it('keeps the draft and lists server field messages for a 422 post failure', async () => {
    await renderDrafts(() => page([draftExpense()]));
    postMock.mockRejectedValue(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        fields: [
          { path: 'categories', code: 'AMOUNT_MISMATCH', message: 'Category amounts must add up to the amount.' },
          { path: 'date', code: 'DATE_OUT_OF_RANGE', message: 'Date must not be in the future.' },
        ],
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Post draft Cafe' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not post draft — the draft was kept');
    expect(alert).toHaveTextContent('Category amounts must add up to the amount.');
    expect(alert).toHaveTextContent('Date must not be in the future.');
    expect(screen.getByRole('button', { name: 'Post draft Cafe' })).toBeInTheDocument();
  });

  it('shows Retry-After seconds on 429 and keeps the draft', async () => {
    await renderDrafts(() => page([draftExpense()]));
    postMock.mockRejectedValue(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        retryAfterSeconds: 12,
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Post draft Cafe' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Too many requests. Try again in 12 seconds.');
    expect(alert).toHaveTextContent('The draft was kept in your list.');
  });

  it('treats a 404 on post as gone and removes the draft', async () => {
    await renderDrafts(() => page([draftExpense()]));
    postMock.mockRejectedValue(
      new ApiError({ status: 404, code: 'NOT_FOUND', message: 'Not found.' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Post draft Cafe' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Draft no longer available');
    expect(screen.queryByText('Expense — Cafe')).not.toBeInTheDocument();
  });

  it('retries a failed post with the same idempotency key and uses a fresh key for another draft', async () => {
    const draftA = draftExpense();
    const draftB = makeDraft(DRAFT_ID_2, {
      data: { type: 'EXPENSE', date: '2026-12-19', amount: '8.00', payee: 'Bakery' },
    });
    await renderDrafts(() => page([draftA, draftB]));
    postMock.mockRejectedValueOnce(
      new ApiError({ status: 0, code: 'NETWORK_ERROR', message: 'Unable to reach the server.' }),
    );
    postMock.mockResolvedValue({
      data: makePurchase({ id: 'txn-a' }),
      idempotencyKey: 'key',
      replayed: false,
    } as never);
    fireEvent.click(await screen.findByRole('button', { name: 'Post draft Cafe' }));
    expect(await screen.findByText('Unable to reach the server.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Post draft Cafe' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    const firstKey = (postMock.mock.calls[0]?.[2] as { idempotencyKey: string }).idempotencyKey;
    const secondKey = (postMock.mock.calls[1]?.[2] as { idempotencyKey: string }).idempotencyKey;
    expect(secondKey).toBe(firstKey);

    await screen.findByText('Draft posted');
    fireEvent.click(screen.getByRole('button', { name: 'Post draft Bakery' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(3));
    const thirdKey = (postMock.mock.calls[2]?.[2] as { idempotencyKey: string }).idempotencyKey;
    expect(thirdKey).not.toBe(firstKey);
  });
});

describe('DraftsScreen — discard', () => {
  it('confirms discard in an accessible dialog, traps focus and deletes the draft', async () => {
    const draft = draftExpense();
    await renderDrafts(() => page([draft]));
    deleteMock.mockResolvedValue({ data: undefined, idempotencyKey: 'key', replayed: false } as never);
    const trigger = await screen.findByRole('button', { name: 'Discard draft Cafe' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Discard this draft?' });
    expect(dialog).toHaveAccessibleDescription(/permanently removes the saved draft \(Cafe\)/);
    await expectNoA11yViolations(document.body);

    // Cancel closes the dialog without calling the API.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(deleteMock).not.toHaveBeenCalled();

    fireEvent.click(trigger);
    const reopened = await screen.findByRole('dialog', { name: 'Discard this draft?' });
    const confirm = within(reopened).getByRole('button', { name: 'Discard' });
    confirm.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(within(reopened).getByRole('button', { name: 'Close dialog' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();

    fireEvent.click(confirm);
    await waitFor(() => expect(deleteMock).toHaveBeenCalledTimes(1));
    expect(deleteMock.mock.calls[0]?.[0]).toBe(`/transaction-drafts/${DRAFT_ID}`);
    expect(
      (deleteMock.mock.calls[0]?.[1] as { idempotencyKey: string }).idempotencyKey,
    ).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(await screen.findByText('Draft discarded')).toBeInTheDocument();
    expect(await screen.findByText('No saved drafts')).toBeInTheDocument();
  });

  it('closes discard dialog on Escape and returns focus to the trigger', async () => {
    await renderDrafts(() => page([draftExpense()]));
    const trigger = await screen.findByRole('button', { name: 'Discard draft Cafe' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('removes a draft that returns 404 on discard and treats it as gone', async () => {
    await renderDrafts(() => page([draftExpense()]));
    deleteMock.mockRejectedValue(
      new ApiError({ status: 404, code: 'NOT_FOUND', message: 'Not found.' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Discard draft Cafe' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard' }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Draft already gone');
    expect(await screen.findByText('No saved drafts')).toBeInTheDocument();
  });

  it('keeps the draft and shows an item error when discard fails', async () => {
    await renderDrafts(() => page([draftExpense()]));
    deleteMock.mockRejectedValue(
      new ApiError({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred.',
        requestId: 'req-del',
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Discard draft Cafe' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard' }),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not discard draft — the draft was kept');
    expect(alert).toHaveTextContent('An unexpected error occurred.');
    expect(alert).toHaveTextContent('The draft was kept in your list.');
    expect(alert).toHaveTextContent('Reference: req-del');
    expect(screen.getByRole('button', { name: 'Discard draft Cafe' })).toBeInTheDocument();
  });
});
