import { jest } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { QueryResultRow } from 'pg';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { installPlatformKernel } from '../../src/common/index.js';
import { AppConfig, type ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { BudgetsModule } from '../../src/ledger/budgets/budgets.module.js';
import { RatesModule } from '../../src/ledger/rates/rates.module.js';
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

// PRD section 10 (FX-1..FX-9, historical valuation policy, worked examples 1-3) and BUD-3
// warning-state boundaries, exercised through the real HTTP API with PostgreSQL 16.
// Global fetched rates (user_id IS NULL) are seeded directly as the owner connection (the same
// fixture pattern as ledger-budgets-rates.integration.spec.ts); manual rates always go through
// POST /rates/manual. The existing ledger-budgets-rates integration spec covers manual-rate CRUD,
// validation, per-user RLS isolation, rate-limit 429s and idempotency; those are not re-covered
// here. Rate-privacy isolation and manual-rate validation are therefore only cited, not duplicated.

interface FxPolicyTestApp {
  app: INestApplication;
  server: Server;
  config: ApiConfig;
  close: () => Promise<void>;
}

async function createFxPolicyTestApp(
  config: ApiConfig = integrationApiConfig(),
): Promise<FxPolicyTestApp> {
  prepareDatabaseEnv();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, BudgetsModule, RatesModule],
  })
    .overrideProvider(AppConfig)
    .useValue({ get: () => config })
    .compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  installPlatformKernel(app, { appOrigin: config.appOrigin });
  await app.init();
  const server = app.getHttpServer() as Server;
  return {
    app,
    server,
    config,
    close: async () => {
      await app.close();
    },
  };
}

interface BudgetBody {
  id: string;
  month: string;
  categoryId: string | null;
  limit: string;
  currency: string;
  limitConversion: {
    amount: string;
    currency: string;
    rate: string;
    rateDate: string;
    source: string;
  } | null;
  spent: string;
  percentUsed: string;
  state: 'OK' | 'NEAR' | 'OVER';
  uncovered: Array<{ currency: string; amount: string }>;
  ratesUsed: RateBody[];
}

interface RateBody {
  id: string;
  base: string;
  quote: string;
  date: string;
  rate: string;
  source: string;
}

interface AccountBody {
  id: string;
  currency: string;
  balance: string;
  reportingValue: {
    amount: string;
    currency: string;
    rate: string;
    rateDate: string;
    source: string;
  } | null;
}

interface PostingRow {
  amount: string;
  currency: string;
  kind: string;
  account_id: string | null;
  category_id: string | null;
  system_code: string | null;
}

