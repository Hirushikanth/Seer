// Pure report assembly: Totals, uncovered currencies, rate selection, deduplicated ratesUsed,
// category breakdown and balance-history valuation. No database access, so every rule here is
// unit-testable (docs/planning/07-API-Contract.md section 7 "Reports", PRD section 10
// historical valuation policy, section 12 report formulas).
import type {
  BalanceDeltaRow,
  BalancePoint,
  CategoryFlowRow,
  CategoryTotal,
  FlowRow,
  LoadedRateRow,
  Period,
  PeriodRange,
  Rate,
  Total,
} from './reports.types.js';
import {
  addExact,
  isZeroExact,
  multiplyExact,
  roundHalfUpToScale,
  subtractExact,
} from './reports.decimal.js';

export type RateIndex = ReadonlyMap<string, readonly LoadedRateRow[]>;

function compareRateRows(a: LoadedRateRow, b: LoadedRateRow): number {
  if (a.rateDate !== b.rateDate) return a.rateDate < b.rateDate ? 1 : -1;
  if (a.manual !== b.manual) return a.manual ? -1 : 1;
  if (a.fetchedAt !== b.fetchedAt) return a.fetchedAt < b.fetchedAt ? 1 : -1;
  const left = BigInt(a.id);
  const right = BigInt(b.id);
  if (left !== right) return left > right ? -1 : 1;
  return 0;
}

// Builds a per-base index ordered exactly like the SQL rate lookup: most recent rate_date
// first, the user's manual row winning a same-date tie, then the newest fetched_at.
export function buildRateIndex(rows: readonly LoadedRateRow[]): RateIndex {
  const index = new Map<string, LoadedRateRow[]>();
  for (const row of rows) {
    const list = index.get(row.base);
    if (list === undefined) index.set(row.base, [row]);
    else list.push(row);
  }
  for (const list of index.values()) list.sort(compareRateRows);
  return index;
}

// Most recent rate on or before `date`; never a later date, never an inverse pair.
export function findRate(index: RateIndex, base: string, date: string): LoadedRateRow | null {
  const list = index.get(base);
  if (list === undefined) return null;
  for (const row of list) {
    if (row.rateDate <= date) return row;
  }
  return null;
}

export function toRateDto(row: LoadedRateRow): Rate {
  return {
    id: row.id,
    base: row.base,
    quote: row.quote,
    date: row.rateDate,
    rate: row.rate,
    source: row.source,
  };
}

function compareRateIds(a: Rate, b: Rate): number {
  const left = BigInt(a.id);
  const right = BigInt(b.id);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

// Collects the exact rate rows used to convert amounts. Deduplication is by rate row id (the
// primary key of exchange_rates), ordered by numeric id ascending for deterministic responses.
export class UsedRates {
  private readonly byId = new Map<string, Rate>();

  add(rate: Rate): void {
    if (!this.byId.has(rate.id)) this.byId.set(rate.id, rate);
  }

  list(): Rate[] {
    return [...this.byId.values()].sort(compareRateIds);
  }
}

// Accumulates one Total: exact converted amounts are summed without intermediate rounding;
// amounts that cannot be converted are kept per source currency in `uncovered`.
// - Converted + uncovered: amount holds the converted subtotal, uncovered lists the rest.
// - Nothing convertible but uncovered present: amount is null.
// - No amounts at all (or all net to zero): amount is a zero string at the reporting scale.
export class TotalAccumulator {
  private converted = '0';
  private hasConverted = false;
  private readonly uncoveredByCurrency = new Map<string, string>();

  addConverted(amount: string, rate: string): void {
    if (isZeroExact(amount)) return;
    this.converted = addExact(this.converted, multiplyExact(amount, rate));
    this.hasConverted = true;
  }

  addUncovered(currency: string, amount: string): void {
    if (isZeroExact(amount)) return;
    const previous = this.uncoveredByCurrency.get(currency) ?? '0';
    this.uncoveredByCurrency.set(currency, addExact(previous, amount));
  }

  build(reportingCurrency: string, decimals: ReadonlyMap<string, number>): Total {
    const reportingDecimals = decimals.get(reportingCurrency);
    if (reportingDecimals === undefined) throw new Error('currency decimal places missing');
    const uncovered = [...this.uncoveredByCurrency.entries()]
      .filter(([, amount]) => !isZeroExact(amount))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([currency, amount]) => {
        const dp = decimals.get(currency);
        if (dp === undefined) throw new Error('currency decimal places missing');
        return { currency, amount: roundHalfUpToScale(amount, dp) };
      });
    let amount: string | null;
    if (this.hasConverted) {
      amount = roundHalfUpToScale(this.converted, reportingDecimals);
    } else if (uncovered.length === 0) {
      amount = roundHalfUpToScale('0', reportingDecimals);
    } else {
      amount = null;
    }
    return { amount, currency: reportingCurrency, uncovered };
  }
}

