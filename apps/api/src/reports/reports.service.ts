import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { CLOCK, type Clock } from '../common/index.js';
import { DATABASE_POOLS, type SharedDatabase } from '../db/index.js';
import {
  assembleBalanceReport,
  assembleCategoryReport,
  assemblePeriodReport,
  buildRateIndex,
  type RateIndex,
  UsedRates,
} from './reports.calculation.js';
import type {
  BalanceDeltaDbRow,
  BalanceDeltaRow,
  BalanceReport,
  CategoryFlowDbRow,
  CategoryFlowRow,
  CategoryReport,
  CurrencyRow,
  DashboardTotals,
  ExchangeRateDbRow,
  FlowDbRow,
  FlowRow,
  IncomeExpenseReport,
  LoadedRateRow,
  ReportUser,
} from './reports.types.js';
import {
  buildPeriods,
  lastDayOfMonth,
  parseBalanceHistoryQuery,
  parseCategoryReportQuery,
  parseIncomeExpenseQuery,
} from './reports.validation.js';

// Reporting queries run as app_user inside the per-request transaction whose app.user_id is set
// by SharedDatabase.withUserTx (RLS + explicit user predicates). Every money calculation stays
// in decimal strings via reports.decimal/reports.calculation:
// - Flows (income/expense/refunds/category spending) use effective_date and that date's rate.
// - Stocks (net worth, balance history) use the point date's rate.
// - Same-currency amounts convert at 1 without consuming a rate row.
// - Missing rates appear in `uncovered`; nothing is invented.
@Injectable()
export class ReportsService {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(DATABASE_POOLS) private readonly db: SharedDatabase,
  ) {}

  async incomeExpense(user: ReportUser, query: unknown): Promise<IncomeExpenseReport> {
    const options = { timeZone: user.timeZone, now: this.clock() };
    const parsed = parseIncomeExpenseQuery(query, options);
    const periods = buildPeriods(parsed.from, parsed.to, parsed.interval);
    return this.db.withUserTx(user.userId, async (client) => {
      const decimals = await this.loadCurrencies(client);
      const rows = await this.loadFlowRows(client, user.userId, parsed.from, parsed.to);
      const rateIndex = await this.loadRateIndex(
        client,
        user.userId,
        user.reportingCurrency,
        parsed.to,
      );
      const usedRates = new UsedRates();
      const result = assemblePeriodReport(
        periods,
        rows,
        user.reportingCurrency,
        decimals,
        rateIndex,
        usedRates,
      );
      return { periods: result, ratesUsed: usedRates.list() };
    });
  }

  async categories(user: ReportUser, query: unknown): Promise<CategoryReport> {
    const parsed = parseCategoryReportQuery(query, { timeZone: user.timeZone, now: this.clock() });
    return this.db.withUserTx(user.userId, async (client) => {
      const decimals = await this.loadCurrencies(client);
      const rows = await this.loadCategoryRows(client, user.userId, parsed.from, parsed.to);
      const rateIndex = await this.loadRateIndex(
        client,
        user.userId,
        user.reportingCurrency,
        parsed.to,
      );
      const usedRates = new UsedRates();
      const items = assembleCategoryReport(
        rows,
        user.reportingCurrency,
        decimals,
        rateIndex,
        usedRates,
      );
      return { items, ratesUsed: usedRates.list() };
    });
  }

  async balanceHistory(user: ReportUser, query: unknown): Promise<BalanceReport> {
    const parsed = parseBalanceHistoryQuery(query, {
      timeZone: user.timeZone,
      now: this.clock(),
    });
    const periods = buildPeriods(parsed.from, parsed.to, parsed.interval);
    const pointDates = periods.map((period) => period.to);
    return this.db.withUserTx(user.userId, async (client) => {
      const decimals = await this.loadCurrencies(client);
      const deltas = await this.loadBalanceDeltas(client, user.userId, parsed.to);
      const rateIndex = await this.loadRateIndex(
        client,
        user.userId,
        user.reportingCurrency,
        parsed.to,
      );
      const usedRates = new UsedRates();
      const points = assembleBalanceReport(
        pointDates,
        deltas,
        user.reportingCurrency,
        decimals,
        rateIndex,
        usedRates,
      );
      return { points, ratesUsed: usedRates.list() };
    });
  }

  // Aggregate Totals for GET /dashboard: flows for the selected month plus current stock
  // valuation at the user's local today. One app_user transaction and one shared ratesUsed set
  // spanning netWorth, exchangeDifference, income, expenses, netCashFlow and spendingByCategory.
  async dashboardTotals(
    user: ReportUser,
    range: { readonly from: string; readonly to: string; readonly asOf: string },
  ): Promise<DashboardTotals> {
    return this.db.withUserTx(user.userId, async (client) => {
      const decimals = await this.loadCurrencies(client);
      const maxRateDate = range.to > range.asOf ? range.to : range.asOf;
      const rateIndex = await this.loadRateIndex(
        client,
        user.userId,
        user.reportingCurrency,
        maxRateDate,
      );
      const flowRows = await this.loadFlowRows(client, user.userId, range.from, range.to);
      const categoryRows = await this.loadCategoryRows(
        client,
        user.userId,
        range.from,
        range.to,
      );
      const deltas = await this.loadBalanceDeltas(client, user.userId, range.asOf);
      const usedRates = new UsedRates();
      const monthly = assemblePeriodReport(
        [{ from: range.from, to: range.to }],
        flowRows,
        user.reportingCurrency,
        decimals,
        rateIndex,
        usedRates,
      );
      const period = monthly[0];
      if (period === undefined) throw new Error('dashboard period missing');
      const spendingByCategory = assembleCategoryReport(
        categoryRows,
        user.reportingCurrency,
        decimals,
        rateIndex,
        usedRates,
      );
      const balancePoints = assembleBalanceReport(
        [range.asOf],
        deltas,
        user.reportingCurrency,
        decimals,
        rateIndex,
        usedRates,
      );
      const balance = balancePoints[0];
      if (balance === undefined) throw new Error('dashboard balance point missing');
      return {
        netWorth: balance.netWorth,
        exchangeDifference: balance.exchangeDifference,
        income: period.income,
        expenses: period.expenses,
        netCashFlow: period.netCashFlow,
        spendingByCategory,
        ratesUsed: usedRates.list(),
      };
    });
  }

  lastDayOfMonth(date: string): string {
    return lastDayOfMonth(date);
  }

  private async loadCurrencies(client: PoolClient): Promise<Map<string, number>> {
    const result = await client.query<CurrencyRow>(
      'SELECT code::text AS code, decimal_places FROM currencies',
    );
    const map = new Map<string, number>();
    for (const row of result.rows) map.set(row.code, row.decimal_places);
    return map;
  }

  private async loadFlowRows(
    client: PoolClient,
    userId: string,
    from: string,
    to: string,
  ): Promise<FlowRow[]> {
    const result = await client.query<FlowDbRow>(
      `SELECT p.currency::text AS currency,
              to_char(t.effective_date, 'YYYY-MM-DD') AS effective_date,
              SUM(CASE WHEN c.kind = 'INCOME' THEN -p.amount ELSE 0 END)::text AS income_amount,
              SUM(CASE WHEN c.kind = 'EXPENSE' THEN p.amount ELSE 0 END)::text AS expense_amount
         FROM postings p
         JOIN transactions t
           ON t.id = p.transaction_id AND t.user_id = p.user_id AND t.status = 'POSTED'
         JOIN ledger_accounts l
           ON l.id = p.ledger_account_id AND l.user_id = p.user_id
         JOIN categories c
           ON c.id = l.category_id AND c.user_id = p.user_id
        WHERE p.user_id = $1::uuid
          AND l.kind = 'CATEGORY'
          AND t.effective_date >= $2::date
          AND t.effective_date <= $3::date
        GROUP BY p.currency, t.effective_date
        ORDER BY t.effective_date, p.currency`,
      [userId, from, to],
    );
    return result.rows.map((row) => ({
      effectiveDate: row.effective_date,
      currency: row.currency,
      incomeAmount: row.income_amount,
      expenseAmount: row.expense_amount,
    }));
  }

  private async loadCategoryRows(
    client: PoolClient,
    userId: string,
    from: string,
    to: string,
  ): Promise<CategoryFlowRow[]> {
    const result = await client.query<CategoryFlowDbRow>(
      `SELECT l.category_id::text AS category_id,
              p.currency::text AS currency,
              to_char(t.effective_date, 'YYYY-MM-DD') AS effective_date,
              SUM(p.amount)::text AS amount
         FROM postings p
         JOIN transactions t
           ON t.id = p.transaction_id AND t.user_id = p.user_id AND t.status = 'POSTED'
         JOIN ledger_accounts l
           ON l.id = p.ledger_account_id AND l.user_id = p.user_id
         JOIN categories c
           ON c.id = l.category_id AND c.user_id = p.user_id
        WHERE p.user_id = $1::uuid
          AND l.kind = 'CATEGORY'
          AND c.kind = 'EXPENSE'
          AND t.effective_date >= $2::date
          AND t.effective_date <= $3::date
        GROUP BY l.category_id, p.currency, t.effective_date
        ORDER BY l.category_id, t.effective_date, p.currency`,
      [userId, from, to],
    );
    return result.rows.map((row) => ({
      categoryId: row.category_id,
      currency: row.currency,
      effectiveDate: row.effective_date,
      amount: row.amount,
    }));
  }

  // Cumulative stock deltas from the beginning of the ledger through `asOf`: account postings
  // (net worth) and hidden FX clearing postings (exchange difference).
  private async loadBalanceDeltas(
    client: PoolClient,
    userId: string,
    asOf: string,
  ): Promise<BalanceDeltaRow[]> {
    const result = await client.query<BalanceDeltaDbRow>(
      `SELECT p.currency::text AS currency,
              to_char(t.effective_date, 'YYYY-MM-DD') AS effective_date,
              SUM(CASE WHEN l.kind = 'ACCOUNT' THEN p.amount ELSE 0 END)::text AS account_delta,
              SUM(CASE WHEN l.kind = 'SYSTEM' AND l.system_code = 'FX_CLEARING'
                       THEN p.amount ELSE 0 END)::text AS clearing_delta
         FROM postings p
         JOIN transactions t
           ON t.id = p.transaction_id AND t.user_id = p.user_id AND t.status = 'POSTED'
         JOIN ledger_accounts l
           ON l.id = p.ledger_account_id AND l.user_id = p.user_id
        WHERE p.user_id = $1::uuid
          AND t.effective_date <= $2::date
          AND (l.kind = 'ACCOUNT' OR (l.kind = 'SYSTEM' AND l.system_code = 'FX_CLEARING'))
        GROUP BY p.currency, t.effective_date
        ORDER BY t.effective_date, p.currency`,
      [userId, asOf],
    );
    return result.rows.map((row) => ({
      effectiveDate: row.effective_date,
      currency: row.currency,
      accountDelta: row.account_delta,
      clearingDelta: row.clearing_delta,
    }));
  }

  // All visible rate rows for quote = reportingCurrency up to maxDate (user's manual rows plus
  // global fetched rows). Selection/tie-breaking is identical to the SQL rate lookup.
  private async loadRateIndex(
    client: PoolClient,
    userId: string,
    reportingCurrency: string,
    maxDate: string,
  ): Promise<RateIndex> {
    const result = await client.query<ExchangeRateDbRow>(
      `SELECT id::text AS id,
              trim(base::text) AS base,
              trim(quote::text) AS quote,
              to_char(rate_date, 'YYYY-MM-DD') AS rate_date,
              rate::text AS rate,
              source,
              (user_id IS NOT NULL) AS manual,
              to_char(fetched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS fetched_at
         FROM exchange_rates
        WHERE quote = $2::char(3)
          AND rate_date <= $3::date
          AND (user_id = $1::uuid OR user_id IS NULL)`,
      [userId, reportingCurrency, maxDate],
    );
    const rows: LoadedRateRow[] = result.rows.map((row) => ({
      id: row.id,
      base: row.base,
      quote: row.quote,
      rateDate: row.rate_date,
      rate: row.rate,
      source: row.source,
      manual: row.manual,
      fetchedAt: row.fetched_at,
    }));
    return buildRateIndex(rows);
  }
}
