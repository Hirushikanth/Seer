// Regression guard for the reports query contract: income-expense and balance-history accept
// from/to/interval, while categories accepts only from/to (sending interval is an UNKNOWN_FIELD
// 422 from the API).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiGet } from '../../lib/api-client';
import {
  fetchBalanceReport,
  fetchCategoryReport,
  fetchIncomeExpenseReport,
  type ReportRange,
} from './reports-api';

vi.mock('../../lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api-client')>();
  return { ...actual, apiGet: vi.fn() };
});

const RANGE: ReportRange = {
  from: '2026-11-01',
  to: '2026-11-30',
  interval: 'month',
};

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiGet).mockResolvedValue({} as never);
});

function lastCall(): { path: string; query: Record<string, unknown> | undefined } {
  const [path, request] = vi.mocked(apiGet).mock.calls.at(-1) ?? [];
  return {
    path: path as string,
    query: (request as { query?: Record<string, unknown> } | undefined)?.query,
  };
}

describe('reports-api query parameters', () => {
  it('sends exactly from/to/interval for income-expense', async () => {
    await fetchIncomeExpenseReport(RANGE);
    const call = lastCall();
    expect(call.path).toBe('/reports/income-expense');
    expect(call.query).toEqual({ from: '2026-11-01', to: '2026-11-30', interval: 'month' });
    expect(Object.keys(call.query ?? {}).sort()).toEqual(['from', 'interval', 'to']);
  });

  it('sends exactly from/to/interval for balance-history', async () => {
    await fetchBalanceReport(RANGE);
    const call = lastCall();
    expect(call.path).toBe('/reports/balance-history');
    expect(call.query).toEqual({ from: '2026-11-01', to: '2026-11-30', interval: 'month' });
    expect(Object.keys(call.query ?? {}).sort()).toEqual(['from', 'interval', 'to']);
  });

  it('sends exactly from/to and never interval for categories', async () => {
    await fetchCategoryReport(RANGE);
    const call = lastCall();
    expect(call.path).toBe('/reports/categories');
    expect(call.query).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(Object.keys(call.query ?? {}).sort()).toEqual(['from', 'to']);
    expect(call.query).not.toHaveProperty('interval');
  });

  it('passes an AbortSignal through without altering the query shape', async () => {
    const controller = new AbortController();
    await fetchCategoryReport(RANGE, controller.signal);
    const [, request] = vi.mocked(apiGet).mock.calls.at(-1) ?? [];
    expect((request as { signal?: AbortSignal }).signal).toBe(controller.signal);
    expect((request as { query?: Record<string, unknown> }).query).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    });
  });
});