interface ResolvedRate {
  readonly rateValue: string;
  readonly rateRow: LoadedRateRow | null;
}

function resolveRate(
  rateIndex: RateIndex,
  reportingCurrency: string,
  currency: string,
  date: string,
): ResolvedRate | null {
  if (currency === reportingCurrency) return { rateValue: '1', rateRow: null };
  const row = findRate(rateIndex, currency, date);
  if (row === null) return null;
  return { rateValue: row.rate, rateRow: row };
}

function findPeriodIndex(periods: readonly PeriodRange[], date: string): number {
  let low = 0;
  let high = periods.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const period = periods[mid];
    if (period === undefined) return -1;
    if (date < period.from) high = mid - 1;
    else if (date > period.to) low = mid + 1;
    else return mid;
  }
  return -1;
}

interface PeriodAccumulators {
  readonly income: TotalAccumulator;
  readonly expenses: TotalAccumulator;
  readonly netCashFlow: TotalAccumulator;
}

// Income = negated sum of income-category postings; expenses = expense-category postings net of
// refunds; net cash flow = income - expenses. Flows convert at their effective-date rate.
export function assemblePeriodReport(
  periods: readonly PeriodRange[],
  rows: readonly FlowRow[],
  reportingCurrency: string,
  decimals: ReadonlyMap<string, number>,
  rateIndex: RateIndex,
  usedRates: UsedRates,
): Period[] {
  const buckets: PeriodAccumulators[] = periods.map(() => ({
    income: new TotalAccumulator(),
    expenses: new TotalAccumulator(),
    netCashFlow: new TotalAccumulator(),
  }));
  for (const row of rows) {
    const index = findPeriodIndex(periods, row.effectiveDate);
    if (index < 0) continue;
    const bucket = buckets[index];
    if (bucket === undefined) continue;
    const netCashFlowAmount = subtractExact(row.incomeAmount, row.expenseAmount);
    const metrics: Array<{ readonly accumulator: TotalAccumulator; readonly amount: string }> = [
      { accumulator: bucket.income, amount: row.incomeAmount },
      { accumulator: bucket.expenses, amount: row.expenseAmount },
      { accumulator: bucket.netCashFlow, amount: netCashFlowAmount },
    ];
    const anyNonZero = metrics.some((metric) => !isZeroExact(metric.amount));
    if (!anyNonZero) continue;
    const resolved = resolveRate(rateIndex, reportingCurrency, row.currency, row.effectiveDate);
    if (resolved !== null && resolved.rateRow !== null) {
      usedRates.add(toRateDto(resolved.rateRow));
    }
    for (const metric of metrics) {
      if (isZeroExact(metric.amount)) continue;
      if (resolved === null) metric.accumulator.addUncovered(row.currency, metric.amount);
      else metric.accumulator.addConverted(metric.amount, resolved.rateValue);
    }
  }
  return periods.map((period, index) => {
    const bucket = buckets[index];
    if (bucket === undefined) throw new Error('period accumulator missing');
    return {
      from: period.from,
      to: period.to,
      income: bucket.income.build(reportingCurrency, decimals),
      expenses: bucket.expenses.build(reportingCurrency, decimals),
      netCashFlow: bucket.netCashFlow.build(reportingCurrency, decimals),
    };
  });
}

