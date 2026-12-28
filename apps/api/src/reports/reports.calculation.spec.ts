import {
  TotalAccumulator,
  UsedRates,
  assembleBalanceReport,
  assembleCategoryReport,
  assemblePeriodReport,
  buildRateIndex,
  findRate,
  toRateDto,
} from './reports.calculation.js';
import {
  addExact,
  isZeroExact,
  multiplyExact,
  roundHalfUpToScale,
  subtractExact,
} from './reports.decimal.js';
import type { LoadedRateRow } from './reports.types.js';

const DECIMALS = new Map<string, number>([
  ['LKR', 2],
  ['USD', 2],
  ['EUR', 2],
  ['JPY', 0],
]);

function rateRow(overrides: Partial<LoadedRateRow> & { id: string }): LoadedRateRow {
  return {
    base: 'USD',
    quote: 'LKR',
    rateDate: '2025-01-08',
    rate: '300',
    source: 'FRANKFURTER',
    manual: false,
    fetchedAt: '2025-01-08T00:00:00.000000Z',
    ...overrides,
  };
}

describe('report exact decimal helpers', () => {
  it('adds, subtracts and multiplies without floating point loss', () => {
    expect(addExact('0', '33.345000')).toBe('33.345000');
    expect(addExact('33.345', '33.345')).toBe('66.690');
    expect(subtractExact('100.00', '20.00')).toBe('80.00');
    expect(subtractExact('10.00', '30.00')).toBe('-20.00');
    expect(multiplyExact('10.00', '3.3345')).toBe('33.345000');
    expect(multiplyExact('-100.00', '310')).toBe('-31000.00');
    expect(isZeroExact('-0.000')).toBe(true);
    expect(isZeroExact('0.001')).toBe(false);
  });

  it('rounds half-up to the target scale, away from zero on a tie', () => {
    expect(roundHalfUpToScale('33.345', 2)).toBe('33.35');
    expect(roundHalfUpToScale('33.344', 2)).toBe('33.34');
    expect(roundHalfUpToScale('-2.345', 2)).toBe('-2.35');
    expect(roundHalfUpToScale('-2.344', 2)).toBe('-2.34');
    expect(roundHalfUpToScale('155.5', 0)).toBe('156');
    expect(roundHalfUpToScale('0', 2)).toBe('0.00');
    expect(roundHalfUpToScale('-0.001', 2)).toBe('0.00');
    expect(roundHalfUpToScale('12', 2)).toBe('12.00');
  });
});

describe('rate lookup and ratesUsed deduplication', () => {
  it('uses the most recent rate on or before the date, manual wins same-date ties, never a later date', () => {
    const index = buildRateIndex([
      rateRow({ id: '1', rateDate: '2025-01-08', rate: '300' }),
      rateRow({
        id: '2',
        rateDate: '2025-01-08',
        rate: '311',
        source: 'MANUAL',
        manual: true,
      }),
      rateRow({ id: '3', rateDate: '2025-01-12', rate: '999' }),
    ]);
    expect(findRate(index, 'USD', '2025-01-07')).toBeNull();
    expect(findRate(index, 'USD', '2025-01-10')?.id).toBe('2');
    expect(findRate(index, 'USD', '2025-01-10')?.rate).toBe('311');
    expect(findRate(index, 'USD', '2025-01-12')?.id).toBe('3');
    expect(findRate(index, 'EUR', '2025-01-12')).toBeNull();
  });

  it('deduplicates ratesUsed by rate row id and orders by numeric id', () => {
    const used = new UsedRates();
    used.add(toRateDto(rateRow({ id: '10', rateDate: '2025-02-01' })));
    used.add(toRateDto(rateRow({ id: '2', rateDate: '2025-01-01' })));
    used.add(toRateDto(rateRow({ id: '10', rateDate: '2025-02-01' })));
    expect(used.list()).toEqual([
      {
        id: '2',
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-01',
        rate: '300',
        source: 'FRANKFURTER',
      },
      {
        id: '10',
        base: 'USD',
        quote: 'LKR',
        date: '2025-02-01',
        rate: '300',
        source: 'FRANKFURTER',
      },
    ]);
  });
});

