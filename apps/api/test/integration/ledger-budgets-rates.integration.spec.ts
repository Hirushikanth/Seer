import { jest } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import {
  addDays,
  currentMonth,
  HOUR_MS,
  installPlatformKernel,
  serverToday,
} from '../../src/common/index.js';
import { AppConfig, type ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { BudgetsModule } from '../../src/ledger/budgets/budgets.module.js';
import { RatesModule } from '../../src/ledger/rates/rates.module.js';
import { createIntegrationPools, withOwnerClient } from './helpers.js';
import {
  integrationApiConfig,
  prepareDatabaseEnv,
} from './identity-helpers.js';
import {
  generateIdempotencyKey,
  idempotentRequest,
  insertAccountFixture,
  insertCategoryFixture,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerClient,
} from './ledger-helpers.js';

jest.setTimeout(180_000);

interface BudgetsRatesApp {
  app: INestApplication;
  server: Server;
  config: ApiConfig;
  close: () => Promise<void>;
}

async function createBudgetsRatesTestApp(
  config: ApiConfig = integrationApiConfig(),
): Promise<BudgetsRatesApp> {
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

interface PostedPosting {
  ledgerAccountId: string;
  amount: string;
  currency: string;
}

type PostedTxType = 'EXPENSE' | 'REFUND' | 'INCOME' | 'REVERSAL' | 'TRANSFER';

async function ensureCategoryLedger(
  pools: DatabasePools,
  userId: string,
  categoryId: string,
  currency: string,
): Promise<string> {
  return pools.withUserTx(userId, async (client) => {
    const existing = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM ledger_accounts
        WHERE user_id = $1::uuid AND category_id = $2::uuid AND currency = $3::char(3)`,
      [userId, categoryId, currency],
    );
    if (existing.rows[0]) return existing.rows[0].id;
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ledger_accounts (user_id, kind, currency, category_id)
       VALUES ($1::uuid, 'CATEGORY', $2::char(3), $3::uuid)
       RETURNING id::text AS id`,
      [userId, currency, categoryId],
    );
    const id = inserted.rows[0]?.id;
    if (!id) throw new Error('category ledger account insert failed');
    return id;
  });
}

async function insertPostedTransaction(
  pools: DatabasePools,
  userId: string,
  input: {
    type: PostedTxType;
    date: string;
    postings: PostedPosting[];
    originalTransactionId?: string;
  },
): Promise<string> {
  return pools.withUserTx(userId, async (client) => {
    const tx = await client.query<{ id: string }>(
      `INSERT INTO transactions (user_id, type, status, effective_date, original_transaction_id)
       VALUES ($1::uuid, $2, 'DRAFT', $3::date, $4::uuid)
       RETURNING id::text AS id`,
      [userId, input.type, input.date, input.originalTransactionId ?? null],
    );
    const transactionId = tx.rows[0]?.id;
    if (!transactionId) throw new Error('transaction fixture insert failed');
    for (const posting of input.postings) {
      await client.query(
        `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::numeric, $5::char(3))`,
        [
          userId,
          transactionId,
          posting.ledgerAccountId,
          posting.amount,
          posting.currency,
        ],
      );
    }
    await client.query(
      `UPDATE transactions SET status = 'POSTED', posted_at = now() WHERE id = $1::uuid`,
      [transactionId],
    );
    return transactionId;
  });
}

async function postExpense(
  pools: DatabasePools,
  userId: string,
  input: {
    date: string;
    amount: string;
    currency?: string;
    accountLedgerId: string;
    categoryLedgerId: string;
  },
): Promise<string> {
  const currency = input.currency ?? 'LKR';
  return insertPostedTransaction(pools, userId, {
    type: 'EXPENSE',
    date: input.date,
    postings: [
      { ledgerAccountId: input.accountLedgerId, amount: `-${input.amount}`, currency },
      { ledgerAccountId: input.categoryLedgerId, amount: input.amount, currency },
    ],
  });
}

async function postRefund(
  pools: DatabasePools,
  userId: string,
  input: {
    date: string;
    amount: string;
    currency?: string;
    accountLedgerId: string;
    categoryLedgerId: string;
  },
): Promise<string> {
  const currency = input.currency ?? 'LKR';
  return insertPostedTransaction(pools, userId, {
    type: 'REFUND',
    date: input.date,
    postings: [
      { ledgerAccountId: input.accountLedgerId, amount: input.amount, currency },
      { ledgerAccountId: input.categoryLedgerId, amount: `-${input.amount}`, currency },
    ],
  });
}

async function postIncome(
  pools: DatabasePools,
  userId: string,
  input: {
    date: string;
    amount: string;
    accountLedgerId: string;
    categoryLedgerId: string;
  },
): Promise<string> {
  return insertPostedTransaction(pools, userId, {
    type: 'INCOME',
    date: input.date,
    postings: [
      { ledgerAccountId: input.accountLedgerId, amount: input.amount, currency: 'LKR' },
      { ledgerAccountId: input.categoryLedgerId, amount: `-${input.amount}`, currency: 'LKR' },
    ],
  });
}

async function postReversal(
  pools: DatabasePools,
  userId: string,
  input: {
    date: string;
    originalTransactionId: string;
    accountLedgerId: string;
    categoryLedgerId: string;
    amount: string;
  },
): Promise<string> {
  return insertPostedTransaction(pools, userId, {
    type: 'REVERSAL',
    date: input.date,
    originalTransactionId: input.originalTransactionId,
    postings: [
      { ledgerAccountId: input.accountLedgerId, amount: input.amount, currency: 'LKR' },
      { ledgerAccountId: input.categoryLedgerId, amount: `-${input.amount}`, currency: 'LKR' },
    ],
  });
}

async function createBudget(
  client: LedgerClient,
  body: Record<string, unknown>,
): Promise<request.Response> {
  return idempotentRequest(client, 'POST', '/api/v1/budgets', { body });
}

async function createManualRate(
  client: LedgerClient,
  body: Record<string, unknown>,
): Promise<request.Response> {
  return idempotentRequest(client, 'POST', '/api/v1/rates/manual', { body });
}

async function ownerAuditRows(
  requestId: string,
): Promise<
  Array<{
    actor_id: string | null;
    action: string;
    target_type: string;
    target_id: string | null;
    outcome: string;
    request_id: string;
  }>
> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{
      actor_id: string | null;
      action: string;
      target_type: string;
      target_id: string | null;
      outcome: string;
      request_id: string;
    }>(
      `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
              outcome, request_id::text AS request_id
         FROM audit_events WHERE request_id = $1::uuid
        ORDER BY id`,
      [requestId],
    );
    return result.rows;
  });
}

