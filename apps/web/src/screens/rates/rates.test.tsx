import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiDeleteIdempotent,
  apiGet,
  apiPostIdempotent,
  type RequestOptions,
} from '../../lib/api-client';
import { todayIsoDate } from '../../lib/format';
import type { User } from '../../lib/types';
import type { Rate } from '../../lib/ledger-types';
import { expectNoA11yViolations } from '../../test/axe';
import { createTestQueryClient } from '../../test/utils';
import RatesScreen from './index';
import { addIsoDays, rateMaxDate } from './rate-payload';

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
    apiDeleteIdempotent: vi.fn(),
  };
});

vi.mock('../../lib/session-context', () => ({
  useSession: () => mocks.session,
}));

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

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

function sampleRates(): Rate[] {
  return [
    {
      id: '10',
      base: 'USD',
      quote: 'LKR',
      date: '2026-12-20',
      rate: '300.125',
      source: 'MANUAL',
    },
    {
      id: '11',
      base: 'USD',
      quote: 'LKR',
      date: '2026-12-22',
      rate: '301.5',
      source: 'MANUAL',
    },
    {
      id: '12',
      base: 'EUR',
      quote: 'LKR',
      date: '2026-12-21',
      rate: '330.123456789',
      source: 'MANUAL',
    },
    {
      id: '9',
      base: 'GBP',
      quote: 'USD',
      date: '2026-12-19',
      rate: '1.27',
      source: 'MANUAL',
    },
  ];
}

function stubApiGet(
  impl: (path: string, options?: RequestOptions) => Promise<unknown>,
): void {
  vi.mocked(apiGet).mockImplementation(((path: string, options?: RequestOptions) =>
    impl(path, options)) as unknown as typeof apiGet);
}

function stubRatesApi(
  ratesFor: () => unknown | Promise<unknown> = () => ({ items: sampleRates() }),
): void {
  stubApiGet((path) => {
    if (path === '/meta/currencies') return Promise.resolve({ items: CURRENCIES });
    if (path === '/rates/manual') return Promise.resolve(ratesFor());
    return Promise.reject(new Error(`Unexpected GET ${path}`));
  });
}

function ratesGetCalls(): number {
  return vi.mocked(apiGet).mock.calls.filter(([path]) => path === '/rates/manual').length;
}

function mockPostResolved(rate: Rate, replayed = false): void {
  vi.mocked(apiPostIdempotent).mockResolvedValue({
    data: rate,
    idempotencyKey: 'test-key',
    replayed,
  } as never);
}

function mockDeleteResolved(replayed = false): void {
  vi.mocked(apiDeleteIdempotent).mockResolvedValue({
    data: undefined,
    idempotencyKey: 'test-key',
    replayed,
  } as never);
}

function renderRates() {
  window.history.replaceState(null, '', '/#/rates');
  const queryClient = createTestQueryClient();
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <main>
        <RatesScreen />
      </main>
    </QueryClientProvider>,
  );
  return { ...utils, queryClient, invalidateSpy };
}

async function renderLoaded() {
  const rendered = renderRates();
  await screen.findByRole('heading', { name: 'Manual rates' });
  await waitFor(() => {
    expect(screen.queryByText(/Loading manual rates/)).not.toBeInTheDocument();
  });
  return rendered;
}

function openAddDialog(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: 'Add rate' }));
  return screen.getByRole('dialog', { name: 'Add manual rate' });
}

const todayUtc = () => todayIsoDate('UTC');

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPostIdempotent).mockReset();
  vi.mocked(apiDeleteIdempotent).mockReset();
  window.history.replaceState(null, '', '/');
  stubRatesApi();
});