describe('Total and uncovered semantics', () => {
  it('returns zero totals for an empty period and no ratesUsed', () => {
    const used = new UsedRates();
    const periods = assemblePeriodReport(
      [{ from: '2025-01-01', to: '2025-01-31' }],
      [],
      'LKR',
      DECIMALS,
      buildRateIndex([]),
      used,
    );
    expect(periods).toEqual([
      {
        from: '2025-01-01',
        to: '2025-01-31',
        income: { amount: '0.00', currency: 'LKR', uncovered: [] },
        expenses: { amount: '0.00', currency: 'LKR', uncovered: [] },
        netCashFlow: { amount: '0.00', currency: 'LKR', uncovered: [] },
      },
    ]);
    expect(used.list()).toEqual([]);
  });

  it('converts flows at their effective-date rate and computes net cash flow as income minus expenses', () => {
    const used = new UsedRates();
    const periods = assemblePeriodReport(
      [{ from: '2025-01-01', to: '2025-01-31' }],
      [
        {
          effectiveDate: '2025-01-10',
          currency: 'USD',
          incomeAmount: '100.00',
          expenseAmount: '20.00',
        },
        {
          effectiveDate: '2025-01-11',
          currency: 'LKR',
          incomeAmount: '50.00',
          expenseAmount: '30.00',
        },
      ],
      'LKR',
      DECIMALS,
      buildRateIndex([rateRow({ id: '1', rateDate: '2025-01-08', rate: '300' })]),
      used,
    );
    const period = periods[0];
    expect(period?.income).toEqual({ amount: '30050.00', currency: 'LKR', uncovered: [] });
    expect(period?.expenses).toEqual({ amount: '6030.00', currency: 'LKR', uncovered: [] });
    expect(period?.netCashFlow).toEqual({ amount: '24020.00', currency: 'LKR', uncovered: [] });
    expect(used.list().map((rate) => rate.id)).toEqual(['1']);
  });

  it('lists uncovered currencies separately while keeping the converted subtotal', () => {
    const used = new UsedRates();
    const periods = assemblePeriodReport(
      [{ from: '2025-01-01', to: '2025-01-31' }],
      [
        {
          effectiveDate: '2025-01-10',
          currency: 'LKR',
          incomeAmount: '20.00',
          expenseAmount: '0.00',
        },
        {
          effectiveDate: '2025-01-10',
          currency: 'USD',
          incomeAmount: '10.00',
          expenseAmount: '0.00',
        },
        {
          effectiveDate: '2025-01-11',
          currency: 'USD',
          incomeAmount: '5.50',
          expenseAmount: '0.00',
        },
        {
          effectiveDate: '2025-01-10',
          currency: 'EUR',
          incomeAmount: '3.00',
          expenseAmount: '0.00',
        },
      ],
      'LKR',
      DECIMALS,
      buildRateIndex([]),
      used,
    );
    const period = periods[0];
    expect(period?.income).toEqual({
      amount: '20.00',
      currency: 'LKR',
      uncovered: [
        { currency: 'EUR', amount: '3.00' },
        { currency: 'USD', amount: '15.50' },
      ],
    });
    expect(period?.expenses).toEqual({ amount: '0.00', currency: 'LKR', uncovered: [] });
    expect(used.list()).toEqual([]);
  });

  it('returns amount null when nothing can be converted and never invents a total', () => {
    const accumulator = new TotalAccumulator();
    accumulator.addUncovered('USD', '10.00');
    accumulator.addUncovered('EUR', '2.50');
    expect(accumulator.build('LKR', DECIMALS)).toEqual({
      amount: null,
      currency: 'LKR',
      uncovered: [
        { currency: 'EUR', amount: '2.50' },
        { currency: 'USD', amount: '10.00' },
      ],
    });

    const used = new UsedRates();
    const period = assemblePeriodReport(
      [{ from: '2025-01-01', to: '2025-01-31' }],
      [
        {
          effectiveDate: '2025-01-10',
          currency: 'JPY',
          incomeAmount: '1000',
          expenseAmount: '0',
        },
      ],
      'LKR',
      DECIMALS,
      buildRateIndex([]),
      used,
    )[0];
    expect(period?.income).toEqual({
      amount: null,
      currency: 'LKR',
      uncovered: [{ currency: 'JPY', amount: '1000' }],
    });
    expect(period?.netCashFlow).toEqual({
      amount: null,
      currency: 'LKR',
      uncovered: [{ currency: 'JPY', amount: '1000' }],
    });
  });

  it('sums unrounded products and rounds half-up only at the end (FX-7)', () => {
    const used = new UsedRates();
    const periods = assemblePeriodReport(
      [
        { from: '2025-01-01', to: '2025-01-15' },
        { from: '2025-01-16', to: '2025-01-31' },
      ],
      [
        {
          effectiveDate: '2025-01-10',
          currency: 'USD',
          incomeAmount: '0',
          expenseAmount: '10.00',
        },
        {
          effectiveDate: '2025-01-11',
          currency: 'USD',
          incomeAmount: '0',
          expenseAmount: '10.00',
        },
      ],
      'LKR',
      DECIMALS,
      buildRateIndex([
        rateRow({ id: '9', rateDate: '2025-01-08', rate: '3.3345' }),
      ]),
      used,
    );
    // Each 10 USD converts to 33.345 LKR; per-item rounding would give 33.35 + 33.35 = 66.70.
    expect(periods[0]?.expenses.amount).toBe('66.69');
    expect(periods[1]?.expenses.amount).toBe('0.00');

    const halfUp = assemblePeriodReport(
      [{ from: '2025-01-01', to: '2025-01-31' }],
      [
        {
          effectiveDate: '2025-01-10',
          currency: 'USD',
          incomeAmount: '0',
          expenseAmount: '1.00',
        },
        {
          effectiveDate: '2025-01-11',
          currency: 'USD',
          incomeAmount: '0',
          expenseAmount: '1.00',
        },
      ],
      'LKR',
      DECIMALS,
      buildRateIndex([rateRow({ id: '8', rateDate: '2025-01-08', rate: '3.335' })]),
      new UsedRates(),
    );
    // 3.335 + 3.335 = 6.670 -> 6.67, not 3.34 + 3.34 = 6.68.
    expect(halfUp[0]?.expenses.amount).toBe('6.67');
  });

  it('assigns flows to the period containing the effective date and ignores out-of-range dates', () => {
    const periods = assemblePeriodReport(
      [
        { from: '2025-01-01', to: '2025-01-05' },
        { from: '2025-01-06', to: '2025-01-10' },
      ],
      [
        {
          effectiveDate: '2025-01-05',
          currency: 'LKR',
          incomeAmount: '5.00',
          expenseAmount: '0',
        },
        {
          effectiveDate: '2025-01-06',
          currency: 'LKR',
          incomeAmount: '6.00',
          expenseAmount: '0',
        },
        {
          effectiveDate: '2025-02-01',
          currency: 'LKR',
          incomeAmount: '99.00',
          expenseAmount: '0',
        },
      ],
      'LKR',
      DECIMALS,
      buildRateIndex([]),
      new UsedRates(),
    );
    expect(periods[0]?.income.amount).toBe('5.00');
    expect(periods[1]?.income.amount).toBe('6.00');
  });

  it('handles negative expense amounts (refunds) in net cash flow', () => {
    const period = assemblePeriodReport(
      [{ from: '2025-01-01', to: '2025-01-31' }],
      [
        {
          effectiveDate: '2025-01-10',
          currency: 'LKR',
          incomeAmount: '100.00',
          expenseAmount: '-10.00',
        },
      ],
      'LKR',
      DECIMALS,
      buildRateIndex([]),
      new UsedRates(),
    )[0];
    expect(period?.expenses.amount).toBe('-10.00');
    expect(period?.netCashFlow.amount).toBe('110.00');
  });

  it('returns amount 0.00 when only same-currency flows net to zero and consumes no rate', () => {
    const used = new UsedRates();
    const period = assemblePeriodReport(
      [{ from: '2025-01-01', to: '2025-01-31' }],
      [
        {
          effectiveDate: '2025-01-10',
          currency: 'LKR',
          incomeAmount: '10.00',
          expenseAmount: '10.00',
        },
      ],
      'LKR',
      DECIMALS,
      buildRateIndex([]),
      used,
    )[0];
    expect(period?.income.amount).toBe('10.00');
    expect(period?.expenses.amount).toBe('10.00');
    expect(period?.netCashFlow).toEqual({ amount: '0.00', currency: 'LKR', uncovered: [] });
    expect(used.list()).toEqual([]);
  });
});