interface TransactionRow {
  id: string;
  type: string;
  status: string;
  effective_date: string;
  posted_at: Date | null;
  payee: string | null;
  notes: string | null;
  fx_rate: string | null;
  fx_rate_date: string | null;
  fx_rate_source: string | null;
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

async function postingsFor(transactionId: string): Promise<PostingRow[]> {
  return ownerQuery<PostingRow>(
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

async function transactionRow(transactionId: string): Promise<TransactionRow | undefined> {
  const rows = await ownerQuery<TransactionRow>(
    `SELECT id::text AS id, type, status, effective_date::text AS effective_date, posted_at,
            payee, notes, fx_rate::text AS fx_rate,
            fx_rate_date::text AS fx_rate_date, fx_rate_source
       FROM transactions WHERE id = $1::uuid`,
    [transactionId],
  );
  return rows[0];
}

async function clearingBalancesFor(
  userId: string,
): Promise<Array<{ currency: string; system_code: string; balance: string }>> {
  return ownerQuery(
    `SELECT l.currency::text AS currency, l.system_code,
            round(SUM(p.amount), 2)::text AS balance
       FROM ledger_accounts l
       JOIN postings p ON p.ledger_account_id = l.id AND p.user_id = l.user_id
      WHERE l.user_id = $1::uuid AND l.kind = 'SYSTEM' AND l.system_code = 'FX_CLEARING'
      GROUP BY l.currency, l.system_code
      ORDER BY l.currency`,
    [userId],
  );
}

async function ownerBudgetRows(
  userId: string,
): Promise<Array<{ id: string; limit_amount: string; currency: string }>> {
  return ownerQuery(
    `SELECT id::text AS id, limit_amount::text AS limit_amount, currency::text AS currency
       FROM budgets WHERE user_id = $1::uuid ORDER BY id`,
    [userId],
  );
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

function createBudget(client: LedgerClient, body: Record<string, unknown>): request.Test {
  return idempotentRequest(client, 'POST', '/api/v1/budgets', { body });
}

function createManualRate(client: LedgerClient, body: Record<string, unknown>): request.Test {
  return idempotentRequest(client, 'POST', '/api/v1/rates/manual', { body });
}

function createTransaction(client: LedgerClient, body: unknown): request.Test {
  return idempotentRequest(client, 'POST', '/api/v1/transactions', { body });
}

async function postExpense(
  client: LedgerClient,
  input: { date: string; accountId: string; categoryId: string; amount: string },
): Promise<TransactionDto> {
  const response = await createTransaction(client, {
    type: 'EXPENSE',
    date: input.date,
    accountId: input.accountId,
    amount: input.amount,
    categories: [{ categoryId: input.categoryId, amount: input.amount }],
  });
  expect(response.status).toBe(201);
  return response.body as TransactionDto;
}

async function postRefund(
  client: LedgerClient,
  input: { date: string; accountId: string; categoryId: string; amount: string },
): Promise<TransactionDto> {
  const response = await createTransaction(client, {
    type: 'REFUND',
    date: input.date,
    accountId: input.accountId,
    amount: input.amount,
    categories: [{ categoryId: input.categoryId, amount: input.amount }],
  });
  expect(response.status).toBe(201);
  return response.body as TransactionDto;
}

function findAccount(items: readonly AccountBody[], id: string): AccountBody {
  const account = items.find((item) => item.id === id);
  if (account === undefined) throw new Error(`account not found: ${id}`);
  return account;
}

function errorCode(body: unknown): string {
  return (body as { error: { code: string } }).error.code;
}

describe('PRD section 10 FX policy (PostgreSQL 16)', () => {
  let app: FxPolicyTestApp;
  let pools: DatabasePools;

  beforeAll(async () => {
    app = await createFxPolicyTestApp();
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  describe('worked example 1: cross-currency transfer (FX-1, FX-5, FX-9)', () => {
    it('posts LKR 30,005 with LKR 5 fee as USD 100, stores 0.0033333333, and values USD later at 310', async () => {
      const user = await signupLedgerUser(app);
      const source = await insertAccountFixture(pools, user.userId, {
        type: 'BANK',
        currency: 'LKR',
        withdrawalFee: '0',
      });
      const destination = await insertAccountFixture(pools, user.userId, {
        type: 'BANK',
        currency: 'USD',
        withdrawalFee: '0',
      });
      const bankCharges = await findBuiltinCategoryFixture(
        pools,
        user.userId,
        'expense_bank_charges',
      );
      const date = '2025-01-10';

      const response = await createTransaction(user.client, {
        type: 'TRANSFER',
        date,
        sourceAccountId: source.id,
        destinationAccountId: destination.id,
        amountSent: '30005.00',
        amountReceived: '100.00',
        fee: '5.00',
        payee: 'Bank',
        notes: 'Worked example 1',
      });
      expect(response.status).toBe(201);
      const body = response.body as TransactionDto;
      // 100 / (30,005 - 5) = 100 / 30,000 = 0.0033333333 rounded half-up to 10 dp.
      expect(body.fx).toEqual({
        rate: '0.0033333333',
        rateDate: date,
        source: 'MANUAL',
      });
      expect(body.postings).toEqual([
        { amount: '-30005.00', currency: 'LKR', accountId: source.id },
        { amount: '5.00', currency: 'LKR', categoryId: bankCharges.id },
        { amount: '30000.00', currency: 'LKR', system: 'FX_CLEARING' },
        { amount: '-100.00', currency: 'USD', system: 'FX_CLEARING' },
        { amount: '100.00', currency: 'USD', accountId: destination.id },
      ]);

      const postings = await postingsFor(body.id);
      expect(postings).toEqual([
        {
          amount: '-30005.00',
          currency: 'LKR',
          kind: 'ACCOUNT',
          account_id: source.id,
          category_id: null,
          system_code: null,
        },
        {
          amount: '5.00',
          currency: 'LKR',
          kind: 'CATEGORY',
          account_id: null,
          category_id: bankCharges.id,
          system_code: null,
        },
        {
          amount: '30000.00',
          currency: 'LKR',
          kind: 'SYSTEM',
          account_id: null,
          category_id: null,
          system_code: 'FX_CLEARING',
        },
        {
          amount: '-100.00',
          currency: 'USD',
          kind: 'SYSTEM',
          account_id: null,
          category_id: null,
          system_code: 'FX_CLEARING',
        },
        {
          amount: '100.00',
          currency: 'USD',
          kind: 'ACCOUNT',
          account_id: destination.id,
          category_id: null,
          system_code: null,
        },
      ]);

      const transaction = await transactionRow(body.id);
      expect(transaction).toMatchObject({
        id: body.id,
        type: 'TRANSFER',
        status: 'POSTED',
        effective_date: date,
        fx_rate: '0.0033333333',
        fx_rate_date: date,
        fx_rate_source: 'MANUAL',
      });

      // Clearing ledger balances by currency: +30,000 LKR and -100 USD (correct signs).
      // The reporting-currency exchange difference (-LKR 1,000 at 310) is a dashboard/report
      // line owned by M5; today only these per-currency clearing balances exist.
      expect(await clearingBalancesFor(user.userId)).toEqual([
        { currency: 'LKR', system_code: 'FX_CLEARING', balance: '30000.00' },
        { currency: 'USD', system_code: 'FX_CLEARING', balance: '-100.00' },
      ]);

      // FX-9: later provider rates do not recompute the posted transfer or its stored rate.
      const txBefore = await transactionRow(body.id);
      const postingsBefore = await postingsFor(body.id);
      await insertGlobalFetchedRate('USD', 'LKR', '2025-01-20', '310');
      await insertGlobalFetchedRate('LKR', 'USD', '2025-01-25', '0.004');
      const laterRate = await user.client.get(
        '/api/v1/rates?base=LKR&quote=USD&date=2025-01-26',
      );
      expect(laterRate.status).toBe(200);
      expect(laterRate.body as RateBody).toMatchObject({
        date: '2025-01-25',
        rate: '0.004',
        source: 'FRANKFURTER',
      });
      const fetched = await user.client.get(`/api/v1/transactions/${body.id}`);
      expect(fetched.status).toBe(200);
      expect((fetched.body as TransactionDto).fx).toEqual({
        rate: '0.0033333333',
        rateDate: date,
        source: 'MANUAL',
      });
      expect(await transactionRow(body.id)).toEqual(txBefore);
      expect(await postingsFor(body.id)).toEqual(postingsBefore);

      // Display side available today: GET /accounts values the USD 100 balance at LKR 310.
      const accountsRes = await user.client.get('/api/v1/accounts');
      expect(accountsRes.status).toBe(200);
      const accounts = (accountsRes.body as { items: AccountBody[] }).items;
      const usdView = findAccount(accounts, destination.id);
      expect(usdView).toMatchObject({
        balance: '100.00',
        currency: 'USD',
        reportingValue: {
          amount: '31000.00',
          currency: 'LKR',
          rate: '310',
          rateDate: '2025-01-20',
          source: 'FRANKFURTER',
        },
      });
      const lkrView = findAccount(accounts, source.id);
      expect(lkrView).toMatchObject({
        balance: '-30005.00',
        currency: 'LKR',
        reportingValue: {
          amount: '-30005.00',
          currency: 'LKR',
          rate: '1',
          source: 'SAME_CURRENCY',
        },
      });
    });
  });

  describe('worked example 2: missing date (FX-3, FX-7 derived recalculation)', () => {
    it('uses the 8 January rate for a 10 January purchase and recalculates at a 9 January MANUAL rate without changing the ledger', async () => {
      const user = await signupLedgerUser(app);
      const usdAccount = await insertAccountFixture(pools, user.userId, { currency: 'USD' });
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
      const purchase = await postExpense(user.client, {
        date: '2025-01-10',
        accountId: usdAccount.id,
        categoryId: category.id,
        amount: '10.00',
      });
      expect(purchase.type).toBe('EXPENSE');

      // Only published (global fetched) rate on or before 10 January is 8 January.
      await insertGlobalFetchedRate('USD', 'LKR', '2025-01-08', '300');

      const budgetRes = await createBudget(user.client, {
        month: '2025-01-01',
        categoryId: null,
        limit: '4000.00',
      });
      expect(budgetRes.status).toBe(201);
      expect(budgetRes.body as BudgetBody).toMatchObject({
        month: '2025-01-01',
        limit: '4000.00',
        currency: 'LKR',
        limitConversion: null,
        spent: '3000.00',
        percentUsed: '75',
        state: 'OK',
        uncovered: [],
      });
      const initialBudget = budgetRes.body as BudgetBody;
      expect(initialBudget.ratesUsed).toHaveLength(1);
      expect(initialBudget.ratesUsed[0]).toMatchObject({
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-08',
        rate: '300',
        source: 'FRANKFURTER',
      });
      expect(initialBudget.ratesUsed[0]?.id).toMatch(/^[1-9][0-9]*$/);

      const publishedLookup = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2025-01-10',
      );
      expect(publishedLookup.status).toBe(200);
      expect(publishedLookup.body as RateBody).toMatchObject({
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-08',
        rate: '300',
        source: 'FRANKFURTER',
      });

      const txBefore = await transactionRow(purchase.id);
      const postingsBefore = await postingsFor(purchase.id);
      const apiBefore = await user.client.get(`/api/v1/transactions/${purchase.id}`);
      expect(apiBefore.status).toBe(200);
      const apiBodyBefore = apiBefore.body;

      // User adds a manual rate for 9 January through the real API.
      const manualRes = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-09',
        rate: '310',
      });
      expect(manualRes.status).toBe(201);
      expect(manualRes.body as RateBody).toMatchObject({
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-09',
        rate: '310',
        source: 'MANUAL',
      });

      const manualLookup = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2025-01-10',
      );
      expect(manualLookup.status).toBe(200);
      expect(manualLookup.body as RateBody).toMatchObject({
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-09',
        rate: '310',
        source: 'MANUAL',
      });

      // Derived recalculation: the same purchase now converts at 9 January 310.
      const listRes = await user.client.get('/api/v1/budgets?month=2025-01-01');
      expect(listRes.status).toBe(200);
      const items = (listRes.body as { items: BudgetBody[] }).items;
      expect(items[0]).toMatchObject({
        month: '2025-01-01',
        limit: '4000.00',
        currency: 'LKR',
        limitConversion: null,
        spent: '3100.00',
        percentUsed: '77.5',
        state: 'OK',
        uncovered: [],
      });
      const refreshedBudget = items[0];
      if (refreshedBudget === undefined) throw new Error('expected January budget');
      expect(refreshedBudget.ratesUsed).toHaveLength(1);
      expect(refreshedBudget.ratesUsed[0]).toMatchObject({
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-09',
        rate: '310',
        source: 'MANUAL',
      });

      // The ledger transaction, its postings and its API DTO are unchanged.
      expect(await transactionRow(purchase.id)).toEqual(txBefore);
      expect(await postingsFor(purchase.id)).toEqual(postingsBefore);
      const apiAfter = await user.client.get(`/api/v1/transactions/${purchase.id}`);
      expect(apiAfter.status).toBe(200);
      expect(apiAfter.body).toEqual(apiBodyBefore);

      // Note: the "January report uses 8 January" / "February recalculation uses 9 January"
      // report surface is M5; this suite proves the same effective-date lookup and derived
      // recalculation on the existing budget surface.
    });
  });

  describe('worked example 3: budget currency (FX-7, FX-3, FX-4)', () => {
    it('converts USD at the effective-date rate, sums unrounded and rounds only the final result', async () => {
      const user = await signupLedgerUser(app);
      const usdAccount = await insertAccountFixture(pools, user.userId, { currency: 'USD' });
      const lkrAccount = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });

      await insertGlobalFetchedRate('USD', 'LKR', '2025-03-01', '3.3345');
      // A later rate must not apply to earlier effective dates.
      await insertGlobalFetchedRate('USD', 'LKR', '2025-03-20', '9.999');

      // Each USD 10 converts to 33.345 LKR unrounded. Rounding each item half-up first gives
      // 33.35 + 33.35 + 16.67 = 83.37; the exact unrounded sum is 83.36.
      await postExpense(user.client, {
        date: '2025-03-10',
        accountId: usdAccount.id,
        categoryId: category.id,
        amount: '10.00',
      });
      await postExpense(user.client, {
        date: '2025-03-11',
        accountId: usdAccount.id,
        categoryId: category.id,
        amount: '10.00',
      });
      await postExpense(user.client, {
        date: '2025-03-12',
        accountId: lkrAccount.id,
        categoryId: category.id,
        amount: '16.67',
      });

      const budgetRes = await createBudget(user.client, {
        month: '2025-03-01',
        categoryId: null,
        limit: '50000.00',
        currency: 'LKR',
      });
      expect(budgetRes.status).toBe(201);
      expect(budgetRes.body as BudgetBody).toMatchObject({
        month: '2025-03-01',
        categoryId: null,
        limit: '50000.00',
        currency: 'LKR',
        spent: '83.36',
        // 83.36 * 100 / 50000 = 0.16672 -> half-up to 2 dp = 0.17.
        percentUsed: '0.17',
        state: 'OK',
        uncovered: [],
      });
      // Existing ledger-budgets-rates spec also covers the 3.335 intermediate-rounding case
      // (3.34 + 3.34 = 6.68 vs 6.67) and the 86.12% display rounding; not duplicated here.
    });

    it('shows partial LKR progress with USD 10 uncovered and a null account valuation when no rate exists', async () => {
      const user = await signupLedgerUser(app);
      const lkrAccount = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const usdAccount = await insertAccountFixture(pools, user.userId, { currency: 'USD' });
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });

      await postExpense(user.client, {
        date: '2025-04-05',
        accountId: lkrAccount.id,
        categoryId: category.id,
        amount: '20.00',
      });
      await postExpense(user.client, {
        date: '2025-04-06',
        accountId: usdAccount.id,
        categoryId: category.id,
        amount: '10.00',
      });

      const missingRate = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2025-04-06',
      );
      expect(missingRate.status).toBe(404);
      expect(errorCode(missingRate.body)).toBe('RATE_NOT_FOUND');

      const budgetRes = await createBudget(user.client, {
        month: '2025-04-01',
        categoryId: null,
        limit: '100.00',
        currency: 'LKR',
      });
      expect(budgetRes.status).toBe(201);
      expect(budgetRes.body as BudgetBody).toMatchObject({
        limit: '100.00',
        currency: 'LKR',
        spent: '20.00',
        percentUsed: '20',
        state: 'OK',
        uncovered: [{ currency: 'USD', amount: '10.00' }],
      });

      // FX-4: with no rate ever saved, the foreign-currency account has no reporting valuation.
      const accountsRes = await user.client.get('/api/v1/accounts');
      expect(accountsRes.status).toBe(200);
      const accounts = (accountsRes.body as { items: AccountBody[] }).items;
      expect(findAccount(accounts, usdAccount.id)).toMatchObject({
        balance: '-10.00',
        currency: 'USD',
        reportingValue: null,
      });
      expect(findAccount(accounts, lkrAccount.id).reportingValue).toMatchObject({
        amount: '-20.00',
        currency: 'LKR',
        rate: '1',
        source: 'SAME_CURRENCY',
      });

      // Existing ledger-budgets-rates spec covers recalculation after a manual EUR->LKR rate
      // (uncovered 5 EUR -> spent 1020.00); not duplicated here.
    });
  });

  describe('warning state boundary matrix (BUD-3)', () => {
    it('computes OK/NEAR/OVER, percentUsed and negative net spend at exact boundaries', async () => {
      const user = await signupLedgerUser(app);
      const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });

      const cases: ReadonlyArray<{
        month: string;
        expense: string;
        refund?: string;
        limit: string;
        spent: string;
        percentUsed: string;
        state: 'OK' | 'NEAR' | 'OVER';
      }> = [
        {
          month: '2025-02-01',
          expense: '79.99',
          limit: '100.00',
          spent: '79.99',
          percentUsed: '79.99',
          state: 'OK',
        },
        {
          month: '2025-03-01',
          expense: '80.00',
          limit: '100.00',
          spent: '80.00',
          percentUsed: '80',
          state: 'NEAR',
        },
        {
          month: '2025-04-01',
          expense: '99.99',
          limit: '100.00',
          spent: '99.99',
          percentUsed: '99.99',
          state: 'NEAR',
        },
        {
          // Exactly at the limit is OVER (ratio >= 1), per BUD-3.
          month: '2025-05-01',
          expense: '100.00',
          limit: '100.00',
          spent: '100.00',
          percentUsed: '100',
          state: 'OVER',
        },
        {
          month: '2025-06-01',
          expense: '100.01',
          limit: '100.00',
          spent: '100.01',
          percentUsed: '100.01',
          state: 'OVER',
        },
        {
          month: '2025-07-01',
          expense: '86.12',
          limit: '100.00',
          spent: '86.12',
          percentUsed: '86.12',
          state: 'NEAR',
        },
        {
          // 33.33 * 100 / 40 = 83.325 -> half-up percentUsed 83.33.
          month: '2025-08-01',
          expense: '33.33',
          limit: '40.00',
          spent: '33.33',
          percentUsed: '83.33',
          state: 'NEAR',
        },
        {
          // Negative net spending (refund exceeds purchase) stays signed and shows 0% OK.
          month: '2025-09-01',
          expense: '10.00',
          refund: '30.00',
          limit: '100.00',
          spent: '-20.00',
          percentUsed: '0',
          state: 'OK',
        },
      ];

      for (const testCase of cases) {
        const monthPrefix = testCase.month.slice(0, 8);
        await postExpense(user.client, {
          date: `${monthPrefix}15`,
          accountId: account.id,
          categoryId: category.id,
          amount: testCase.expense,
        });
        if (testCase.refund !== undefined) {
          await postRefund(user.client, {
            date: `${monthPrefix}16`,
            accountId: account.id,
            categoryId: category.id,
            amount: testCase.refund,
          });
        }
        const budgetRes = await createBudget(user.client, {
          month: testCase.month,
          categoryId: null,
          limit: testCase.limit,
        });
        expect(budgetRes.status).toBe(201);
        expect(budgetRes.body as BudgetBody).toMatchObject({
          month: testCase.month,
          limit: testCase.limit,
          currency: 'LKR',
          spent: testCase.spent,
          percentUsed: testCase.percentUsed,
          state: testCase.state,
          uncovered: [],
        });
      }
    });
  });

  describe('FX-8 reporting-currency change', () => {
    it('keeps existing budgets in LKR after PATCH /settings and still converts them using rates', async () => {
      const user = await signupLedgerUser(app);
      const lkrAccount = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const usdAccount = await insertAccountFixture(pools, user.userId, { currency: 'USD' });
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });

      // November USD spend: the manual rate dated 1 December is later than this purchase and
      // must not be used, so USD 10 stays uncovered.
      await postExpense(user.client, {
        date: '2025-11-10',
        accountId: usdAccount.id,
        categoryId: category.id,
        amount: '10.00',
      });
      // December spend converts at the manual USD->LKR 300 rate dated 1 December.
      await postExpense(user.client, {
        date: '2025-12-10',
        accountId: lkrAccount.id,
        categoryId: category.id,
        amount: '20.00',
      });
      await postExpense(user.client, {
        date: '2025-12-11',
        accountId: usdAccount.id,
        categoryId: category.id,
        amount: '10.00',
      });

      const manualRes = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2025-12-01',
        rate: '300',
      });
      expect(manualRes.status).toBe(201);

      const novBudgetRes = await createBudget(user.client, {
        month: '2025-11-01',
        categoryId: null,
        limit: '50000.00',
      });
      const decBudgetRes = await createBudget(user.client, {
        month: '2025-12-01',
        categoryId: null,
        limit: '50000.00',
      });
      expect(novBudgetRes.status).toBe(201);
      expect(decBudgetRes.status).toBe(201);
      expect(novBudgetRes.body as BudgetBody).toMatchObject({
        month: '2025-11-01',
        limit: '50000.00',
        currency: 'LKR',
        spent: '0.00',
        percentUsed: '0',
        state: 'OK',
        uncovered: [{ currency: 'USD', amount: '10.00' }],
      });
      expect(decBudgetRes.body as BudgetBody).toMatchObject({
        month: '2025-12-01',
        limit: '50000.00',
        currency: 'LKR',
        spent: '3020.00',
        // 3020 * 100 / 50000 = 6.04.
        percentUsed: '6.04',
        state: 'OK',
        uncovered: [],
      });
      const decBudgetId = (decBudgetRes.body as BudgetBody).id;

      const budgetsBefore = await ownerBudgetRows(user.userId);
      expect(budgetsBefore).toHaveLength(2);

      const patchRes = await user.client.patch('/api/v1/settings', {
        reportingCurrency: 'USD',
      });
      expect(patchRes.status).toBe(200);
      expect((patchRes.body as { reportingCurrency: string }).reportingCurrency).toBe('USD');
      const settingsRes = await user.client.get('/api/v1/settings');
      expect(settingsRes.status).toBe(200);
      expect((settingsRes.body as { reportingCurrency: string }).reportingCurrency).toBe('USD');

      // Budget rows keep their LKR currency and numeric limit.
      expect(await ownerBudgetRows(user.userId)).toEqual(budgetsBefore);

      const decListRes = await user.client.get('/api/v1/budgets?month=2025-12-01');
      expect(decListRes.status).toBe(200);
      const decItem = (decListRes.body as { items: BudgetBody[] }).items[0];
      expect(decItem).toBeDefined();
      if (decItem === undefined) throw new Error('expected December budget');
      expect(decItem.id).toBe(decBudgetId);
      expect(decItem).toMatchObject({
        month: '2025-12-01',
        limit: '50000.00',
        currency: 'LKR',
        // Still converted to the budget's LKR currency (20 + 10*300), not reporting USD.
        spent: '3020.00',
        percentUsed: '6.04',
        state: 'OK',
        uncovered: [],
      });
      // M5 amendment pins the Budget key set: FX-7 ratesUsed and FX-8 limitConversion labels.
      expect(Object.keys(decItem).sort()).toEqual([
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
      // Budget currency (LKR) differs from reporting currency (USD) but only USD->LKR exists,
      // and inverse pairs are never used, so no conversion label is invented.
      expect(decItem.limitConversion).toBeNull();
      expect(decItem.ratesUsed).toHaveLength(1);
      expect(decItem.ratesUsed[0]).toMatchObject({
        base: 'USD',
        quote: 'LKR',
        date: '2025-12-01',
        rate: '300',
        source: 'MANUAL',
      });

      const novListRes = await user.client.get('/api/v1/budgets?month=2025-11-01');
      expect(novListRes.status).toBe(200);
      expect((novListRes.body as { items: BudgetBody[] }).items[0]).toMatchObject({
        month: '2025-11-01',
        limit: '50000.00',
        currency: 'LKR',
        spent: '0.00',
        percentUsed: '0',
        state: 'OK',
        uncovered: [{ currency: 'USD', amount: '10.00' }],
      });

      // A budget created after the change defaults to the new reporting currency (USD).
      const newBudgetRes = await createBudget(user.client, {
        month: '2025-10-01',
        categoryId: null,
        limit: '100.00',
      });
      expect(newBudgetRes.status).toBe(201);
      expect(newBudgetRes.body as BudgetBody).toMatchObject({
        month: '2025-10-01',
        limit: '100.00',
        currency: 'USD',
        limitConversion: null,
        spent: '0.00',
        state: 'OK',
        ratesUsed: [],
      });
    });
  });

  describe('rate lookup rules (FX-3, FX-4)', () => {
    it('returns the most recent fetched rate on or before the date, manual wins a same-date tie, and inverse pairs are never used', async () => {
      const user = await signupLedgerUser(app);
      await insertGlobalFetchedRate('USD', 'LKR', '2025-01-08', '300');

      const fetched = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2025-01-09',
      );
      expect(fetched.status).toBe(200);
      const fetchedBody = fetched.body as RateBody;
      expect(fetchedBody).toMatchObject({
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-08',
        rate: '300',
        source: 'FRANKFURTER',
      });
      expect(fetchedBody.id).toMatch(/^[0-9]+$/);

      // Never a later date.
      const beforeFirst = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2025-01-07',
      );
      expect(beforeFirst.status).toBe(404);
      expect(errorCode(beforeFirst.body)).toBe('RATE_NOT_FOUND');

      // No inverse-pair fallback: USD->LKR exists but LKR->USD does not.
      const inverse = await user.client.get('/api/v1/rates?base=LKR&quote=USD&date=2025-01-09');
      expect(inverse.status).toBe(404);
      expect(errorCode(inverse.body)).toBe('RATE_NOT_FOUND');

      // Manual rate wins a same-date tie against a global fetched rate.
      const manualRes = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2025-01-08',
        rate: '311',
      });
      expect(manualRes.status).toBe(201);
      const tie = await user.client.get('/api/v1/rates?base=USD&quote=LKR&date=2025-01-08');
      expect(tie.status).toBe(200);
      expect(tie.body as RateBody).toMatchObject({
        date: '2025-01-08',
        rate: '311',
        source: 'MANUAL',
      });

      // A later global rate applies on dates on or after its own date, never before it.
      await insertGlobalFetchedRate('USD', 'LKR', '2025-01-12', '999');
      const beforeLater = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2025-01-11',
      );
      expect(beforeLater.status).toBe(200);
      expect(beforeLater.body as RateBody).toMatchObject({
        date: '2025-01-08',
        rate: '311',
        source: 'MANUAL',
      });
      const onLater = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2025-01-12',
      );
      expect(onLater.status).toBe(200);
      expect(onLater.body as RateBody).toMatchObject({
        date: '2025-01-12',
        rate: '999',
        source: 'FRANKFURTER',
      });

      // Existing ledger-budgets-rates spec covers per-user manual-rate visibility/RLS isolation
      // and lookup query validation; not duplicated here.
    });
  });
});