describe('RatesScreen listing', () => {
  it('lists own manual rates grouped by pair and date descending, with the FX-6 note, and is axe clean', async () => {
    renderRates();
    await screen.findByRole('heading', { name: 'EUR → LKR (1)' });
    expect(apiGet).toHaveBeenCalledWith(
      '/rates/manual',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    expect(screen.getByText(/Manual rates are private estimates for your account only/)).toBeInTheDocument();
    expect(
      screen.getByText(/For the same currency pair and date, your manual rate takes priority over a fetched rate/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Manual rates never\s+change posted amounts/)).toBeInTheDocument();
    expect(
      screen.getByText(/Adding and deleting manual rates share a limit of 60 changes per hour/),
    ).toBeInTheDocument();

    const headings = screen.getAllByRole('heading', { level: 2 });
    expect(headings.map((heading) => heading.textContent)).toEqual([
      'EUR → LKR (1)',
      'GBP → USD (1)',
      'USD → LKR (2)',
    ]);

    const eurGroup = screen.getByRole('region', { name: 'EUR → LKR (1)' });
    expect(within(eurGroup).getByText('330.123456789')).toBeInTheDocument();
    expect(within(eurGroup).getByText(/Rate date: 21\/12\/2026/)).toBeInTheDocument();

    const usdGroup = screen.getByRole('region', { name: 'USD → LKR (2)' });
    const usdRows = within(usdGroup).getAllByRole('listitem');
    expect(usdRows).toHaveLength(2);
    expect(usdRows[0]).toHaveTextContent('301.5');
    expect(usdRows[0]).toHaveTextContent('Rate date: 22/12/2026');
    expect(usdRows[1]).toHaveTextContent('300.125');
    expect(usdRows[1]).toHaveTextContent('Rate date: 20/12/2026');
    expect(
      within(usdGroup).getByRole('button', { name: 'Delete USD to LKR rate for 2026-12-22' }),
    ).toBeInTheDocument();

    await expectNoA11yViolations(document.body);
  });

  it('shows loading while the list request is pending', () => {
    stubApiGet((path) => {
      if (path === '/meta/currencies') return Promise.resolve({ items: CURRENCIES });
      if (path === '/rates/manual') return new Promise(() => undefined);
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });
    renderRates();
    expect(screen.getByText('Loading manual rates…')).toBeInTheDocument();
  });

  it('shows an error state with 429 retry copy and an empty state after retry', async () => {
    let fail = true;
    stubApiGet((path) => {
      if (path === '/meta/currencies') return Promise.resolve({ items: CURRENCIES });
      if (path === '/rates/manual') {
        if (fail) {
          return Promise.reject(
            new ApiError({
              status: 429,
              code: 'RATE_LIMITED',
              message: 'Too many requests.',
              requestId: 'req-rates',
              retryAfterSeconds: 20,
            }),
          );
        }
        return Promise.resolve({ items: [] });
      }
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });
    renderRates();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load manual rates');
    expect(alert).toHaveTextContent('Too many requests. Try again in 20 seconds.');
    expect(alert).toHaveTextContent('Reference: req-rates');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'No manual rates yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add your first rate' })).toBeInTheDocument();
    expect(ratesGetCalls()).toBe(2);
  });
});