async function ownerAuditCount(userId: string, action: string): Promise<number> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit_events WHERE actor_id = $1::uuid AND action = $2`,
      [userId, action],
    );
    return result.rows[0]?.count ?? 0;
  });
}

async function ownerBudgetCount(userId: string): Promise<number> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM budgets WHERE user_id = $1::uuid`,
      [userId],
    );
    return result.rows[0]?.count ?? 0;
  });
}

async function ownerRateRows(userId: string): Promise<
  Array<{
    id: string;
    base: string;
    quote: string;
    rate_date: string;
    rate: string;
    source: string;
  }>
> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{
      id: string;
      base: string;
      quote: string;
      rate_date: string;
      rate: string;
      source: string;
    }>(
      `SELECT id::text AS id, base::text AS base, quote::text AS quote,
              rate_date::text AS rate_date, rate::text AS rate, source
         FROM exchange_rates WHERE user_id = $1::uuid ORDER BY id`,
      [userId],
    );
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

async function insertOwnedManualRateFixture(
  userId: string,
  base: string,
  quote: string,
  date: string,
  rate: string,
): Promise<string> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
       VALUES ($1::uuid, $2::char(3), $3::char(3), $4::date, $5::numeric, 'MANUAL')
       RETURNING id::text AS id`,
      [userId, base, quote, date, rate],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new Error('manual rate fixture insert failed');
    return id;
  });
}

async function archiveCategoryFixture(
  pools: DatabasePools,
  userId: string,
  categoryId: string,
): Promise<void> {
  await pools.withUserTx(userId, async (client) => {
    await client.query(
      `UPDATE categories SET archived_at = now() WHERE user_id = $1::uuid AND id = $2::uuid`,
      [userId, categoryId],
    );
  });
}

describe('budgets and manual exchange rates (PostgreSQL 16)', () => {
  let app: BudgetsRatesApp;
  let pools: DatabasePools;

  beforeAll(async () => {
    app = await createBudgetsRatesTestApp();
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  describe('budgets', () => {
    it('supports budget CRUD with progress, idempotency and in-transaction audit', async () => {
      const user = await signupLedgerUser(app);
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });

      const createKey = generateIdempotencyKey();
      const createRes = await idempotentRequest(user.client, 'POST', '/api/v1/budgets', {
        key: createKey,
        body: {
          month: '2026-03-01',
          categoryId: category.id,
          limit: '50000',
          currency: 'LKR',
        },
      });
      expect(createRes.status).toBe(201);
      const created = createRes.body as BudgetBody;
      expect(created).toMatchObject({
        month: '2026-03-01',
        categoryId: category.id,
        limit: '50000.00',
        currency: 'LKR',
        spent: '0.00',
        percentUsed: '0',
        state: 'OK',
        uncovered: [],
      });
      expect(created.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      expect(createRes.headers['cache-control']).toBe('no-store');
      const createRequestId = createRes.headers['x-request-id'] as string;
      expect(await ownerAuditRows(createRequestId)).toEqual([
        {
          actor_id: user.userId,
          action: 'budget.create',
          target_type: 'budget',
          target_id: created.id,
          outcome: 'SUCCESS',
          request_id: createRequestId,
        },
      ]);

      const storedBudget = await withOwnerClient(async (client) => {
        const result = await client.query<{
          user_id: string;
          category_id: string;
          month: string;
          limit_amount: string;
          currency: string;
        }>(
          `SELECT user_id::text AS user_id, category_id::text AS category_id, month::text AS month,
                  limit_amount::text AS limit_amount, currency::text AS currency
             FROM budgets WHERE id = $1::uuid`,
          [created.id],
        );
        return result.rows[0];
      });
      expect(storedBudget).toEqual({
        user_id: user.userId,
        category_id: category.id,
        month: '2026-03-01',
        limit_amount: '50000',
        currency: 'LKR',
      });

      // Overall budget defaults its currency to the user's reporting currency (LKR).
      const overallRes = await createBudget(user.client, {
        month: '2026-03-01',
        categoryId: null,
        limit: '100000.00',
      });
      expect(overallRes.status).toBe(201);
      const overall = overallRes.body as BudgetBody;
      expect(overall.categoryId).toBeNull();
      expect(overall.currency).toBe('LKR');
      expect(overall.limit).toBe('100000.00');

      const listRes = await user.client.get('/api/v1/budgets?month=2026-03-01');
      expect(listRes.status).toBe(200);
      const items = (listRes.body as { items: BudgetBody[] }).items;
      expect(items.map((item) => item.id)).toEqual([overall.id, created.id]);

      // PATCH limit only.
      const patchKey = generateIdempotencyKey();
      const patchRes = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/budgets/${created.id}`,
        { key: patchKey, body: { limit: '60000.00' } },
      );
      expect(patchRes.status).toBe(200);
      expect(patchRes.body as BudgetBody).toMatchObject({
        id: created.id,
        limit: '60000.00',
        currency: 'LKR',
        spent: '0.00',
        percentUsed: '0',
        state: 'OK',
      });
      const patchRequestId = patchRes.headers['x-request-id'] as string;
      expect(await ownerAuditRows(patchRequestId)).toEqual([
        {
          actor_id: user.userId,
          action: 'budget.update',
          target_type: 'budget',
          target_id: created.id,
          outcome: 'SUCCESS',
          request_id: patchRequestId,
        },
      ]);

      // PATCH currency (keeps the limit) and then both together.
      const currencyPatch = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/budgets/${created.id}`,
        { body: { currency: 'USD' } },
      );
      expect(currencyPatch.status).toBe(200);
      expect(currencyPatch.body as BudgetBody).toMatchObject({
        limit: '60000.00',
        currency: 'USD',
      });
      const storedCurrency = await withOwnerClient(async (client) => {
        const result = await client.query<{ currency: string; limit_amount: string }>(
          `SELECT currency::text AS currency, limit_amount::text AS limit_amount
             FROM budgets WHERE id = $1::uuid`,
          [created.id],
        );
        return result.rows[0];
      });
      expect(storedCurrency).toEqual({ currency: 'USD', limit_amount: '60000.00' });

      const bothPatch = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/budgets/${created.id}`,
        { body: { limit: '1234.5', currency: 'JPY' } },
      );
      expect(bothPatch.status).toBe(422);

      // DELETE returns 204 and removes the row; deletion is audited.
      const deleteRes = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/budgets/${created.id}`,
      );
      expect(deleteRes.status).toBe(204);
      expect(deleteRes.text).toBe('');
      const deleteRequestId = deleteRes.headers['x-request-id'] as string;
      expect(await ownerAuditRows(deleteRequestId)).toEqual([
        {
          actor_id: user.userId,
          action: 'budget.delete',
          target_type: 'budget',
          target_id: created.id,
          outcome: 'SUCCESS',
          request_id: deleteRequestId,
        },
      ]);
      expect(await ownerBudgetCount(user.userId)).toBe(1);
      const afterDelete = await user.client.get('/api/v1/budgets?month=2026-03-01');
      expect((afterDelete.body as { items: BudgetBody[] }).items.map((b) => b.id)).toEqual([
        overall.id,
      ]);
    });

    it('enforces validation, BUDGET_EXISTS, category rules, archived read-only and cross-user 404', async () => {
      const user = await signupLedgerUser(app);
      const other = await signupLedgerUser(app);
      const expenseCat = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
      const incomeCat = await insertCategoryFixture(pools, user.userId, { kind: 'INCOME' });
      const secondCat = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
      const otherCat = await insertCategoryFixture(pools, other.userId, { kind: 'EXPENSE' });

      const first = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: null,
        limit: '1000.00',
      });
      expect(first.status).toBe(201);
      const firstId = (first.body as BudgetBody).id;

      // Duplicate overall budget -> 409 BUDGET_EXISTS and no extra audit row in-transaction.
      const duplicate = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: null,
        limit: '2000.00',
      });
      expect(duplicate.status).toBe(409);
      expect((duplicate.body as { error: { code: string } }).error.code).toBe('BUDGET_EXISTS');

      const catBudget = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: expenseCat.id,
        limit: '500.00',
      });
      expect(catBudget.status).toBe(201);
      const duplicateCat = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: expenseCat.id,
        limit: '600.00',
      });
      expect(duplicateCat.status).toBe(409);
      expect((duplicateCat.body as { error: { code: string } }).error.code).toBe('BUDGET_EXISTS');
      expect(await ownerAuditCount(user.userId, 'budget.create')).toBe(2);

      // Income category -> 422 CATEGORY_KIND_MISMATCH.
      const incomeRes = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: incomeCat.id,
        limit: '100.00',
      });
      expect(incomeRes.status).toBe(422);
      expect((incomeRes.body as { error: { code: string } }).error.code).toBe(
        'CATEGORY_KIND_MISMATCH',
      );

      // Missing or foreign category -> 404 NOT_FOUND (foreign is invisible under RLS).
      const missingCat = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: '00000000-0000-4000-8000-000000000000',
        limit: '100.00',
      });
      expect(missingCat.status).toBe(404);
      expect((missingCat.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');
      const foreignCat = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: otherCat.id,
        limit: '100.00',
      });
      expect(foreignCat.status).toBe(404);
      expect((foreignCat.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');

      // Validation failures: unknown field, bad month, JPY excess decimals, unsupported currency.
      const unknownField = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: secondCat.id,
        limit: '10',
        spent: '0',
      });
      expect(unknownField.status).toBe(422);
      expect((unknownField.body as { error: { code: string } }).error.code).toBe(
        'VALIDATION_FAILED',
      );
      const badMonth = await createBudget(user.client, {
        month: '2026-04-02',
        categoryId: secondCat.id,
        limit: '10',
      });
      expect(badMonth.status).toBe(422);
      expect((badMonth.body as { error: { fields: Array<{ code: string }> } }).error.fields[0]?.code).toBe(
        'INVALID_MONTH',
      );
      const jpyDecimals = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: secondCat.id,
        limit: '100.5',
        currency: 'JPY',
      });
      expect(jpyDecimals.status).toBe(422);
      expect(
        (jpyDecimals.body as { error: { fields: Array<{ path: string; code: string }> } }).error
          .fields[0],
      ).toMatchObject({ path: 'limit', code: 'TOO_MANY_DECIMALS' });
      const jpyOk = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: secondCat.id,
        limit: '100',
        currency: 'JPY',
      });
      expect(jpyOk.status).toBe(201);
      expect((jpyOk.body as BudgetBody).limit).toBe('100');
      const unsupported = await createBudget(user.client, {
        month: '2026-04-01',
        categoryId: null,
        limit: '10',
        currency: 'XYZ',
      });
      expect(unsupported.status).toBe(422);
      expect(
        (unsupported.body as { error: { fields: Array<{ code: string }> } }).error.fields[0]?.code,
      ).toBe('UNSUPPORTED_CURRENCY');

      // Missing Idempotency-Key -> 400.
      const noKey = await user.client.post('/api/v1/budgets', {
        month: '2026-04-01',
        categoryId: null,
        limit: '10',
      });
      expect(noKey.status).toBe(400);
      expect((noKey.body as { error: { code: string } }).error.code).toBe(
        'IDEMPOTENCY_KEY_REQUIRED',
      );

      // Archived category: creation rejected, existing budget is read-only but deletable.
      const archivedCat = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
      const archivedBudgetCat = await insertCategoryFixture(pools, user.userId, {
        kind: 'EXPENSE',
      });
      const archivedBudgetRes = await createBudget(user.client, {
        month: '2026-05-01',
        categoryId: archivedBudgetCat.id,
        limit: '100.00',
      });
      expect(archivedBudgetRes.status).toBe(201);
      const archivedBudgetId = (archivedBudgetRes.body as BudgetBody).id;
      await archiveCategoryFixture(pools, user.userId, archivedCat.id);
      await archiveCategoryFixture(pools, user.userId, archivedBudgetCat.id);

      const createArchived = await createBudget(user.client, {
        month: '2026-05-01',
        categoryId: archivedCat.id,
        limit: '100.00',
      });
      expect(createArchived.status).toBe(409);
      expect((createArchived.body as { error: { code: string } }).error.code).toBe(
        'CATEGORY_ARCHIVED',
      );
      const patchArchived = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/budgets/${archivedBudgetId}`,
        { body: { limit: '200.00' } },
      );
      expect(patchArchived.status).toBe(409);
      expect((patchArchived.body as { error: { code: string } }).error.code).toBe(
        'CATEGORY_ARCHIVED',
      );
      const deleteArchived = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/budgets/${archivedBudgetId}`,
      );
      expect(deleteArchived.status).toBe(204);

      // Cross-user PATCH/DELETE and invalid path ids -> 404 NOT_FOUND.
      const foreignPatch = await idempotentRequest(
        other.client,
        'PATCH',
        `/api/v1/budgets/${firstId}`,
        { body: { limit: '1.00' } },
      );
      expect(foreignPatch.status).toBe(404);
      expect((foreignPatch.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');
      const foreignDelete = await idempotentRequest(
        other.client,
        'DELETE',
        `/api/v1/budgets/${firstId}`,
      );
      expect(foreignDelete.status).toBe(404);
      const badId = await idempotentRequest(other.client, 'DELETE', '/api/v1/budgets/not-a-uuid');
      expect(badId.status).toBe(404);
      const otherList = await other.client.get('/api/v1/budgets?month=2026-04-01');
      expect((otherList.body as { items: BudgetBody[] }).items).toEqual([]);
    });

    it('computes progress for an explicit month: subtree, refunds, reversals, income, FX rounding once', async () => {
      const user = await signupLedgerUser(app);
      const parent = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
      const child = await insertCategoryFixture(pools, user.userId, {
        kind: 'EXPENSE',
        parentId: parent.id,
      });
      const otherExp = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
      const income = await insertCategoryFixture(pools, user.userId, { kind: 'INCOME' });

      const lkrAccount = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const usdAccount = await insertAccountFixture(pools, user.userId, { currency: 'USD' });

      const parentLkr = await ensureCategoryLedger(pools, user.userId, parent.id, 'LKR');
      const childLkr = await ensureCategoryLedger(pools, user.userId, child.id, 'LKR');
      const otherLkr = await ensureCategoryLedger(pools, user.userId, otherExp.id, 'LKR');
      const incomeLkr = await ensureCategoryLedger(pools, user.userId, income.id, 'LKR');
      const parentUsd = await ensureCategoryLedger(pools, user.userId, parent.id, 'USD');

      // Parent subtree LKR net: 50 - 20 (refund) + 30 - 30 (reversed expense) = 30.00.
      await postExpense(pools, user.userId, {
        date: '2025-03-05',
        amount: '50.00',
        accountLedgerId: lkrAccount.ledgerAccountId,
        categoryLedgerId: childLkr,
      });
      await postRefund(pools, user.userId, {
        date: '2025-03-07',
        amount: '20.00',
        accountLedgerId: lkrAccount.ledgerAccountId,
        categoryLedgerId: childLkr,
      });
      const reversedExpense = await postExpense(pools, user.userId, {
        date: '2025-03-06',
        amount: '30.00',
        accountLedgerId: lkrAccount.ledgerAccountId,
        categoryLedgerId: parentLkr,
      });
      await postReversal(pools, user.userId, {
        date: '2025-03-06',
        originalTransactionId: reversedExpense,
        accountLedgerId: lkrAccount.ledgerAccountId,
        categoryLedgerId: parentLkr,
        amount: '30.00',
      });
      await postExpense(pools, user.userId, {
        date: '2025-03-08',
        amount: '15.00',
        accountLedgerId: lkrAccount.ledgerAccountId,
        categoryLedgerId: otherLkr,
      });
      await postIncome(pools, user.userId, {
        date: '2025-03-05',
        amount: '500.00',
        accountLedgerId: lkrAccount.ledgerAccountId,
        categoryLedgerId: incomeLkr,
      });

      // USD parent expenses of 1.00 on the 10th and 11th at 3.335 each -> 3.335 per day,
      // summed unrounded (6.67) instead of rounding each day first (3.34 + 3.34 = 6.68).
      const rateRes = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2025-03-09',
        rate: '3.335',
      });
      expect(rateRes.status).toBe(201);
      // A later rate must not apply to the earlier effective dates.
      const laterRate = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2025-03-20',
        rate: '9.999',
      });
      expect(laterRate.status).toBe(201);
      for (const date of ['2025-03-10', '2025-03-11']) {
        await postExpense(pools, user.userId, {
          date,
          amount: '1.00',
          currency: 'USD',
          accountLedgerId: usdAccount.ledgerAccountId,
          categoryLedgerId: parentUsd,
        });
      }

      const parentBudgetRes = await createBudget(user.client, {
        month: '2025-03-01',
        categoryId: parent.id,
        limit: '100.00',
      });
      expect(parentBudgetRes.status).toBe(201);
      expect(parentBudgetRes.body as BudgetBody).toMatchObject({
        spent: '36.67',
        percentUsed: '36.67',
        state: 'OK',
        uncovered: [],
      });

      const overallBudgetRes = await createBudget(user.client, {
        month: '2025-03-01',
        categoryId: null,
        limit: '60.00',
      });
      expect(overallBudgetRes.status).toBe(201);
      // Overall includes otherExp 15.00: 30 + 6.67 + 15 = 51.67; 51.67/60 = 86.1166... -> 86.12.
      expect(overallBudgetRes.body as BudgetBody).toMatchObject({
        spent: '51.67',
        percentUsed: '86.12',
        state: 'NEAR',
        uncovered: [],
      });

      const listRes = await user.client.get('/api/v1/budgets?month=2025-03-01');
      expect(listRes.status).toBe(200);
      const items = (listRes.body as { items: BudgetBody[] }).items;
      expect(items.map((item) => item.id)).toEqual([
        (overallBudgetRes.body as BudgetBody).id,
        (parentBudgetRes.body as BudgetBody).id,
      ]);
      for (const item of items) {
        expect(item.uncovered).toEqual([]);
      }

      // Expenses in another month do not leak into March.
      await postExpense(pools, user.userId, {
        date: '2025-04-01',
        amount: '999.00',
        accountLedgerId: lkrAccount.ledgerAccountId,
        categoryLedgerId: otherLkr,
      });
      const unchanged = await user.client.get('/api/v1/budgets?month=2025-03-01');
      expect(
        (unchanged.body as { items: BudgetBody[] }).items.find(
          (item) => item.id === (overallBudgetRes.body as BudgetBody).id,
        )?.spent,
      ).toBe('51.67');
    });

    it('defaults GET /budgets to the current month in the user time zone', async () => {
      const user = await signupLedgerUser(app);
      const month = currentMonth('UTC');
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
      const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const categoryLedger = await ensureCategoryLedger(pools, user.userId, category.id, 'LKR');
      await postExpense(pools, user.userId, {
        date: month,
        amount: '12.00',
        accountLedgerId: account.ledgerAccountId,
        categoryLedgerId: categoryLedger,
      });
      const created = await createBudget(user.client, {
        month,
        categoryId: null,
        limit: '100.00',
      });
      expect(created.status).toBe(201);

      const defaultRes = await user.client.get('/api/v1/budgets');
      expect(defaultRes.status).toBe(200);
      const items = (defaultRes.body as { items: BudgetBody[] }).items;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        month,
        spent: '12.00',
        percentUsed: '12',
        state: 'OK',
      });

      const explicit = await user.client.get(`/api/v1/budgets?month=${month}`);
      expect(explicit.status).toBe(200);
      expect((explicit.body as { items: BudgetBody[] }).items).toEqual(items);

      const badQuery = await user.client.get('/api/v1/budgets?month=2026-13-01');
      expect(badQuery.status).toBe(422);
      const unknownQuery = await user.client.get('/api/v1/budgets?year=2026');
      expect(unknownQuery.status).toBe(422);
    });

    it('computes OK/NEAR/OVER at boundaries and shows negative net spending as 0%', async () => {
      const user = await signupLedgerUser(app);
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
      const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const categoryLedger = await ensureCategoryLedger(pools, user.userId, category.id, 'LKR');

      async function budgetFor(month: string, limit: string): Promise<BudgetBody> {
        const res = await createBudget(user.client, {
          month,
          categoryId: category.id,
          limit,
        });
        expect(res.status).toBe(201);
        return res.body as BudgetBody;
      }

      await postExpense(pools, user.userId, {
        date: '2025-04-15',
        amount: '79.99',
        accountLedgerId: account.ledgerAccountId,
        categoryLedgerId: categoryLedger,
      });
      expect(await budgetFor('2025-04-01', '100.00')).toMatchObject({
        spent: '79.99',
        percentUsed: '79.99',
        state: 'OK',
      });

      await postExpense(pools, user.userId, {
        date: '2025-05-15',
        amount: '80.00',
        accountLedgerId: account.ledgerAccountId,
        categoryLedgerId: categoryLedger,
      });
      expect(await budgetFor('2025-05-01', '100.00')).toMatchObject({
        spent: '80.00',
        percentUsed: '80',
        state: 'NEAR',
      });

      await postExpense(pools, user.userId, {
        date: '2025-06-15',
        amount: '100.00',
        accountLedgerId: account.ledgerAccountId,
        categoryLedgerId: categoryLedger,
      });
      expect(await budgetFor('2025-06-01', '100.00')).toMatchObject({
        spent: '100.00',
        percentUsed: '100',
        state: 'OVER',
      });

      await postExpense(pools, user.userId, {
        date: '2025-07-05',
        amount: '10.00',
        accountLedgerId: account.ledgerAccountId,
        categoryLedgerId: categoryLedger,
      });
      await postRefund(pools, user.userId, {
        date: '2025-07-06',
        amount: '30.00',
        accountLedgerId: account.ledgerAccountId,
        categoryLedgerId: categoryLedger,
      });
      expect(await budgetFor('2025-07-01', '100.00')).toMatchObject({
        spent: '-20.00',
        percentUsed: '0',
        state: 'OK',
      });
    });

    it('flags uncovered currencies and recalculates once a manual rate exists', async () => {
      const user = await signupLedgerUser(app);
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
      const lkrAccount = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const eurAccount = await insertAccountFixture(pools, user.userId, { currency: 'EUR' });
      const lkrCat = await ensureCategoryLedger(pools, user.userId, category.id, 'LKR');
      const eurCat = await ensureCategoryLedger(pools, user.userId, category.id, 'EUR');

      await postExpense(pools, user.userId, {
        date: '2025-08-09',
        amount: '20.00',
        accountLedgerId: lkrAccount.ledgerAccountId,
        categoryLedgerId: lkrCat,
      });
      await postExpense(pools, user.userId, {
        date: '2025-08-10',
        amount: '5.00',
        currency: 'EUR',
        accountLedgerId: eurAccount.ledgerAccountId,
        categoryLedgerId: eurCat,
      });

      const budgetRes = await createBudget(user.client, {
        month: '2025-08-01',
        categoryId: null,
        limit: '100.00',
        currency: 'LKR',
      });
      expect(budgetRes.status).toBe(201);
      expect(budgetRes.body as BudgetBody).toMatchObject({
        spent: '20.00',
        percentUsed: '20',
        state: 'OK',
        uncovered: [{ currency: 'EUR', amount: '5.00' }],
      });

      const rateRes = await createManualRate(user.client, {
        base: 'EUR',
        quote: 'LKR',
        date: '2025-08-10',
        rate: '200',
      });
      expect(rateRes.status).toBe(201);
      const refreshed = await user.client.get('/api/v1/budgets?month=2025-08-01');
      expect((refreshed.body as { items: BudgetBody[] }).items[0]).toMatchObject({
        spent: '1020.00',
        percentUsed: '1020',
        state: 'OVER',
        uncovered: [],
      });
    });
  });

  describe('manual exchange rates', () => {
    it('supports manual rate create/list/delete, validation, RATE_EXISTS, date bounds and audit', async () => {
      const user = await signupLedgerUser(app);
      const createRes = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-10',
        rate: '300.125',
      });
      expect(createRes.status).toBe(201);
      const created = createRes.body as RateBody;
      expect(created).toMatchObject({
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-10',
        rate: '300.125',
        source: 'MANUAL',
      });
      expect(created.id).toMatch(/^[1-9][0-9]*$/);
      const createRequestId = createRes.headers['x-request-id'] as string;
      expect(await ownerAuditRows(createRequestId)).toEqual([
        {
          actor_id: user.userId,
          action: 'rate.manual.create',
          target_type: 'exchange_rate',
          target_id: null,
          outcome: 'SUCCESS',
          request_id: createRequestId,
        },
      ]);
      const storedRows = await ownerRateRows(user.userId);
      expect(storedRows).toEqual([
        {
          id: created.id,
          base: 'USD',
          quote: 'LKR',
          rate_date: '2026-01-10',
          rate: '300.125',
          source: 'MANUAL',
        },
      ]);

      const listRes = await user.client.get('/api/v1/rates/manual');
      expect(listRes.status).toBe(200);
      expect(listRes.body as { items: RateBody[] }).toEqual({ items: [created] });

      // Validation failures.
      const unknownField = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-11',
        rate: '1',
        source: 'MANUAL',
      });
      expect(unknownField.status).toBe(422);
      expect((unknownField.body as { error: { code: string } }).error.code).toBe(
        'VALIDATION_FAILED',
      );
      const sameCurrency = await createManualRate(user.client, {
        base: 'USD',
        quote: 'USD',
        date: '2026-01-11',
        rate: '1',
      });
      expect(sameCurrency.status).toBe(422);
      expect(
        (sameCurrency.body as { error: { fields: Array<{ code: string }> } }).error.fields[0]
          ?.code,
      ).toBe('SAME_CURRENCY');
      const zeroRate = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-11',
        rate: '0',
      });
      expect(zeroRate.status).toBe(422);
      expect(
        (zeroRate.body as { error: { fields: Array<{ path: string; code: string }> } }).error
          .fields[0],
      ).toMatchObject({ path: 'rate', code: 'NOT_POSITIVE' });
      const overPrecision = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-11',
        rate: '1.12345678901',
      });
      expect(overPrecision.status).toBe(422);
      expect(
        (overPrecision.body as { error: { fields: Array<{ path: string; code: string }> } }).error
          .fields[0],
      ).toMatchObject({ path: 'rate', code: 'TOO_MANY_DECIMALS' });
      const unsupported = await createManualRate(user.client, {
        base: 'XYZ',
        quote: 'LKR',
        date: '2026-01-11',
        rate: '1',
      });
      expect(unsupported.status).toBe(422);
      expect(
        (unsupported.body as { error: { fields: Array<{ path: string; code: string }> } }).error
          .fields[0],
      ).toMatchObject({ path: 'base', code: 'UNSUPPORTED_CURRENCY' });

      // Duplicate own pair/date -> 409 RATE_EXISTS; failed attempts add no audit row.
      const duplicate = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-10',
        rate: '301',
      });
      expect(duplicate.status).toBe(409);
      expect((duplicate.body as { error: { code: string } }).error.code).toBe('RATE_EXISTS');
      expect(await ownerAuditCount(user.userId, 'rate.manual.create')).toBe(1);

      // Rate-date boundary: today+1 (server UTC) allowed, beyond and before 2000 rejected.
      const tomorrow = addDays(serverToday(), 1);
      const tomorrowRes = await createManualRate(user.client, {
        base: 'EUR',
        quote: 'LKR',
        date: tomorrow,
        rate: '2.5',
      });
      expect(tomorrowRes.status).toBe(201);
      const beyond = await createManualRate(user.client, {
        base: 'GBP',
        quote: 'LKR',
        date: addDays(tomorrow, 1),
        rate: '2.5',
      });
      expect(beyond.status).toBe(422);
      expect((beyond.body as { error: { code: string } }).error.code).toBe('DATE_OUT_OF_RANGE');
      const tooEarly = await createManualRate(user.client, {
        base: 'GBP',
        quote: 'LKR',
        date: '1999-12-31',
        rate: '2.5',
      });
      expect(tooEarly.status).toBe(422);
      expect((tooEarly.body as { error: { code: string } }).error.code).toBe('DATE_OUT_OF_RANGE');

      // Missing Idempotency-Key -> 400.
      const noKey = await user.client.post('/api/v1/rates/manual', {
        base: 'GBP',
        quote: 'LKR',
        date: '2026-01-11',
        rate: '2.5',
      });
      expect(noKey.status).toBe(400);
      expect((noKey.body as { error: { code: string } }).error.code).toBe(
        'IDEMPOTENCY_KEY_REQUIRED',
      );

      // Delete own manual rate -> 204, audited; deleting again -> 404.
      const deleteRes = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/rates/manual/${created.id}`,
      );
      expect(deleteRes.status).toBe(204);
      expect(deleteRes.text).toBe('');
      const deleteRequestId = deleteRes.headers['x-request-id'] as string;
      expect(await ownerAuditRows(deleteRequestId)).toEqual([
        {
          actor_id: user.userId,
          action: 'rate.manual.delete',
          target_type: 'exchange_rate',
          target_id: null,
          outcome: 'SUCCESS',
          request_id: deleteRequestId,
        },
      ]);
      const remaining = await user.client.get('/api/v1/rates/manual');
      const items = (remaining.body as { items: RateBody[] }).items;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ base: 'EUR', quote: 'LKR', date: tomorrow });
      const deleteAgain = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/rates/manual/${created.id}`,
      );
      expect(deleteAgain.status).toBe(404);
      const malformedDelete = await idempotentRequest(
        user.client,
        'DELETE',
        '/api/v1/rates/manual/not-a-number',
      );
      expect(malformedDelete.status).toBe(404);
      const overflowDelete = await idempotentRequest(
        user.client,
        'DELETE',
        '/api/v1/rates/manual/99999999999999999999999',
      );
      expect(overflowDelete.status).toBe(404);
    });

    it('looks up the most recent rate on or before the date, manual wins ties, and isolates users', async () => {
      const user = await signupLedgerUser(app);
      const other = await signupLedgerUser(app);

      const r1 = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-05',
        rate: '300',
      });
      expect(r1.status).toBe(201);
      const r2 = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-10',
        rate: '310',
      });
      expect(r2.status).toBe(201);
      const r3 = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-20',
        rate: '320',
      });
      expect(r3.status).toBe(201);

      // Same-date fetched rate loses to the owner's manual rate; another user's manual rate is
      // invisible under RLS.
      await insertGlobalFetchedRate('USD', 'LKR', '2026-01-10', '999');
      const otherManualId = await insertOwnedManualRateFixture(
        other.userId,
        'USD',
        'LKR',
        '2026-01-10',
        '777',
      );

      const onManualDate = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2026-01-10',
      );
      expect(onManualDate.status).toBe(200);
      expect(onManualDate.body as RateBody).toEqual({
        id: (r2.body as RateBody).id,
        base: 'USD',
        quote: 'LKR',
        date: '2026-01-10',
        rate: '310',
        source: 'MANUAL',
      });

      const laterDate = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2026-01-12',
      );
      expect(laterDate.status).toBe(200);
      expect(laterDate.body as RateBody).toMatchObject({
        date: '2026-01-10',
        rate: '310',
        source: 'MANUAL',
      });

      const earlierDate = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2026-01-09',
      );
      expect(earlierDate.status).toBe(200);
      expect(earlierDate.body as RateBody).toMatchObject({
        id: (r1.body as RateBody).id,
        date: '2026-01-05',
        rate: '300',
      });

      const middleDate = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2026-01-15',
      );
      expect(middleDate.status).toBe(200);
      expect(middleDate.body as RateBody).toMatchObject({
        date: '2026-01-10',
        rate: '310',
      });

      // The other user sees their own manual rate, never the first user's.
      const otherLookup = await other.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2026-01-12',
      );
      expect(otherLookup.status).toBe(200);
      expect(otherLookup.body as RateBody).toMatchObject({
        id: otherManualId,
        date: '2026-01-10',
        rate: '777',
      });

      // Earlier than any row -> 404 RATE_NOT_FOUND for the first user.
      const none = await user.client.get('/api/v1/rates?base=USD&quote=LKR&date=2026-01-04');
      expect(none.status).toBe(404);
      expect((none.body as { error: { code: string } }).error.code).toBe('RATE_NOT_FOUND');
      // A later rate never applies to an earlier date.
      const beforeFirst = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2026-01-04',
      );
      expect(beforeFirst.status).toBe(404);

      // Other user cannot see or delete the first user's manual rates.
      const otherList = await other.client.get('/api/v1/rates/manual');
      expect(otherList.status).toBe(200);
      expect((otherList.body as { items: RateBody[] }).items.map((item) => item.id)).toEqual([
        otherManualId,
      ]);
      const foreignDelete = await idempotentRequest(
        other.client,
        'DELETE',
        `/api/v1/rates/manual/${(r1.body as RateBody).id}`,
      );
      expect(foreignDelete.status).toBe(404);
      expect((foreignDelete.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');
      const userList = await user.client.get('/api/v1/rates/manual');
      expect(
        (userList.body as { items: RateBody[] }).items.map((item) => item.id).sort(),
      ).toEqual(
        [(r1.body as RateBody).id, (r2.body as RateBody).id, (r3.body as RateBody).id].sort(),
      );

      // Lookup query validation.
      const missing = await user.client.get('/api/v1/rates?base=USD&date=2026-01-10');
      expect(missing.status).toBe(422);
      const same = await user.client.get('/api/v1/rates?base=USD&quote=USD&date=2026-01-10');
      expect(same.status).toBe(422);
      const outOfRange = await user.client.get(
        `/api/v1/rates?base=USD&quote=LKR&date=${addDays(serverToday(), 2)}`,
      );
      expect(outOfRange.status).toBe(422);
      expect((outOfRange.body as { error: { code: string } }).error.code).toBe(
        'DATE_OUT_OF_RANGE',
      );
      const unsupported = await user.client.get(
        '/api/v1/rates?base=XYZ&quote=LKR&date=2026-01-10',
      );
      expect(unsupported.status).toBe(422);
      const unknownQuery = await user.client.get(
        '/api/v1/rates?base=USD&quote=LKR&date=2026-01-10&extra=1',
      );
      expect(unknownQuery.status).toBe(422);
    });

    it('limits manual-rate writes to 60 per user per hour with 429 and integer Retry-After', async () => {
      const user = await signupLedgerUser(app);
      // Avoid straddling the fixed UTC hour window mid-test.
      const remainingInWindow = HOUR_MS - (Date.now() % HOUR_MS);
      if (remainingInWindow < 15_000) {
        await new Promise((resolve) => setTimeout(resolve, remainingInWindow + 100));
      }

      let firstRateId = '';
      for (let i = 0; i < 60; i += 1) {
        const res = await createManualRate(user.client, {
          base: 'USD',
          quote: 'LKR',
          date: addDays('2020-01-01', i),
          rate: '1.5',
        });
        expect(res.status).toBe(201);
        if (i === 0) firstRateId = (res.body as RateBody).id;
      }

      const blocked = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: addDays('2020-01-01', 60),
        rate: '1.5',
      });
      expect(blocked.status).toBe(429);
      expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
      const retryAfter = blocked.headers['retry-after'];
      expect(retryAfter).toMatch(/^[0-9]+$/);
      expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);

      // A blocked request does not increment the counter; the shared write bucket also blocks
      // DELETE /rates/manual/{id}.
      const blockedDelete = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/rates/manual/${firstRateId}`,
      );
      expect(blockedDelete.status).toBe(429);
      expect((blockedDelete.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');

      const counterRows = await withOwnerClient(async (client) => {
        const result = await client.query<{ count: number; key_hash: Buffer }>(
          `SELECT count, key_hash FROM auth_rate_limits
            WHERE scope = 'rates.manual.write.user.hour'`,
        );
        return result.rows;
      });
      expect(counterRows).toHaveLength(1);
      expect(counterRows[0]?.count).toBe(60);
      // Keys are HMAC hashes, never raw user ids.
      expect(counterRows[0]?.key_hash.equals(Buffer.from(user.userId, 'utf8'))).toBe(false);
      expect(counterRows[0]?.key_hash.length).toBe(32);
    });
  });

  describe('endpoint-level idempotency', () => {
    it('replays POST /budgets and PATCH /budgets/{id}, returns 409 on key reuse, replays DELETE 204', async () => {
      const user = await signupLedgerUser(app);
      const category = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });

      const createKey = generateIdempotencyKey();
      const createBody = {
        month: '2026-02-01',
        categoryId: category.id,
        limit: '100.00',
      };
      const createRes = await idempotentRequest(user.client, 'POST', '/api/v1/budgets', {
        key: createKey,
        body: createBody,
      });
      expect(createRes.status).toBe(201);
      const budget = createRes.body as BudgetBody;
      expect(createRes.headers['idempotency-replayed']).toBeUndefined();

      const createReplay = await idempotentRequest(user.client, 'POST', '/api/v1/budgets', {
        key: createKey,
        body: createBody,
      });
      expect(createReplay.status).toBe(201);
      expect(createReplay.headers['idempotency-replayed']).toBe('true');
      expect(createReplay.body as BudgetBody).toEqual(budget);
      expect(await ownerBudgetCount(user.userId)).toBe(1);
      expect(await ownerAuditCount(user.userId, 'budget.create')).toBe(1);

      const reused = await idempotentRequest(user.client, 'POST', '/api/v1/budgets', {
        key: createKey,
        body: { ...createBody, limit: '200.00' },
      });
      expect(reused.status).toBe(409);
      expect((reused.body as { error: { code: string } }).error.code).toBe(
        'IDEMPOTENCY_KEY_REUSED',
      );

      // 200 replay for PATCH /budgets/{id}.
      const patchKey = generateIdempotencyKey();
      const patchBody = { limit: '150.00' };
      const patchRes = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/budgets/${budget.id}`,
        { key: patchKey, body: patchBody },
      );
      expect(patchRes.status).toBe(200);
      const patched = patchRes.body as BudgetBody;
      expect(patched.limit).toBe('150.00');
      const patchReplay = await idempotentRequest(
        user.client,
        'PATCH',
        `/api/v1/budgets/${budget.id}`,
        { key: patchKey, body: patchBody },
      );
      expect(patchReplay.status).toBe(200);
      expect(patchReplay.headers['idempotency-replayed']).toBe('true');
      expect(patchReplay.body as BudgetBody).toEqual(patched);
      expect(await ownerAuditCount(user.userId, 'budget.update')).toBe(1);

      // 204 replay for DELETE /rates/manual/{id}.
      const rateRes = await createManualRate(user.client, {
        base: 'USD',
        quote: 'LKR',
        date: '2026-02-01',
        rate: '300',
      });
      expect(rateRes.status).toBe(201);
      const rateId = (rateRes.body as RateBody).id;
      const deleteKey = generateIdempotencyKey();
      const deleteRes = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/rates/manual/${rateId}`,
        { key: deleteKey },
      );
      expect(deleteRes.status).toBe(204);
      expect(deleteRes.text).toBe('');
      const deleteReplay = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/rates/manual/${rateId}`,
        { key: deleteKey },
      );
      expect(deleteReplay.status).toBe(204);
      expect(deleteReplay.headers['idempotency-replayed']).toBe('true');
      expect(deleteReplay.text).toBe('');
      expect(await ownerRateRows(user.userId)).toEqual([]);
      expect(await ownerAuditCount(user.userId, 'rate.manual.delete')).toBe(1);
    });
  });
});