describe('category report assembly', () => {
  const rateIndex = buildRateIndex([rateRow({ id: '7', rateDate: '2025-01-08', rate: '300' })]);

  it('nets refunds per category, converts at effective-date rates and orders by categoryId', () => {
    const used = new UsedRates();
    const items = assembleCategoryReport(
      [
        {
          categoryId: 'cat-b',
          effectiveDate: '2025-01-10',
          currency: 'LKR',
          amount: '20.00',
        },
        {
          categoryId: 'cat-a',
          effectiveDate: '2025-01-10',
          currency: 'USD',
          amount: '10.00',
        },
        {
          categoryId: 'cat-a',
          effectiveDate: '2025-01-12',
          currency: 'USD',
          amount: '-4.00',
        },
        {
          categoryId: 'cat-c',
          effectiveDate: '2025-01-10',
          currency: 'EUR',
          amount: '5.00',
        },
      ],
      'LKR',
      DECIMALS,
      rateIndex,
      used,
    );
    expect(items).toEqual([
      {
        categoryId: 'cat-a',
        total: { amount: '1800.00', currency: 'LKR', uncovered: [] },
      },
      {
        categoryId: 'cat-b',
        total: { amount: '20.00', currency: 'LKR', uncovered: [] },
      },
      {
        categoryId: 'cat-c',
        total: {
          amount: null,
          currency: 'LKR',
          uncovered: [{ currency: 'EUR', amount: '5.00' }],
        },
      },
    ]);
    expect(used.list().map((rate) => rate.id)).toEqual(['7']);
  });

  it('deduplicates a rate used by several categories and omits zero rows', () => {
    const used = new UsedRates();
    const items = assembleCategoryReport(
      [
        {
          categoryId: 'z',
          effectiveDate: '2025-01-10',
          currency: 'USD',
          amount: '10.00',
        },
        {
          categoryId: 'z',
          effectiveDate: '2025-01-10',
          currency: 'USD',
          amount: '-10.00',
        },
        {
          categoryId: 'a',
          effectiveDate: '2025-01-11',
          currency: 'USD',
          amount: '2.00',
        },
      ],
      'LKR',
      DECIMALS,
      rateIndex,
      used,
    );
    expect(items.map((item) => item.categoryId)).toEqual(['a', 'z']);
    expect(items[0]?.total.amount).toBe('600.00');
    expect(items[1]?.total.amount).toBe('0.00');
    expect(used.list()).toHaveLength(1);
  });
});