describe('RatesScreen add', () => {
  it('validates base≠quote, positive rate with ≤10 decimals and date bounds, then sends the exact payload', async () => {
    const maxDate = rateMaxDate();
    const created: Rate = {
      id: '77',
      base: 'LKR',
      quote: 'USD',
      date: maxDate,
      rate: '300.1234567891',
      source: 'MANUAL',
    };
    mockPostResolved(created);
    const { invalidateSpy } = await renderLoaded();
    const dialog = openAddDialog();

    const baseSelect = within(dialog).getByLabelText('Base currency');
    const quoteSelect = within(dialog).getByLabelText('Quote currency');
    const rateInput = within(dialog).getByLabelText('Rate');
    const dateInput = within(dialog).getByLabelText('Rate date');
    expect(baseSelect).toHaveFocus();
    expect(baseSelect).toHaveValue('LKR');
    expect(quoteSelect).toHaveValue('USD');
    expect(dateInput).toHaveValue(todayUtc());
    expect(within(dialog).getByText(/share a limit of 60 changes per hour/)).toBeInTheDocument();

    // base = quote is rejected client-side.
    fireEvent.change(quoteSelect, { target: { value: 'LKR' } });
    expect(within(dialog).getByText('Base and quote currencies must differ.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    expect(apiPostIdempotent).not.toHaveBeenCalled();
    fireEvent.change(quoteSelect, { target: { value: 'USD' } });

    // Rate validation: format, positive, 10-decimal cap.
    fireEvent.change(rateInput, { target: { value: 'abc' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    expect(
      within(dialog).getByText('Enter a positive decimal rate as a string (no exponent, spaces or leading plus).'),
    ).toBeInTheDocument();
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    fireEvent.change(rateInput, { target: { value: '0' } });
    expect(within(dialog).getByText('Rate must be greater than zero.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    fireEvent.change(rateInput, { target: { value: '300.12345678901' } });
    expect(within(dialog).getByText('Rate allows at most 10 decimal places.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    // Date bounds: 2000-01-01..server-UTC today+1.
    fireEvent.change(rateInput, { target: { value: '300.1234567891' } });
    fireEvent.change(dateInput, { target: { value: addIsoDays(maxDate, 1) } });
    expect(
      within(dialog).getByText(`Date must be between 2000-01-01 and ${maxDate}.`),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    fireEvent.change(dateInput, { target: { value: '1999-12-31' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    expect(
      within(dialog).getByText(`Date must be between 2000-01-01 and ${maxDate}.`),
    ).toBeInTheDocument();
    expect(apiPostIdempotent).not.toHaveBeenCalled();

    // today+1 (maxDate) and a 10-decimal rate are accepted, and the payload is exact.
    fireEvent.change(dateInput, { target: { value: maxDate } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));

    await waitFor(() => expect(apiPostIdempotent).toHaveBeenCalledTimes(1));
    const expectedBody = {
      base: 'LKR',
      quote: 'USD',
      date: maxDate,
      rate: '300.1234567891',
    };
    expect(apiPostIdempotent).toHaveBeenCalledWith(
      '/rates/manual',
      expectedBody,
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    const sent = vi.mocked(apiPostIdempotent).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(['base', 'date', 'quote', 'rate']);
    expect(typeof sent['rate']).toBe('string');

    expect(
      await screen.findByText(`Manual rate added: LKR → USD on ${maxDate}.`),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['rates', 'manual'] }));
    await waitFor(() => expect(ratesGetCalls()).toBe(2));
  });

  it('surfaces RATE_EXISTS 409, maps 422 field errors (including DATE_OUT_OF_RANGE), and describes 429 limits', async () => {
    const { invalidateSpy } = await renderLoaded();
    const dialog = openAddDialog();
    fireEvent.change(within(dialog).getByLabelText('Rate'), { target: { value: '300.5' } });
    fireEvent.change(within(dialog).getByLabelText('Rate date'), { target: { value: todayUtc() } });

    vi.mocked(apiPostIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'RATE_EXISTS',
        message: 'A manual rate already exists.',
        requestId: 'req-exists',
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    let alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'You already have a manual rate for this currency pair and date. Delete the existing rate first, or choose a different pair or date.',
    );
    expect(alert).toHaveTextContent('Reference: req-exists');
    expect(screen.getByRole('dialog', { name: 'Add manual rate' })).toBeInTheDocument();
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(ratesGetCalls()).toBe(1);

    vi.mocked(apiPostIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'VALIDATION_FAILED',
        message: 'Check the highlighted fields.',
        requestId: 'req-422',
        fields: [
          { path: 'quote', code: 'SAME_CURRENCY', message: 'Base and quote currencies must differ.' },
          { path: 'rate', code: 'TOO_MANY_DECIMALS', message: 'Rate allows at most 10 decimal places.' },
          { path: 'other', code: 'UNKNOWN_FIELD', message: 'Unknown field.' },
        ],
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    expect(
      await within(dialog).findByText('Base and quote currencies must differ.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('Rate allows at most 10 decimal places.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Quote currency')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByLabelText('Rate')).toHaveAttribute('aria-invalid', 'true');
    alert = within(dialog).getByRole('alert');
    expect(alert).toHaveTextContent('Check the highlighted fields.');
    expect(alert).toHaveTextContent('Reference: req-422');

    vi.mocked(apiPostIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'DATE_OUT_OF_RANGE',
        message: 'Date is out of range.',
        requestId: 'req-range',
        fields: [
          {
            path: 'date',
            code: 'OUT_OF_RANGE',
            message: 'Date must be between 2000-01-01 and 2026-12-31.',
          },
        ],
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    expect(
      await within(dialog).findByText('Date must be between 2000-01-01 and 2026-12-31.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Rate date')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();

    vi.mocked(apiPostIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-429',
        retryAfterSeconds: 45,
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add rate' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'Too many requests. Try again in 45 seconds.',
      ),
    );
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Reference: req-429');
    expect(apiPostIdempotent).toHaveBeenCalledTimes(4);
    expect(screen.getByRole('dialog', { name: 'Add manual rate' })).toBeInTheDocument();
  });
});

describe('RatesScreen delete', () => {
  it('confirms deletion, treats a replayed 204 as success, and invalidates the cache', async () => {
    mockDeleteResolved(true);
    const { invalidateSpy } = await renderLoaded();
    const trigger = screen.getByRole('button', { name: 'Delete USD to LKR rate for 2026-12-22' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: 'Delete manual rate?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(dialog).toHaveTextContent('USD → LKR');
    expect(dialog).toHaveTextContent('301.5');
    expect(dialog).toHaveTextContent('22/12/2026');
    expect(dialog).toHaveTextContent(
      'This removes your private estimate only. Posted amounts are not changed.',
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete rate' }));
    await waitFor(() =>
      expect(apiDeleteIdempotent).toHaveBeenCalledWith(
        '/rates/manual/11',
        expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
      ),
    );
    expect(
      await screen.findByText('Manual rate deleted: USD → LKR on 2026-12-22.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['rates', 'manual'] }));
    await waitFor(() => expect(ratesGetCalls()).toBe(2));
  });

  it('maps delete 404 NOT_FOUND (foreign id) and 429 rate limits and keeps the dialog open', async () => {
    const { invalidateSpy } = await renderLoaded();
    const trigger = screen.getByRole('button', { name: 'Delete EUR to LKR rate for 2026-12-21' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Delete manual rate?' });

    vi.mocked(apiDeleteIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: 'Rate not found.',
        requestId: 'req-404',
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete rate' }));
    let alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('This manual rate no longer exists. Refresh the list and try again.');
    expect(alert).toHaveTextContent('Reference: req-404');
    expect(apiDeleteIdempotent).toHaveBeenCalledWith(
      '/rates/manual/12',
      expect.objectContaining({ idempotencyKey: expect.stringMatching(IDEMPOTENCY_KEY_PATTERN) }),
    );
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(ratesGetCalls()).toBe(1);
    expect(screen.getByRole('dialog', { name: 'Delete manual rate?' })).toBeInTheDocument();

    vi.mocked(apiDeleteIdempotent).mockRejectedValueOnce(
      new ApiError({
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many requests.',
        requestId: 'req-429-del',
        retryAfterSeconds: 45,
      }),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete rate' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'Too many requests. Try again in 45 seconds.',
      ),
    );
    alert = within(dialog).getByRole('alert');
    expect(alert).toHaveTextContent('Reference: req-429-del');
    expect(apiDeleteIdempotent).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});

describe('RatesScreen accessibility', () => {
  it('has no axe violations in the add and delete dialogs, focuses Base currency, traps Tab and restores focus', async () => {
    await renderLoaded();
    const trigger = screen.getByRole('button', { name: 'Add rate' });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Add manual rate' });
    expect(within(dialog).getByLabelText('Base currency')).toHaveFocus();
    await expectNoA11yViolations(document.body);

    const close = within(dialog).getByRole('button', { name: 'Close dialog' });
    const submit = within(dialog).getByRole('button', { name: 'Add rate' });
    submit.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(close).toHaveFocus();
    close.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(submit).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    const deleteTrigger = screen.getByRole('button', {
      name: 'Delete USD to LKR rate for 2026-12-20',
    });
    deleteTrigger.focus();
    fireEvent.click(deleteTrigger);
    const deleteDialog = await screen.findByRole('dialog', { name: 'Delete manual rate?' });
    await expectNoA11yViolations(document.body);
    expect(within(deleteDialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(deleteTrigger).toHaveFocus();
  });
});
