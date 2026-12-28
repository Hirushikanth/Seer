import { jest } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { QueryResultRow } from 'pg';
import type { Server } from 'node:http';
import { AppModule } from '../../src/app.module.js';
import {
  addDays,
  currentMonth,
  installPlatformKernel,
  localToday,
} from '../../src/common/index.js';
import { AppConfig, type ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import type { Rate } from '../../src/ledger/rates/rates.types.js';
import type { TransactionDto } from '../../src/ledger/transactions/index.js';
import { createIntegrationPools, withOwnerClient } from './helpers.js';
import { integrationApiConfig, prepareDatabaseEnv } from './identity-helpers.js';
import {
  findBuiltinCategoryFixture,
  idempotentRequest,
  insertAccountFixture,
  insertCategoryFixture,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerClient,
} from './ledger-helpers.js';

jest.setTimeout(180_000);

interface ReportsTestApp {
  app: INestApplication;
  server: Server;
  config: ApiConfig;
  close: () => Promise<void>;
}

async function createReportsTestApp(): Promise<ReportsTestApp> {
  const config = integrationApiConfig();
  prepareDatabaseEnv();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(AppConfig)
    .useValue({ get: () => config })
    .compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  installPlatformKernel(app, { appOrigin: config.appOrigin });
  await app.init();
  return {
    app,
    server: app.getHttpServer() as Server,
    config,
    close: async () => {
      await app.close();
    },
  };
}

interface UncoveredBody {
  currency: string;
  amount: string;
}

interface TotalBody {
  amount: string | null;
  currency: string;
  uncovered: UncoveredBody[];
}

interface CategoryTotalBody {
  categoryId: string;
  total: TotalBody;
}

interface PeriodBody {
  from: string;
  to: string;
  income: TotalBody;
  expenses: TotalBody;
  netCashFlow: TotalBody;
}

interface IncomeExpenseBody {
  periods: PeriodBody[];
  ratesUsed: Rate[];
}

interface CategoryReportBody {
  items: CategoryTotalBody[];
  ratesUsed: Rate[];
}

interface BalancePointBody {
  date: string;
  netWorth: TotalBody;
  exchangeDifference: TotalBody;
}

interface BalanceReportBody {
  points: BalancePointBody[];
  ratesUsed: Rate[];
}

interface ValuationBody {
  amount: string;
  currency: string;
  rate: string;
  rateDate: string;
  source: string;
}

interface AccountBody {
  id: string;
  name: string;
  type: string;
  currency: string;
  balance: string;
  reportingValue: ValuationBody | null;
}

interface BudgetBody {
  id: string;
  month: string;
  categoryId: string | null;
  limit: string;
  currency: string;
  limitConversion: ValuationBody | null;
  spent: string;
  percentUsed: string;
  state: 'OK' | 'NEAR' | 'OVER';
  uncovered: UncoveredBody[];
  ratesUsed: Rate[];
}

interface DashboardBody {
  accounts: AccountBody[];
  netWorth: TotalBody;
  exchangeDifference: TotalBody;
  income: TotalBody;
  expenses: TotalBody;
  netCashFlow: TotalBody;
  spendingByCategory: CategoryTotalBody[];
  recent: TransactionDto[];
  budgets: BudgetBody[];
  ratesUsed: Rate[];
}

async function ownerQuery<T extends QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return withOwnerClient(async (client) => {
    const result = await client.query<T>(sql, params);
    return result.rows;
  });
}

async function insertGlobalFetchedRate(
  base: string,
  quote: string,
  date: string,
  rate: string,
  source = 'FRANKFURTER',
): Promise<void> {
  await withOwnerClient(async (client) => {
    await client.query(
      `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
       VALUES (NULL, $1::char(3), $2::char(3), $3::date, $4::numeric, $5)`,
      [base, quote, date, rate, source],
    );
  });
}

async function postingsSnapshot(transactionId: string): Promise<unknown[]> {
  return ownerQuery(
    `SELECT p.amount::text AS amount, p.currency::text AS currency, l.kind,
            l.account_id::text AS account_id, l.category_id::text AS category_id,
            l.system_code
       FROM postings p
       JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = $1::uuid
      ORDER BY p.id`,
    [transactionId],
  );
}

async function createAccount(
  client: LedgerClient,
  body: Record<string, unknown>,
): Promise<AccountBody> {
  const response = await idempotentRequest(client, 'POST', '/api/v1/accounts', { body });
  expect(response.status).toBe(201);
  return response.body as AccountBody;
}

async function postTransaction(
  client: LedgerClient,
  body: Record<string, unknown>,
): Promise<TransactionDto> {
  const response = await idempotentRequest(client, 'POST', '/api/v1/transactions', { body });
  expect(response.status).toBe(201);
  return response.body as TransactionDto;
}

async function postExpense(
  client: LedgerClient,
  input: { date: string; accountId: string; categoryId: string; amount: string },
): Promise<TransactionDto> {
  return postTransaction(client, {
    type: 'EXPENSE',
    date: input.date,
    accountId: input.accountId,
    amount: input.amount,
    categories: [{ categoryId: input.categoryId, amount: input.amount }],
  });
}

async function postIncome(
  client: LedgerClient,
  input: { date: string; accountId: string; categoryId: string; amount: string },
): Promise<TransactionDto> {
  return postTransaction(client, {
    type: 'INCOME',
    date: input.date,
    accountId: input.accountId,
    amount: input.amount,
    categories: [{ categoryId: input.categoryId, amount: input.amount }],
  });
}

async function postRefund(
  client: LedgerClient,
  input: { date: string; accountId: string; categoryId: string; amount: string },
): Promise<TransactionDto> {
  return postTransaction(client, {
    type: 'REFUND',
    date: input.date,
    accountId: input.accountId,
    amount: input.amount,
    categories: [{ categoryId: input.categoryId, amount: input.amount }],
  });
}

async function postTransfer(
  client: LedgerClient,
  input: {
    date: string;
    sourceAccountId: string;
    destinationAccountId: string;
    amount: string;
    fee?: string;
  },
): Promise<TransactionDto> {
  return postTransaction(client, {
    type: 'TRANSFER',
    date: input.date,
    sourceAccountId: input.sourceAccountId,
    destinationAccountId: input.destinationAccountId,
    amount: input.amount,
    fee: input.fee ?? '0.00',
  });
}

async function createBudget(
  client: LedgerClient,
  body: Record<string, unknown>,
): Promise<BudgetBody> {
  const response = await idempotentRequest(client, 'POST', '/api/v1/budgets', { body });
  expect(response.status).toBe(201);
  return response.body as BudgetBody;
}