describe('balance history assembly', () => {
  it('values net worth at account balances and exchange difference at FX clearing balances (example 1)', () => {
    const rateIndex = buildRateIndex([
      rateRow({ id: '5', rateDate: '2025-01-08', rate: '310' }),
    ]);
    const used = new UsedRates();
    const points = assembleBalanceReport(
      ['2025-01-05', '2025-01-20'],
      [
        {
          effectiveDate: '2025-01-01',
          currency: 'LKR',
          accountDelta: '30005.00',
          clearingDelta: '0',
        },
        {
          effectiveDate: '2025-01-10',
          currency: 'LKR',
          accountDelta: '-30005.00',
          clearingDelta: '30000.00',
        },
        {
          effectiveDate: '2025-01-10',
          currency: 'USD',
          accountDelta: '100.00',
          clearingDelta: '-100.00',
        },
      ],
      'LKR',
      DECIMALS,
      rateIndex,
      used,
    );
    expect(points).toEqual([
      {
        date: '2025-01-05',
        netWorth: { amount: '30005.00', currency: 'LKR', uncovered: [] },
        exchangeDifference: { amount: '0.00', currency: 'LKR', uncovered: [] },
      },
      {
        date: '2025-01-20',
        netWorth: { amount: '31000.00', currency: 'LKR', uncovered: [] },
        exchangeDifference: { amount: '-1000.00', currency: 'LKR', uncovered: [] },
      },
    ]);
    expect(used.list().map((rate) => rate.id)).toEqual(['5']);
  });

  it('reports uncovered stocks when no rate exists on or before the point date', () => {
    const rateIndex = buildRateIndex([
      rateRow({ id: '6', rateDate: '2025-01-10', rate: '310' }),
    ]);
    const used = new UsedRates();
    const points = assembleBalanceReport(
      ['2025-01-05', '2025-01-20'],
      [
        {
          effectiveDate: '2025-01-01',
          currency: 'USD',
          accountDelta: '100.00',
          clearingDelta: '0',
        },
      ],
      'LKR',
      DECIMALS,
      rateIndex,
      used,
    );
    expect(points[0]?.netWorth).toEqual({
      amount: null,
      currency: 'LKR',
      uncovered: [{ currency: 'USD', amount: '100.00' }],
    });
    expect(points[1]?.netWorth).toEqual({
      amount: '31000.00',
      currency: 'LKR',
      uncovered: [],
    });
    expect(used.list().map((rate) => rate.id)).toEqual(['6']);
  });
});