// Category breakdown: expense-category postings net of refunds (signed spending), converted at
// each posting's effective-date rate. Items are ordered by categoryId.
export function assembleCategoryReport(
  rows: readonly CategoryFlowRow[],
  reportingCurrency: string,
  decimals: ReadonlyMap<string, number>,
  rateIndex: RateIndex,
  usedRates: UsedRates,
): CategoryTotal[] {
  const byCategory = new Map<string, TotalAccumulator>();
  for (const row of rows) {
    if (isZeroExact(row.amount)) continue;
    let accumulator = byCategory.get(row.categoryId);
    if (accumulator === undefined) {
      accumulator = new TotalAccumulator();
      byCategory.set(row.categoryId, accumulator);
    }
    const resolved = resolveRate(rateIndex, reportingCurrency, row.currency, row.effectiveDate);
    if (resolved !== null && resolved.rateRow !== null) {
      usedRates.add(toRateDto(resolved.rateRow));
    }
    if (resolved === null) accumulator.addUncovered(row.currency, row.amount);
    else accumulator.addConverted(row.amount, resolved.rateValue);
  }
  return [...byCategory.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([categoryId, accumulator]) => ({
      categoryId,
      total: accumulator.build(reportingCurrency, decimals),
    }));
}

// Balance history: at each point date, stocks (account balances for netWorth, FX clearing
// balances for exchangeDifference) convert per currency at the most recent rate on or before
// that date. Deltas are cumulative from the beginning of the ledger.
export function assembleBalanceReport(
  pointDates: readonly string[],
  deltas: readonly BalanceDeltaRow[],
  reportingCurrency: string,
  decimals: ReadonlyMap<string, number>,
  rateIndex: RateIndex,
  usedRates: UsedRates,
): BalancePoint[] {
  const sortedDeltas = [...deltas].sort((a, b) =>
    a.effectiveDate < b.effectiveDate ? -1 : a.effectiveDate > b.effectiveDate ? 1 : 0,
  );
  const balances = new Map<string, { account: string; clearing: string }>();
  const orderedPoints = [...pointDates].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const points: BalancePoint[] = [];
  let cursor = 0;
  for (const date of orderedPoints) {
    while (cursor < sortedDeltas.length) {
      const delta = sortedDeltas[cursor];
      if (delta === undefined || delta.effectiveDate > date) break;
      const current = balances.get(delta.currency) ?? { account: '0', clearing: '0' };
      current.account = addExact(current.account, delta.accountDelta);
      current.clearing = addExact(current.clearing, delta.clearingDelta);
      balances.set(delta.currency, current);
      cursor += 1;
    }
    const netWorthAccumulator = new TotalAccumulator();
    const exchangeAccumulator = new TotalAccumulator();
    const currencies = [...balances.keys()].sort();
    for (const currency of currencies) {
      const balance = balances.get(currency);
      if (balance === undefined) continue;
      const accountNonZero = !isZeroExact(balance.account);
      const clearingNonZero = !isZeroExact(balance.clearing);
      if (!accountNonZero && !clearingNonZero) continue;
      const resolved = resolveRate(rateIndex, reportingCurrency, currency, date);
      if (resolved !== null && resolved.rateRow !== null) {
        usedRates.add(toRateDto(resolved.rateRow));
      }
      if (accountNonZero) {
        if (resolved === null) netWorthAccumulator.addUncovered(currency, balance.account);
        else netWorthAccumulator.addConverted(balance.account, resolved.rateValue);
      }
      if (clearingNonZero) {
        if (resolved === null) exchangeAccumulator.addUncovered(currency, balance.clearing);
        else exchangeAccumulator.addConverted(balance.clearing, resolved.rateValue);
      }
    }
    points.push({
      date,
      netWorth: netWorthAccumulator.build(reportingCurrency, decimals),
      exchangeDifference: exchangeAccumulator.build(reportingCurrency, decimals),
    });
  }
  return points;
}