async function createManualRate(
  client: LedgerClient,
  body: Record<string, unknown>,
): Promise<Rate> {
  const response = await idempotentRequest(client, 'POST', '/api/v1/rates/manual', { body });
  expect(response.status).toBe(201);
  return response.body as Rate;
}

function errorBody(body: unknown): { code: string; fields?: Array<{ path: string; code: string }> } {
  return (body as { error: { code: string; fields?: Array<{ path: string; code: string }> } })
    .error;
}

function findById<T extends { id: string }>(items: readonly T[], id: string): T {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) throw new Error(`item not found: ${id}`);
  return item;
}

describe('dashboard and reports (PostgreSQL 16)', () => {
  let app: ReportsTestApp;
  let pools: DatabasePools;

  beforeAll(async () => {
    app = await createReportsTestApp();
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  it('returns exact DTO key sets, decimal strings, clipped periods and period-end balance points', async () => {
    const user = await signupLedgerUser(app);
    const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
    await postExpense(user.client, {
      date: '2025-02-10',
      accountId: account.id,
      categoryId: category.id,
      amount: '12.50',
    });
    const budget = await createBudget(user.client, {
      month: '2025-02-01',
      categoryId: null,
      limit: '100.00',
    });

    const dashRes = await user.client.get('/api/v1/dashboard?month=2025-02-01');
    expect(dashRes.status).toBe(200);
    const dashboard = dashRes.body as DashboardBody;
    expect(Object.keys(dashboard).sort()).toEqual([
      'accounts',
      'budgets',
      'exchangeDifference',
      'expenses',
      'income',
      'netCashFlow',
      'netWorth',
      'ratesUsed',
      'recent',
      'spendingByCategory',
    ]);
    expect(Object.keys(dashboard.netWorth).sort()).toEqual(['amount', 'currency', 'uncovered']);
    expect(Object.keys(dashboard.spendingByCategory[0] ?? {}).sort()).toEqual([
      'categoryId',
      'total',
    ]);
    expect(dashboard.accounts).toHaveLength(1);
    expect(dashboard.netWorth).toEqual({ amount: '-12.50', currency: 'LKR', uncovered: [] });
    expect(dashboard.exchangeDifference).toEqual({
      amount: '0.00',
      currency: 'LKR',
      uncovered: [],
    });
    expect(dashboard.income).toEqual({ amount: '0.00', currency: 'LKR', uncovered: [] });
    expect(dashboard.expenses).toEqual({ amount: '12.50', currency: 'LKR', uncovered: [] });
    expect(dashboard.netCashFlow).toEqual({ amount: '-12.50', currency: 'LKR', uncovered: [] });
    expect(dashboard.spendingByCategory).toEqual([
      { categoryId: category.id, total: { amount: '12.50', currency: 'LKR', uncovered: [] } },
    ]);
    expect(dashboard.budgets).toEqual([budget]);
    expect(dashboard.ratesUsed).toEqual([]);
    expect(dashboard.recent).toHaveLength(1);
    expect(Object.keys(dashboard.recent[0] ?? {}).sort()).toEqual([
      'correction',
      'date',
      'fx',
      'id',
      'notes',
      'originalTransactionId',
      'payee',
      'postedAt',
      'postings',
      'reversedById',
      'tagIds',
      'type',
      'warnings',
    ]);
    expect(Object.keys(budget).sort()).toEqual([
      'categoryId',
      'currency',
      'id',
      'limit',
      'limitConversion',
      'month',
      'percentUsed',
      'ratesUsed',
      'spent',
      'state',
      'uncovered',
    ]);

    const ieRes = await user.client.get(
      '/api/v1/reports/income-expense?from=2025-01-15&to=2025-03-10&interval=month',
    );
    expect(ieRes.status).toBe(200);
    const ie = ieRes.body as IncomeExpenseBody;
    expect(Object.keys(ie).sort()).toEqual(['periods', 'ratesUsed']);
    expect(ie.periods.map((period) => [period.from, period.to])).toEqual([
      ['2025-01-15', '2025-01-31'],
      ['2025-02-01', '2025-02-28'],
      ['2025-03-01', '2025-03-10'],
    ]);
    expect(Object.keys(ie.periods[0] ?? {}).sort()).toEqual([
      'expenses',
      'from',
      'income',
      'netCashFlow',
      'to',
    ]);
    expect(ie.periods[0]?.expenses).toEqual({ amount: '0.00', currency: 'LKR', uncovered: [] });
    expect(ie.periods[1]?.expenses).toEqual({ amount: '12.50', currency: 'LKR', uncovered: [] });
    expect(ie.periods[1]?.netCashFlow).toEqual({ amount: '-12.50', currency: 'LKR', uncovered: [] });
    expect(ie.periods[2]?.expenses).toEqual({ amount: '0.00', currency: 'LKR', uncovered: [] });
    expect(ie.ratesUsed).toEqual([]);

    const catRes = await user.client.get(
      '/api/v1/reports/categories?from=2025-02-01&to=2025-02-28',
    );
    expect(catRes.status).toBe(200);
    const cat = catRes.body as CategoryReportBody;
    expect(Object.keys(cat).sort()).toEqual(['items', 'ratesUsed']);
    expect(cat.items).toEqual([
      { categoryId: category.id, total: { amount: '12.50', currency: 'LKR', uncovered: [] } },
    ]);
    expect(cat.ratesUsed).toEqual([]);

    const balRes = await user.client.get(
      '/api/v1/reports/balance-history?from=2025-01-15&to=2025-03-10&interval=month',
    );
    expect(balRes.status).toBe(200);
    const bal = balRes.body as BalanceReportBody;
    expect(Object.keys(bal).sort()).toEqual(['points', 'ratesUsed']);
    expect(bal.points.map((point) => point.date)).toEqual([
      '2025-01-31',
      '2025-02-28',
      '2025-03-10',
    ]);
    expect(Object.keys(bal.points[0] ?? {}).sort()).toEqual([
      'date',
      'exchangeDifference',
      'netWorth',
    ]);
    expect(bal.points[0]?.netWorth).toEqual({ amount: '0.00', currency: 'LKR', uncovered: [] });
    expect(bal.points[1]?.netWorth).toEqual({ amount: '-12.50', currency: 'LKR', uncovered: [] });
    expect(bal.points[2]?.netWorth).toEqual({ amount: '-12.50', currency: 'LKR', uncovered: [] });
    expect(bal.points[1]?.exchangeDifference).toEqual({
      amount: '0.00',
      currency: 'LKR',
      uncovered: [],
    });
    expect(bal.ratesUsed).toEqual([]);
  });

  it('validates dashboard month and report dates/interval over HTTP and requires a session', async () => {
    const user = await signupLedgerUser(app);

    const badMonth = await user.client.get('/api/v1/dashboard?month=2025-02-02');
    expect(badMonth.status).toBe(422);
    expect(errorBody(badMonth.body).code).toBe('VALIDATION_FAILED');
    expect(errorBody(badMonth.body).fields?.[0]).toMatchObject({
      path: 'month',
      code: 'INVALID_MONTH',
    });
    const unknownMonthField = await user.client.get('/api/v1/dashboard?year=2025');
    expect(unknownMonthField.status).toBe(422);
    expect(errorBody(unknownMonthField.body).fields?.[0]?.code).toBe('UNKNOWN_FIELD');

    const missingTo = await user.client.get('/api/v1/reports/income-expense?from=2025-01-01');
    expect(missingTo.status).toBe(422);
    expect(errorBody(missingTo.body).code).toBe('VALIDATION_FAILED');
    expect(errorBody(missingTo.body).fields?.[0]).toMatchObject({
      path: 'to',
      code: 'REQUIRED',
    });

    const reversed = await user.client.get(
      '/api/v1/reports/categories?from=2025-02-01&to=2025-01-31',
    );
    expect(reversed.status).toBe(422);
    expect(errorBody(reversed.body).fields?.[0]).toMatchObject({ path: 'to', code: 'RANGE' });

    const beforeMin = await user.client.get(
      '/api/v1/reports/balance-history?from=1999-12-31&to=2025-01-31',
    );
    expect(beforeMin.status).toBe(422);
    expect(errorBody(beforeMin.body).code).toBe('DATE_OUT_OF_RANGE');

    const tomorrow = addDays(localToday('UTC'), 1);
    const futureTo = await user.client.get(
      `/api/v1/reports/income-expense?from=2025-01-01&to=${tomorrow}`,
    );
    expect(futureTo.status).toBe(422);
    expect(errorBody(futureTo.body).code).toBe('DATE_OUT_OF_RANGE');

    const badInterval = await user.client.get(
      '/api/v1/reports/income-expense?from=2025-01-01&to=2025-01-31&interval=quarter',
    );
    expect(badInterval.status).toBe(422);
    expect(errorBody(badInterval.body).fields?.[0]).toMatchObject({
      path: 'interval',
      code: 'INVALID_VALUE',
    });

    const intervalOnCategories = await user.client.get(
      '/api/v1/reports/categories?from=2025-01-01&to=2025-01-31&interval=month',
    );
    expect(intervalOnCategories.status).toBe(422);
    expect(errorBody(intervalOnCategories.body).fields?.[0]?.code).toBe('UNKNOWN_FIELD');

    const unauthenticatedDashboard = await user.client.get('/api/v1/dashboard', {
      omitAuth: true,
    });
    expect(unauthenticatedDashboard.status).toBe(401);
    expect(errorBody(unauthenticatedDashboard.body).code).toBe('UNAUTHENTICATED');
    const unauthenticatedReport = await user.client.get(
      '/api/v1/reports/balance-history?from=2025-01-01&to=2025-01-31',
      { omitAuth: true },
    );
    expect(unauthenticatedReport.status).toBe(401);
    expect(errorBody(unauthenticatedReport.body).code).toBe('UNAUTHENTICATED');
  });

  it('worked example 1: cross-currency transfer reports net worth 31,000 LKR and exchange difference -1,000 LKR', async () => {
    const user = await signupLedgerUser(app);
    const source = await createAccount(user.client, {
      name: 'LKR Bank',
      type: 'BANK',
      currency: 'LKR',
      withdrawalFee: '0.00',
      openingBalance: { date: '2025-01-01', amount: '30005.00' },
    });
    const destination = await createAccount(user.client, {
      name: 'USD Bank',
      type: 'BANK',
      currency: 'USD',
      withdrawalFee: '0.00',
    });
    const bankCharges = await findBuiltinCategoryFixture(
      pools,
      user.userId,
      'expense_bank_charges',
    );

    const transfer = await postTransaction(user.client, {
      type: 'TRANSFER',
      date: '2025-01-10',
      sourceAccountId: source.id,
      destinationAccountId: destination.id,
      amountSent: '30005.00',
      amountReceived: '100.00',
      fee: '5.00',
    });
    expect(transfer.fx).toEqual({
      rate: '0.0033333333',
      rateDate: '2025-01-10',
      source: 'MANUAL',
    });
    expect(transfer.postings).toEqual([
      { amount: '-30005.00', currency: 'LKR', accountId: source.id },
      { amount: '5.00', currency: 'LKR', categoryId: bankCharges.id },
      { amount: '30000.00', currency: 'LKR', system: 'FX_CLEARING' },
      { amount: '-100.00', currency: 'USD', system: 'FX_CLEARING' },
      { amount: '100.00', currency: 'USD', accountId: destination.id },
    ]);

    // Later provider valuation: USD 100 is worth LKR 31,000; clearing nets to -LKR 1,000.
    await insertGlobalFetchedRate('USD', 'LKR', '2025-01-20', '310');

    const dashRes = await user.client.get('/api/v1/dashboard?month=2025-01-01');
    expect(dashRes.status).toBe(200);
    const dashboard = dashRes.body as DashboardBody;
    expect(dashboard.netWorth).toEqual({ amount: '31000.00', currency: 'LKR', uncovered: [] });
    expect(dashboard.exchangeDifference).toEqual({
      amount: '-1000.00',
      currency: 'LKR',
      uncovered: [],
    });
    expect(dashboard.income).toEqual({ amount: '0.00', currency: 'LKR', uncovered: [] });
    expect(dashboard.expenses).toEqual({ amount: '5.00', currency: 'LKR', uncovered: [] });
    expect(dashboard.netCashFlow).toEqual({ amount: '-5.00', currency: 'LKR', uncovered: [] });
    expect(dashboard.spendingByCategory).toEqual([
      {
        categoryId: bankCharges.id,
        total: { amount: '5.00', currency: 'LKR', uncovered: [] },
      },
    ]);
    expect(dashboard.ratesUsed).toHaveLength(1);
    expect(dashboard.ratesUsed[0]).toMatchObject({
      base: 'USD',
      quote: 'LKR',
      date: '2025-01-20',
      rate: '310',
      source: 'FRANKFURTER',
    });
    expect(Object.keys(dashboard.ratesUsed[0] ?? {}).sort()).toEqual([
      'base',
      'date',
      'id',
      'quote',
      'rate',
      'source',
    ]);
    const sourceAccount = findById(dashboard.accounts, source.id);
    expect(sourceAccount.balance).toBe('0.00');
    expect(sourceAccount.reportingValue).toMatchObject({
      amount: '0.00',
      currency: 'LKR',
      rate: '1',
      source: 'SAME_CURRENCY',
    });
    const destinationAccount = findById(dashboard.accounts, destination.id);
    expect(destinationAccount.balance).toBe('100.00');
    expect(destinationAccount.reportingValue).toEqual({
      amount: '31000.00',
      currency: 'LKR',
      rate: '310',
      rateDate: '2025-01-20',
      source: 'FRANKFURTER',
    });
    expect(dashboard.recent).toHaveLength(2);
    expect(dashboard.recent[0]?.id).toBe(transfer.id);
    expect(dashboard.recent[0]?.type).toBe('TRANSFER');
    expect(dashboard.recent[1]).toMatchObject({
      type: 'OPENING_BALANCE',
      date: '2025-01-01',
    });

    const ieRes = await user.client.get(
      '/api/v1/reports/income-expense?from=2025-01-01&to=2025-01-31',
    );
    expect(ieRes.status).toBe(200);
    const ie = ieRes.body as IncomeExpenseBody;
    expect(ie.periods).toEqual([
      {
        from: '2025-01-01',
        to: '2025-01-31',
        income: { amount: '0.00', currency: 'LKR', uncovered: [] },
        expenses: { amount: '5.00', currency: 'LKR', uncovered: [] },
        netCashFlow: { amount: '-5.00', currency: 'LKR', uncovered: [] },
      },
    ]);
    // Transfers never enter income/expenses, so no FX rate row was used for flows.
    expect(ie.ratesUsed).toEqual([]);

    const catRes = await user.client.get(
      '/api/v1/reports/categories?from=2025-01-01&to=2025-01-31',
    );
    expect(catRes.status).toBe(200);
    expect((catRes.body as CategoryReportBody).items).toEqual([
      {
        categoryId: bankCharges.id,
        total: { amount: '5.00', currency: 'LKR', uncovered: [] },
      },
    ]);
    expect((catRes.body as CategoryReportBody).ratesUsed).toEqual([]);

    const balRes = await user.client.get(
      '/api/v1/reports/balance-history?from=2025-01-05&to=2025-01-31&interval=day',
    );
    expect(balRes.status).toBe(200);
    const bal = balRes.body as BalanceReportBody;
    expect(bal.points).toHaveLength(27);
    expect(bal.points[0]).toEqual({
      date: '2025-01-05',
      netWorth: { amount: '30005.00', currency: 'LKR', uncovered: [] },
      exchangeDifference: { amount: '0.00', currency: 'LKR', uncovered: [] },
    });
    // On 10 January no USD rate exists yet: the USD stock is uncovered, never invented.
    const transferDay = bal.points.find((point) => point.date === '2025-01-10');
    expect(transferDay).toEqual({
      date: '2025-01-10',
      netWorth: {
        amount: null,
        currency: 'LKR',
        uncovered: [{ currency: 'USD', amount: '100.00' }],
      },
      exchangeDifference: {
        amount: '30000.00',
        currency: 'LKR',
        uncovered: [{ currency: 'USD', amount: '-100.00' }],
      },
    });
    const monthEnd = bal.points.find((point) => point.date === '2025-01-31');
    expect(monthEnd).toEqual({
      date: '2025-01-31',
      netWorth: { amount: '31000.00', currency: 'LKR', uncovered: [] },
      exchangeDifference: { amount: '-1000.00', currency: 'LKR', uncovered: [] },
    });
    expect(bal.ratesUsed).toHaveLength(1);
    expect(bal.ratesUsed[0]).toMatchObject({
      base: 'USD',
      quote: 'LKR',
      date: '2025-01-20',
      rate: '310',
      source: 'FRANKFURTER',
    });
  });

  it('worked example 2: a manual rate recalculates report estimates while the ledger is unchanged', async () => {
    const user = await signupLedgerUser(app);
    const usdAccount = await insertAccountFixture(pools, user.userId, { currency: 'USD' });
    const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
    const purchase = await postExpense(user.client, {
      date: '2025-01-10',
      accountId: usdAccount.id,
      categoryId: category.id,
      amount: '10.00',
    });
    await insertGlobalFetchedRate('USD', 'LKR', '2025-01-08', '300');

    const beforeIe = await user.client.get(
      '/api/v1/reports/income-expense?from=2025-01-01&to=2025-02-28&interval=month',
    );
    expect(beforeIe.status).toBe(200);
    const ieBefore = beforeIe.body as IncomeExpenseBody;
    expect(ieBefore.periods[0]).toEqual({
      from: '2025-01-01',
      to: '2025-01-31',
      income: { amount: '0.00', currency: 'LKR', uncovered: [] },
      expenses: { amount: '3000.00', currency: 'LKR', uncovered: [] },
      netCashFlow: { amount: '-3000.00', currency: 'LKR', uncovered: [] },
    });
    expect(ieBefore.periods[1]).toEqual({
      from: '2025-02-01',
      to: '2025-02-28',
      income: { amount: '0.00', currency: 'LKR', uncovered: [] },
      expenses: { amount: '0.00', currency: 'LKR', uncovered: [] },
      netCashFlow: { amount: '0.00', currency: 'LKR', uncovered: [] },
    });
    expect(ieBefore.ratesUsed).toHaveLength(1);
    expect(ieBefore.ratesUsed[0]).toMatchObject({
      base: 'USD',
      quote: 'LKR',
      date: '2025-01-08',
      rate: '300',
      source: 'FRANKFURTER',
    });

    const beforeCat = await user.client.get(
      '/api/v1/reports/categories?from=2025-01-01&to=2025-01-31',
    );
    expect((beforeCat.body as CategoryReportBody).items).toEqual([
      { categoryId: category.id, total: { amount: '3000.00', currency: 'LKR', uncovered: [] } },
    ]);
    const beforeDash = await user.client.get('/api/v1/dashboard?month=2025-01-01');
    expect((beforeDash.body as DashboardBody).expenses.amount).toBe('3000.00');
    expect((beforeDash.body as DashboardBody).netWorth.amount).toBe('-3000.00');
    expect((beforeDash.body as DashboardBody).ratesUsed[0]).toMatchObject({
      date: '2025-01-08',
      rate: '300',
      source: 'FRANKFURTER',
    });

    const txBefore = await user.client.get(`/api/v1/transactions/${purchase.id}`);
    expect(txBefore.status).toBe(200);
    const postingsBefore = await postingsSnapshot(purchase.id);

    const manual = await createManualRate(user.client, {
      base: 'USD',
      quote: 'LKR',
      date: '2025-01-09',
      rate: '310',
    });
    expect(manual).toMatchObject({
      base: 'USD',
      quote: 'LKR',
      date: '2025-01-09',
      rate: '310',
      source: 'MANUAL',
    });

    const afterIe = await user.client.get(
      '/api/v1/reports/income-expense?from=2025-01-01&to=2025-02-28&interval=month',
    );
    expect(afterIe.status).toBe(200);
    const ieAfter = afterIe.body as IncomeExpenseBody;
    expect(ieAfter.periods[0]?.expenses).toEqual({
      amount: '3100.00',
      currency: 'LKR',
      uncovered: [],
    });
    expect(ieAfter.periods[0]?.netCashFlow).toEqual({
      amount: '-3100.00',
      currency: 'LKR',
      uncovered: [],
    });
    expect(ieAfter.periods[1]?.expenses).toEqual({
      amount: '0.00',
      currency: 'LKR',
      uncovered: [],
    });
    expect(ieAfter.ratesUsed).toEqual([manual]);

    const afterCat = await user.client.get(
      '/api/v1/reports/categories?from=2025-01-01&to=2025-01-31',
    );
    expect((afterCat.body as CategoryReportBody).items).toEqual([
      { categoryId: category.id, total: { amount: '3100.00', currency: 'LKR', uncovered: [] } },
    ]);
    expect((afterCat.body as CategoryReportBody).ratesUsed).toEqual([manual]);

    const afterDash = await user.client.get('/api/v1/dashboard?month=2025-01-01');
    const dashboardAfter = afterDash.body as DashboardBody;
    expect(dashboardAfter.expenses.amount).toBe('3100.00');
    expect(dashboardAfter.spendingByCategory).toEqual([
      { categoryId: category.id, total: { amount: '3100.00', currency: 'LKR', uncovered: [] } },
    ]);
    expect(dashboardAfter.netWorth).toEqual({
      amount: '-3100.00',
      currency: 'LKR',
      uncovered: [],
    });
    expect(dashboardAfter.ratesUsed).toEqual([manual]);
    expect(findById(dashboardAfter.accounts, usdAccount.id).reportingValue).toEqual({
      amount: '-3100.00',
      currency: 'LKR',
      rate: '310',
      rateDate: '2025-01-09',
      source: 'MANUAL',
    });

    const txAfter = await user.client.get(`/api/v1/transactions/${purchase.id}`);
    expect(txAfter.status).toBe(200);
    expect(txAfter.body).toEqual(txBefore.body);
    expect(await postingsSnapshot(purchase.id)).toEqual(postingsBefore);
  });

  it('presents missing rates as uncovered currencies, null when nothing converts, and keeps FX-4 display data', async () => {
    const user = await signupLedgerUser(app);
    const lkrAccount = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const usdAccount = await insertAccountFixture(pools, user.userId, { currency: 'USD' });
    const eurAccount = await insertAccountFixture(pools, user.userId, { currency: 'EUR' });
    const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
    await postExpense(user.client, {
      date: '2025-01-05',
      accountId: lkrAccount.id,
      categoryId: category.id,
      amount: '20.00',
    });
    await postExpense(user.client, {
      date: '2025-01-06',
      accountId: usdAccount.id,
      categoryId: category.id,
      amount: '10.00',
    });
    await postExpense(user.client, {
      date: '2025-01-07',
      accountId: eurAccount.id,
      categoryId: category.id,
      amount: '5.00',
    });

    const missingLookup = await user.client.get('/api/v1/rates?base=USD&quote=LKR&date=2025-01-06');
    expect(missingLookup.status).toBe(404);
    expect(errorBody(missingLookup.body).code).toBe('RATE_NOT_FOUND');

    const ieRes = await user.client.get(
      '/api/v1/reports/income-expense?from=2025-01-01&to=2025-01-31',
    );
    expect(ieRes.status).toBe(200);
    const ie = ieRes.body as IncomeExpenseBody;
    const uncovered = [
      { currency: 'EUR', amount: '5.00' },
      { currency: 'USD', amount: '10.00' },
    ];
    expect(ie.periods[0]?.income).toEqual({ amount: '0.00', currency: 'LKR', uncovered: [] });
    expect(ie.periods[0]?.expenses).toEqual({
      amount: '20.00',
      currency: 'LKR',
      uncovered,
    });
    expect(ie.periods[0]?.netCashFlow).toEqual({
      amount: '-20.00',
      currency: 'LKR',
      uncovered: [
        { currency: 'EUR', amount: '-5.00' },
        { currency: 'USD', amount: '-10.00' },
      ],
    });
    expect(ie.ratesUsed).toEqual([]);

    const catRes = await user.client.get(
      '/api/v1/reports/categories?from=2025-01-01&to=2025-01-31',
    );
    expect((catRes.body as CategoryReportBody).items).toEqual([
      {
        categoryId: category.id,
        total: { amount: '20.00', currency: 'LKR', uncovered },
      },
    ]);

    const balRes = await user.client.get(
      '/api/v1/reports/balance-history?from=2025-01-31&to=2025-01-31',
    );
    expect((balRes.body as BalanceReportBody).points).toEqual([
      {
        date: '2025-01-31',
        netWorth: {
          amount: '-20.00',
          currency: 'LKR',
          uncovered: [
            { currency: 'EUR', amount: '-5.00' },
            { currency: 'USD', amount: '-10.00' },
          ],
        },
        exchangeDifference: { amount: '0.00', currency: 'LKR', uncovered: [] },
      },
    ]);

    const dashRes = await user.client.get('/api/v1/dashboard?month=2025-01-01');
    const dashboard = dashRes.body as DashboardBody;
    expect(dashboard.expenses).toEqual({ amount: '20.00', currency: 'LKR', uncovered });
    expect(dashboard.netWorth).toEqual({
      amount: '-20.00',
      currency: 'LKR',
      uncovered: [
        { currency: 'EUR', amount: '-5.00' },
        { currency: 'USD', amount: '-10.00' },
      ],
    });
    // FX-4: per-account currency/balance stay visible and unvalued foreign accounts have null
    // reportingValue rather than a made-up total.
    const usdView = findById(dashboard.accounts, usdAccount.id);
    expect(usdView).toMatchObject({ currency: 'USD', balance: '-10.00', reportingValue: null });
    const eurView = findById(dashboard.accounts, eurAccount.id);
    expect(eurView).toMatchObject({ currency: 'EUR', balance: '-5.00', reportingValue: null });
    const lkrView = findById(dashboard.accounts, lkrAccount.id);
    expect(lkrView).toMatchObject({ currency: 'LKR', balance: '-20.00' });
    expect(lkrView.reportingValue).toMatchObject({ amount: '-20.00', currency: 'LKR' });

    // A second user with only unconvertible currency: every converted amount is null.
    const other = await signupLedgerUser(app);
    const otherUsd = await insertAccountFixture(pools, other.userId, { currency: 'USD' });
    const otherCategory = await insertCategoryFixture(pools, other.userId, { kind: 'EXPENSE' });
    await postExpense(other.client, {
      date: '2025-01-06',
      accountId: otherUsd.id,
      categoryId: otherCategory.id,
      amount: '10.00',
    });
    const onlyUsd = await other.client.get(
      '/api/v1/reports/income-expense?from=2025-01-01&to=2025-01-31',
    );
    const onlyUsdReport = onlyUsd.body as IncomeExpenseBody;
    expect(onlyUsdReport.periods[0]?.income).toEqual({
      amount: '0.00',
      currency: 'LKR',
      uncovered: [],
    });
    expect(onlyUsdReport.periods[0]?.expenses).toEqual({
      amount: null,
      currency: 'LKR',
      uncovered: [{ currency: 'USD', amount: '10.00' }],
    });
    expect(onlyUsdReport.periods[0]?.netCashFlow).toEqual({
      amount: null,
      currency: 'LKR',
      uncovered: [{ currency: 'USD', amount: '-10.00' }],
    });
    const onlyUsdCat = await other.client.get(
      '/api/v1/reports/categories?from=2025-01-01&to=2025-01-31',
    );
    expect((onlyUsdCat.body as CategoryReportBody).items).toEqual([
      {
        categoryId: otherCategory.id,
        total: { amount: null, currency: 'LKR', uncovered: [{ currency: 'USD', amount: '10.00' }] },
      },
    ]);
    const onlyUsdBal = await other.client.get(
      '/api/v1/reports/balance-history?from=2025-01-31&to=2025-01-31',
    );
    expect((onlyUsdBal.body as BalanceReportBody).points[0]?.netWorth).toEqual({
      amount: null,
      currency: 'LKR',
      uncovered: [{ currency: 'USD', amount: '-10.00' }],
    });
    const onlyUsdDash = await other.client.get('/api/v1/dashboard?month=2025-01-01');
    const onlyUsdDashboard = onlyUsdDash.body as DashboardBody;
    expect(onlyUsdDashboard.netWorth).toEqual({
      amount: null,
      currency: 'LKR',
      uncovered: [{ currency: 'USD', amount: '-10.00' }],
    });
    expect(onlyUsdDashboard.expenses).toEqual({
      amount: null,
      currency: 'LKR',
      uncovered: [{ currency: 'USD', amount: '10.00' }],
    });
    expect(findById(onlyUsdDashboard.accounts, otherUsd.id).reportingValue).toBeNull();
    expect(onlyUsdDashboard.ratesUsed).toEqual([]);
  });

  it('attributes a reversal to the original effective-date period and shows its posting date', async () => {
    const user = await signupLedgerUser(app);
    const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
    const march = await postExpense(user.client, {
      date: '2025-03-10',
      accountId: account.id,
      categoryId: category.id,
      amount: '50.00',
    });
    await postExpense(user.client, {
      date: '2025-04-05',
      accountId: account.id,
      categoryId: category.id,
      amount: '30.00',
    });

    const before = await user.client.get(
      '/api/v1/reports/income-expense?from=2025-03-01&to=2025-04-30&interval=month',
    );
    const periodsBefore = (before.body as IncomeExpenseBody).periods;
    expect(periodsBefore[0]?.expenses.amount).toBe('50.00');
    expect(periodsBefore[1]?.expenses.amount).toBe('30.00');

    const beforeIso = new Date().toISOString();
    const reverseRes = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${march.id}/reverse`,
    );
    expect(reverseRes.status).toBe(201);
    const reversal = reverseRes.body as TransactionDto;
    expect(reversal.type).toBe('REVERSAL');
    expect(reversal.date).toBe('2025-03-10');
    expect(reversal.postedAt >= beforeIso).toBe(true);
    expect(reversal.postedAt.startsWith('2025-')).toBe(false);

    const originalAfter = await user.client.get(`/api/v1/transactions/${march.id}`);
    expect((originalAfter.body as TransactionDto).reversedById).toBe(reversal.id);

    const after = await user.client.get(
      '/api/v1/reports/income-expense?from=2025-03-01&to=2025-04-30&interval=month',
    );
    expect(after.status).toBe(200);
    const afterReport = after.body as IncomeExpenseBody;
    // The reversal moves its flow back into March (not into the reversal's posting period).
    expect(afterReport.periods).toEqual([
      {
        from: '2025-03-01',
        to: '2025-03-31',
        income: { amount: '0.00', currency: 'LKR', uncovered: [] },
        expenses: { amount: '0.00', currency: 'LKR', uncovered: [] },
        netCashFlow: { amount: '0.00', currency: 'LKR', uncovered: [] },
      },
      {
        from: '2025-04-01',
        to: '2025-04-30',
        income: { amount: '0.00', currency: 'LKR', uncovered: [] },
        expenses: { amount: '30.00', currency: 'LKR', uncovered: [] },
        netCashFlow: { amount: '-30.00', currency: 'LKR', uncovered: [] },
      },
    ]);
    expect(afterReport.ratesUsed).toEqual([]);

    const catAfter = await user.client.get(
      '/api/v1/reports/categories?from=2025-03-01&to=2025-04-30',
    );
    expect((catAfter.body as CategoryReportBody).items).toEqual([
      { categoryId: category.id, total: { amount: '30.00', currency: 'LKR', uncovered: [] } },
    ]);
  });

  it('computes income, net expenses and cash flow while excluding transfers and card repayments', async () => {
    const user = await signupLedgerUser(app);
    const bank = await insertAccountFixture(pools, user.userId, {
      type: 'BANK',
      currency: 'LKR',
    });
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const card = await insertAccountFixture(pools, user.userId, {
      type: 'CARD',
      currency: 'LKR',
      creditLimit: '1000.00',
    });
    const food = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
    const salary = await insertCategoryFixture(pools, user.userId, { kind: 'INCOME' });

    await postIncome(user.client, {
      date: '2025-03-06',
      accountId: bank.id,
      categoryId: salary.id,
      amount: '1000.00',
    });
    await postExpense(user.client, {
      date: '2025-03-07',
      accountId: bank.id,
      categoryId: food.id,
      amount: '40.00',
    });
    await postRefund(user.client, {
      date: '2025-03-08',
      accountId: bank.id,
      categoryId: food.id,
      amount: '15.00',
    });
    await postTransfer(user.client, {
      date: '2025-03-09',
      sourceAccountId: bank.id,
      destinationAccountId: cash.id,
      amount: '100.00',
    });
    // Card repayment is a transfer and must not count as expense.
    await postTransfer(user.client, {
      date: '2025-03-17',
      sourceAccountId: bank.id,
      destinationAccountId: card.id,
      amount: '50.00',
    });
    await postExpense(user.client, {
      date: '2025-03-18',
      accountId: card.id,
      categoryId: food.id,
      amount: '30.00',
    });

    const ieRes = await user.client.get(
      '/api/v1/reports/income-expense?from=2025-03-05&to=2025-03-18&interval=week',
    );
    expect(ieRes.status).toBe(200);
    const ie = ieRes.body as IncomeExpenseBody;
    expect(ie.periods).toEqual([
      {
        from: '2025-03-05',
        to: '2025-03-09',
        income: { amount: '1000.00', currency: 'LKR', uncovered: [] },
        expenses: { amount: '25.00', currency: 'LKR', uncovered: [] },
        netCashFlow: { amount: '975.00', currency: 'LKR', uncovered: [] },
      },
      {
        from: '2025-03-10',
        to: '2025-03-16',
        income: { amount: '0.00', currency: 'LKR', uncovered: [] },
        expenses: { amount: '0.00', currency: 'LKR', uncovered: [] },
        netCashFlow: { amount: '0.00', currency: 'LKR', uncovered: [] },
      },
      {
        from: '2025-03-17',
        to: '2025-03-18',
        income: { amount: '0.00', currency: 'LKR', uncovered: [] },
        expenses: { amount: '30.00', currency: 'LKR', uncovered: [] },
        netCashFlow: { amount: '-30.00', currency: 'LKR', uncovered: [] },
      },
    ]);
    expect(ie.ratesUsed).toEqual([]);

    const catRes = await user.client.get(
      '/api/v1/reports/categories?from=2025-03-01&to=2025-03-31',
    );
    // Only expense categories appear; the income category (Salary) is not a spending category.
    expect((catRes.body as CategoryReportBody).items).toEqual([
      { categoryId: food.id, total: { amount: '55.00', currency: 'LKR', uncovered: [] } },
    ]);

    const dashRes = await user.client.get('/api/v1/dashboard?month=2025-03-01');
    const dashboard = dashRes.body as DashboardBody;
    expect(dashboard.income).toEqual({ amount: '1000.00', currency: 'LKR', uncovered: [] });
    expect(dashboard.expenses).toEqual({ amount: '55.00', currency: 'LKR', uncovered: [] });
    expect(dashboard.netCashFlow).toEqual({ amount: '945.00', currency: 'LKR', uncovered: [] });
    expect(dashboard.spendingByCategory).toEqual([
      { categoryId: food.id, total: { amount: '55.00', currency: 'LKR', uncovered: [] } },
    ]);
  });

  it('labels budget limitConversion and ratesUsed with the latest and effective-date rates', async () => {
    const user = await signupLedgerUser(app);
    const usdAccount = await insertAccountFixture(pools, user.userId, { currency: 'USD' });
    const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });

    await insertGlobalFetchedRate('USD', 'LKR', '2025-01-08', '300');
    await insertGlobalFetchedRate('USD', 'LKR', '2025-01-20', '310');
    const manual = await createManualRate(user.client, {
      base: 'USD',
      quote: 'LKR',
      date: '2025-01-20',
      rate: '311',
    });

    await postExpense(user.client, {
      date: '2025-01-10',
      accountId: usdAccount.id,
      categoryId: category.id,
      amount: '10.00',
    });
    await postExpense(user.client, {
      date: '2025-02-10',
      accountId: usdAccount.id,
      categoryId: category.id,
      amount: '10.00',
    });

    const lkrBudget = await createBudget(user.client, {
      month: '2025-01-01',
      categoryId: null,
      limit: '50000.00',
      currency: 'LKR',
    });
    expect(lkrBudget).toMatchObject({
      currency: 'LKR',
      limit: '50000.00',
      limitConversion: null,
      spent: '3000.00',
      percentUsed: '6',
      state: 'OK',
      uncovered: [],
    });
    expect(lkrBudget.ratesUsed).toHaveLength(1);
    expect(lkrBudget.ratesUsed[0]).toMatchObject({
      base: 'USD',
      quote: 'LKR',
      date: '2025-01-08',
      rate: '300',
      source: 'FRANKFURTER',
    });

    const usdBudget = await createBudget(user.client, {
      month: '2025-02-01',
      categoryId: null,
      limit: '100.00',
      currency: 'USD',
    });
    expect(usdBudget).toMatchObject({
      currency: 'USD',
      limit: '100.00',
      spent: '10.00',
      // Same-currency spending needs no conversion rate rows.
      ratesUsed: [],
      limitConversion: {
        amount: '31100.00',
        currency: 'LKR',
        rate: '311',
        rateDate: '2025-01-20',
        source: 'MANUAL',
      },
    });

    const eurBudget = await createBudget(user.client, {
      month: '2025-03-01',
      categoryId: null,
      limit: '100.00',
      currency: 'EUR',
    });
    expect(eurBudget).toMatchObject({
      currency: 'EUR',
      limitConversion: null,
      spent: '0.00',
      ratesUsed: [],
    });

    const listRes = await user.client.get('/api/v1/budgets?month=2025-02-01');
    expect(listRes.status).toBe(200);
    const items = (listRes.body as { items: BudgetBody[] }).items;
    expect(findById(items, usdBudget.id).limitConversion).toEqual({
      amount: '31100.00',
      currency: 'LKR',
      rate: '311',
      rateDate: '2025-01-20',
      source: 'MANUAL',
    });

    // Dashboard embeds the same budget DTOs with conversion labels.
    const dashRes = await user.client.get('/api/v1/dashboard?month=2025-01-01');
    const dashboard = dashRes.body as DashboardBody;
    expect(findById(dashboard.budgets, lkrBudget.id)).toEqual(lkrBudget);
    const febDashRes = await user.client.get('/api/v1/dashboard?month=2025-02-01');
    const febDashboard = febDashRes.body as DashboardBody;
    expect(findById(febDashboard.budgets, usdBudget.id).limitConversion).toEqual({
      amount: '31100.00',
      currency: 'LKR',
      rate: '311',
      rateDate: '2025-01-20',
      source: 'MANUAL',
    });

    // PATCH recomputes the label for the updated limit.
    const patchRes = await idempotentRequest(
      user.client,
      'PATCH',
      `/api/v1/budgets/${usdBudget.id}`,
      { body: { limit: '200.00' } },
    );
    expect(patchRes.status).toBe(200);
    const patched = patchRes.body as BudgetBody;
    expect(patched.limit).toBe('200.00');
    expect(patched.limitConversion).toEqual({
      amount: '62200.00',
      currency: 'LKR',
      rate: '311',
      rateDate: '2025-01-20',
      source: 'MANUAL',
    });

    // Removing the manual rate falls back to the latest fetched row on the same date.
    const deleteRate = await idempotentRequest(
      user.client,
      'DELETE',
      `/api/v1/rates/manual/${manual.id}`,
    );
    expect(deleteRate.status).toBe(204);
    const afterDelete = await user.client.get('/api/v1/budgets?month=2025-02-01');
    const afterItems = (afterDelete.body as { items: BudgetBody[] }).items;
    expect(findById(afterItems, usdBudget.id).limitConversion).toEqual({
      amount: '62000.00',
      currency: 'LKR',
      rate: '310',
      rateDate: '2025-01-20',
      source: 'FRANKFURTER',
    });
  });

  it('defaults the dashboard to the current month and returns the 10 newest transactions by effective date', async () => {
    const user = await signupLedgerUser(app);
    const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
    const month = currentMonth('UTC');
    const today = localToday('UTC');

    const postedIds: string[] = [];
    for (let day = 1; day <= 11; day += 1) {
      const date = `${month.slice(0, 8)}${String(day).padStart(2, '0')}`;
      expect(date <= today).toBe(true);
      const posted = await postExpense(user.client, {
        date,
        accountId: account.id,
        categoryId: category.id,
        amount: '1.00',
      });
      postedIds.push(posted.id);
    }
    const budget = await createBudget(user.client, {
      month,
      categoryId: null,
      limit: '1000.00',
    });

    const dashRes = await user.client.get('/api/v1/dashboard');
    expect(dashRes.status).toBe(200);
    const dashboard = dashRes.body as DashboardBody;
    expect(dashboard.budgets).toEqual([budget]);
    expect(dashboard.recent).toHaveLength(10);
    expect(dashboard.recent.map((item) => item.date)).toEqual([
      `${month.slice(0, 8)}11`,
      `${month.slice(0, 8)}10`,
      `${month.slice(0, 8)}09`,
      `${month.slice(0, 8)}08`,
      `${month.slice(0, 8)}07`,
      `${month.slice(0, 8)}06`,
      `${month.slice(0, 8)}05`,
      `${month.slice(0, 8)}04`,
      `${month.slice(0, 8)}03`,
      `${month.slice(0, 8)}02`,
    ]);
    expect(dashboard.recent.some((item) => item.id === postedIds[0])).toBe(false);
    expect(dashboard.expenses).toEqual({ amount: '11.00', currency: 'LKR', uncovered: [] });

    const explicit = await user.client.get(`/api/v1/dashboard?month=${month}`);
    expect(explicit.status).toBe(200);
    expect((explicit.body as DashboardBody).recent.map((item) => item.id)).toEqual(
      dashboard.recent.map((item) => item.id),
    );
  });

  it("isolates dashboard, reports and export across tenants", async () => {
    const alice = await signupLedgerUser(app);
    const aliceAccount = await insertAccountFixture(pools, alice.userId, {
      currency: 'LKR',
      name: 'Alice Secret Account',
    });
    const aliceCategory = await insertCategoryFixture(pools, alice.userId, {
      kind: 'EXPENSE',
      name: 'Alice Secret Category',
    });
    const aliceExpense = await postExpense(alice.client, {
      date: '2025-02-10',
      accountId: aliceAccount.id,
      categoryId: aliceCategory.id,
      amount: '12.50',
    });
    const aliceBudget = await createBudget(alice.client, {
      month: '2025-02-01',
      categoryId: null,
      limit: '100.00',
    });

    const bob = await signupLedgerUser(app);

    const dashboardRes = await bob.client.get('/api/v1/dashboard?month=2025-02-01');
    expect(dashboardRes.status).toBe(200);
    const bobDashboard = dashboardRes.body as DashboardBody;
    const zero = { amount: '0.00', currency: 'LKR', uncovered: [] };
    expect(bobDashboard.accounts).toEqual([]);
    expect(bobDashboard.netWorth).toEqual(zero);
    expect(bobDashboard.exchangeDifference).toEqual(zero);
    expect(bobDashboard.income).toEqual(zero);
    expect(bobDashboard.expenses).toEqual(zero);
    expect(bobDashboard.netCashFlow).toEqual(zero);
    expect(bobDashboard.spendingByCategory).toEqual([]);
    expect(bobDashboard.recent).toEqual([]);
    expect(bobDashboard.budgets).toEqual([]);
    expect(bobDashboard.ratesUsed).toEqual([]);
    const dashboardText = JSON.stringify(bobDashboard);
    for (const forbidden of [
      alice.userId,
      aliceAccount.id,
      aliceCategory.id,
      aliceExpense.id,
      aliceBudget.id,
      'Alice Secret',
    ]) {
      expect(dashboardText).not.toContain(forbidden);
    }

    const incomeExpenseRes = await bob.client.get(
      '/api/v1/reports/income-expense?from=2025-02-01&to=2025-02-28&interval=month',
    );
    expect(incomeExpenseRes.status).toBe(200);
    const incomeExpense = incomeExpenseRes.body as IncomeExpenseBody;
    expect(incomeExpense.periods).toHaveLength(1);
    expect(incomeExpense.periods[0]).toMatchObject({
      from: '2025-02-01',
      to: '2025-02-28',
      income: zero,
      expenses: zero,
      netCashFlow: zero,
    });
    expect(incomeExpense.ratesUsed).toEqual([]);

    const categoriesRes = await bob.client.get(
      '/api/v1/reports/categories?from=2025-02-01&to=2025-02-28',
    );
    expect(categoriesRes.status).toBe(200);
    expect(categoriesRes.body).toEqual({ items: [], ratesUsed: [] });

    const balanceRes = await bob.client.get(
      '/api/v1/reports/balance-history?from=2025-02-01&to=2025-02-28&interval=month',
    );
    expect(balanceRes.status).toBe(200);
    const balance = balanceRes.body as BalanceReportBody;
    for (const point of balance.points) {
      expect(point.netWorth).toEqual(zero);
      expect(point.exchangeDifference).toEqual(zero);
    }
    expect(balance.ratesUsed).toEqual([]);
    const reportsText = JSON.stringify([incomeExpenseRes.body, categoriesRes.body, balanceRes.body]);
    for (const forbidden of [alice.userId, aliceAccount.id, aliceCategory.id, aliceExpense.id]) {
      expect(reportsText).not.toContain(forbidden);
    }

    const exportRes = await bob.client.post('/api/v1/profile/export', { format: 'json' });
    expect(exportRes.status).toBe(200);
    const exportText = JSON.stringify(exportRes.body);
    for (const forbidden of [
      alice.userId,
      aliceAccount.id,
      aliceCategory.id,
      aliceExpense.id,
      aliceBudget.id,
      'Alice Secret',
    ]) {
      expect(exportText).not.toContain(forbidden);
    }

    // Sanity check: the seeded tenant still sees its own data.
    const aliceDashboardRes = await alice.client.get('/api/v1/dashboard?month=2025-02-01');
    expect(aliceDashboardRes.status).toBe(200);
    const aliceDashboard = aliceDashboardRes.body as DashboardBody;
    expect(aliceDashboard.expenses).toEqual({ amount: '12.50', currency: 'LKR', uncovered: [] });
    expect(aliceDashboard.accounts).toHaveLength(1);
  });
});
