import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { addDays, localToday } from '../../src/common/index.js';
import type { ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { createIntegrationPools, withOwnerClient } from './helpers.js';
import { createIdentityTestApp, type TestIdentityApp } from './identity-helpers.js';
import {
  findBuiltinCategoryFixture,
  generateIdempotencyKey,
  idempotentRequest,
  insertAccountFixture,
  insertCategoryFixture,
  insertTagFixture,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerTestUser,
} from './ledger-helpers.js';

const SECRET_STRINGS = [
  'B Secret',
  'b-secret-username-should-not-leak',
  'B Secret Payee',
  'B Secret Notes',
  'B Secret Account',
  'B Secret Category',
  'B Secret Tag',
];

interface BState {
  account: { name: string; status: string; description: string | null } | null;
  transaction: { payee: string | null; notes: string | null; status: string } | null;
  category: { name: string; kind: string } | null;
  tag: { name: string } | null;
  budget: { limit_amount: string; currency: string; month: string } | null;
  rate: { base: string; quote: string; rate: string; source: string } | null;
  draft: { payload: Record<string, unknown> } | null;
  counts: Record<string, number>;
}

async function snapshotUserState(
  userId: string,
  ids: { accountId: string; txId: string; categoryId: string; tagId: string; budgetId: string; rateId: string; draftId: string },
): Promise<BState> {
  return withOwnerClient(async (client) => {
    const account = await client.query<{ name: string; status: string; description: string | null }>(
      'SELECT name, status, description FROM accounts WHERE user_id = $1::uuid AND id = $2::uuid',
      [userId, ids.accountId],
    );
    const tx = await client.query<{ payee: string | null; notes: string | null; status: string }>(
      'SELECT payee, notes, status FROM transactions WHERE user_id = $1::uuid AND id = $2::uuid',
      [userId, ids.txId],
    );
    const category = await client.query<{ name: string; kind: string }>(
      'SELECT name, kind FROM categories WHERE user_id = $1::uuid AND id = $2::uuid',
      [userId, ids.categoryId],
    );
    const tag = await client.query<{ name: string }>(
      'SELECT name FROM tags WHERE user_id = $1::uuid AND id = $2::uuid',
      [userId, ids.tagId],
    );
    const budget = await client.query<{ limit_amount: string; currency: string; month: string }>(
      `SELECT limit_amount::text AS limit_amount, currency::text AS currency, month::text AS month
         FROM budgets WHERE user_id = $1::uuid AND id = $2::uuid`,
      [userId, ids.budgetId],
    );
    const rate = await client.query<{ base: string; quote: string; rate: string; source: string }>(
      `SELECT base::text AS base, quote::text AS quote, rate::text AS rate, source
         FROM exchange_rates WHERE user_id = $1::uuid AND id = $2::bigint`,
      [userId, ids.rateId],
    );
    const draft = await client.query<{ payload: Record<string, unknown> }>(
      'SELECT payload FROM transaction_drafts WHERE user_id = $1::uuid AND id = $2::uuid',
      [userId, ids.draftId],
    );
    const tables = [
      'accounts',
      'ledger_accounts',
      'transactions',
      'postings',
      'categories',
      'tags',
      'budgets',
      'exchange_rates',
      'transaction_drafts',
      'corrections',
      'idempotency_keys',
    ];
    const counts: Record<string, number> = {};
    for (const table of tables) {
      const result = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${table} WHERE user_id = $1::uuid`,
        [userId],
      );
      counts[table] = result.rows[0]?.count ?? -1;
    }
    return {
      account: account.rows[0] ?? null,
      transaction: tx.rows[0] ?? null,
      category: category.rows[0] ?? null,
      tag: tag.rows[0] ?? null,
      budget: budget.rows[0] ?? null,
      rate: rate.rows[0] ?? null,
      draft: draft.rows[0] ?? null,
      counts,
    };
  });
}

function expectNotFoundEnvelope(response: {
  status: number;
  body: unknown;
  headers: Record<string, unknown>;
}): void {
  expect(response.status).toBe(404);
  const body = response.body as { error?: Record<string, unknown> };
  expect(body.error).toBeDefined();
  expect(body.error?.code).toBe('NOT_FOUND');
  expect(typeof body.error?.message).toBe('string');
  expect(body.error?.requestId).toBe(response.headers['x-request-id']);
  expect(body.error?.fields).toBeUndefined();
  const serialized = JSON.stringify(body);
  for (const secret of SECRET_STRINGS) {
    expect(serialized).not.toContain(secret);
  }
}

describe('cross-user RLS at the API boundary (PostgreSQL 16)', () => {
  let app: INestApplication;
  let server: Server;
  let config: ApiConfig;
  let pools: DatabasePools;

  let userA: LedgerTestUser;
  let userB: LedgerTestUser;
  let aAccountId: string;
  let aFoodId: string;
  let bAccountId: string;
  let bFoodId: string;
  let bCategoryId: string;
  let bTagId: string;
  let bBudgetId: string;
  let bRateId: string;
  let bDraftId: string;
  let bTxId: string;
  let ids: {
    accountId: string;
    txId: string;
    categoryId: string;
    tagId: string;
    budgetId: string;
    rateId: string;
    draftId: string;
  };
  let bBefore: BState;

  beforeAll(async () => {
    const testApp: TestIdentityApp = await createIdentityTestApp();
    app = testApp.app;
    server = testApp.server;
    config = testApp.config;
    pools = createIntegrationPools({ maxPoolSize: 4 });
    await resetLedgerTestState();

    userA = await signupLedgerUser({ server, config });
    userB = await signupLedgerUser({ server, config });
    aAccountId = (
      await insertAccountFixture(pools, userA.userId, { name: 'A Account', currency: 'LKR' })
    ).id;
    aFoodId = (await findBuiltinCategoryFixture(pools, userA.userId, 'expense_food')).id;
    bAccountId = (
      await insertAccountFixture(pools, userB.userId, {
        name: 'B Secret Account',
        currency: 'LKR',
        description: 'private',
      })
    ).id;
    bFoodId = (await findBuiltinCategoryFixture(pools, userB.userId, 'expense_food')).id;
    const bCategory = await insertCategoryFixture(pools, userB.userId, {
      name: 'B Secret Category',
      kind: 'EXPENSE',
    });
    bCategoryId = bCategory.id;
    const bTag = await insertTagFixture(pools, userB.userId, { name: 'B Secret Tag' });
    bTagId = bTag.id;

    const budget = await idempotentRequest(userB.client, 'POST', '/api/v1/budgets', {
      key: generateIdempotencyKey(),
      body: { month: '2026-03-01', categoryId: bCategoryId, limit: '100.00', currency: 'LKR' },
    });
    expect(budget.status).toBe(201);
    bBudgetId = (budget.body as { id: string }).id;

    const rate = await idempotentRequest(userB.client, 'POST', '/api/v1/rates/manual', {
      key: generateIdempotencyKey(),
      body: { base: 'USD', quote: 'LKR', date: '2024-02-02', rate: '250' },
    });
    expect(rate.status).toBe(201);
    bRateId = (rate.body as { id: string }).id;

    const draft = await idempotentRequest(userB.client, 'POST', '/api/v1/transaction-drafts', {
      key: generateIdempotencyKey(),
      body: { type: 'EXPENSE', amount: '20.00', payee: 'B Secret Draft' },
    });
    expect(draft.status).toBe(201);
    bDraftId = (draft.body as { id: string }).id;

    const txDate = addDays(localToday('UTC'), -1);
    const tx = await idempotentRequest(userB.client, 'POST', '/api/v1/transactions', {
      key: generateIdempotencyKey(),
      body: {
        type: 'EXPENSE',
        date: txDate,
        accountId: bAccountId,
        amount: '20.00',
        categories: [{ categoryId: bFoodId, amount: '20.00' }],
        payee: 'B Secret Payee',
        notes: 'B Secret Notes',
        tagIds: [bTagId],
      },
    });
    expect(tx.status).toBe(201);
    bTxId = (tx.body as { id: string }).id;

    ids = {
      accountId: bAccountId,
      txId: bTxId,
      categoryId: bCategoryId,
      tagId: bTagId,
      budgetId: bBudgetId,
      rateId: bRateId,
      draftId: bDraftId,
    };
    bBefore = await snapshotUserState(userB.userId, ids);
    expect(bBefore.account).toEqual({
      name: 'B Secret Account',
      status: 'ACTIVE',
      description: 'private',
    });
    expect(bBefore.transaction).toMatchObject({
      payee: 'B Secret Payee',
      notes: 'B Secret Notes',
      status: 'POSTED',
    });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  it('returns 404 for every foreign resource attempt across all eight resource types with no side effects', async () => {
    const today = localToday('UTC');
    const aBefore = await snapshotUserState(userA.userId, {
      accountId: aAccountId,
      txId: '00000000-0000-4000-8000-000000000000',
      categoryId: aFoodId,
      tagId: '00000000-0000-4000-8000-000000000000',
      budgetId: '00000000-0000-4000-8000-000000000000',
      rateId: '1',
      draftId: '00000000-0000-4000-8000-000000000000',
    });
    const aAuditBefore = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM audit_events WHERE actor_id = $1::uuid',
        [userA.userId],
      );
      return result.rows[0]?.count ?? 0;
    });

    // 1. Accounts: read, edit, delete, archive/unarchive, opening balance, references.
    expectNotFoundEnvelope(await userA.client.get(`/api/v1/accounts/${bAccountId}`));
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'PATCH', `/api/v1/accounts/${bAccountId}`, {
        key: generateIdempotencyKey(),
        body: { name: 'Hacked' },
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'DELETE', `/api/v1/accounts/${bAccountId}`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', `/api/v1/accounts/${bAccountId}/archive`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', `/api/v1/accounts/${bAccountId}/unarchive`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(
        userA.client,
        'PUT',
        `/api/v1/accounts/${bAccountId}/opening-balance`,
        {
          key: generateIdempotencyKey(),
          body: { openingBalance: { date: today, amount: '5.00' } },
        },
      ),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', '/api/v1/transactions', {
        key: generateIdempotencyKey(),
        body: {
          type: 'EXPENSE',
          date: today,
          accountId: bAccountId,
          amount: '1.00',
          categories: [{ categoryId: aFoodId, amount: '1.00' }],
        },
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', '/api/v1/transactions', {
        key: generateIdempotencyKey(),
        body: {
          type: 'TRANSFER',
          date: today,
          sourceAccountId: bAccountId,
          destinationAccountId: aAccountId,
          amount: '1.00',
        },
      }),
    );

    // 2. Transactions: read, reverse, correct, linked refund reference.
    expectNotFoundEnvelope(await userA.client.get(`/api/v1/transactions/${bTxId}`));
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', `/api/v1/transactions/${bTxId}/reverse`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', `/api/v1/transactions/${bTxId}/correct`, {
        key: generateIdempotencyKey(),
        body: {
          replacement: {
            type: 'EXPENSE',
            date: today,
            accountId: aAccountId,
            amount: '20.00',
            categories: [{ categoryId: aFoodId, amount: '20.00' }],
          },
        },
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', '/api/v1/transactions', {
        key: generateIdempotencyKey(),
        body: {
          type: 'REFUND',
          date: today,
          accountId: aAccountId,
          amount: '1.00',
          categories: [{ categoryId: aFoodId, amount: '1.00' }],
          originalTransactionId: bTxId,
        },
      }),
    );

    // 3. Categories: list isolation, edit, delete, archive/unarchive, reference in an entry and history filter.
    const aCategoryList = await userA.client.get('/api/v1/categories?includeArchived=true');
    expect(aCategoryList.status).toBe(200);
    expect(
      (aCategoryList.body as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).not.toContain(bCategoryId);
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', '/api/v1/categories', {
        key: generateIdempotencyKey(),
        body: { name: 'Child of B', kind: 'EXPENSE', parentId: bCategoryId },
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'PATCH', `/api/v1/categories/${bCategoryId}`, {
        key: generateIdempotencyKey(),
        body: { name: 'Hacked' },
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'DELETE', `/api/v1/categories/${bCategoryId}`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', `/api/v1/categories/${bCategoryId}/archive`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', `/api/v1/categories/${bCategoryId}/unarchive`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', '/api/v1/transactions', {
        key: generateIdempotencyKey(),
        body: {
          type: 'EXPENSE',
          date: today,
          accountId: aAccountId,
          amount: '1.00',
          categories: [{ categoryId: bCategoryId, amount: '1.00' }],
        },
      }),
    );
    expectNotFoundEnvelope(await userA.client.get(`/api/v1/transactions?categoryId=${bCategoryId}`));

    // 4. Tags: list isolation, rename, delete, archive/unarchive, attach in an entry and filter.
    const aTagListWithArchived = await userA.client.get('/api/v1/tags?includeArchived=true');
    expect(aTagListWithArchived.status).toBe(200);
    expect(
      (aTagListWithArchived.body as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).not.toContain(bTagId);
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'PATCH', `/api/v1/tags/${bTagId}`, {
        key: generateIdempotencyKey(),
        body: { name: 'Hacked' },
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'DELETE', `/api/v1/tags/${bTagId}`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', `/api/v1/tags/${bTagId}/archive`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', `/api/v1/tags/${bTagId}/unarchive`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', '/api/v1/transactions', {
        key: generateIdempotencyKey(),
        body: {
          type: 'EXPENSE',
          date: today,
          accountId: aAccountId,
          amount: '1.00',
          categories: [{ categoryId: aFoodId, amount: '1.00' }],
          tagIds: [bTagId],
        },
      }),
    );
    expectNotFoundEnvelope(await userA.client.get(`/api/v1/transactions?tagId=${bTagId}`));

    // 5. Budgets: edit and delete, and create referencing a foreign category.
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'POST', '/api/v1/budgets', {
        key: generateIdempotencyKey(),
        body: { month: '2026-04-01', categoryId: bCategoryId, limit: '50.00', currency: 'LKR' },
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'PATCH', `/api/v1/budgets/${bBudgetId}`, {
        key: generateIdempotencyKey(),
        body: { limit: '1.00' },
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'DELETE', `/api/v1/budgets/${bBudgetId}`, {
        key: generateIdempotencyKey(),
      }),
    );

    // 6. Manual rates: list/lookup isolation and delete.
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'DELETE', `/api/v1/rates/manual/${bRateId}`, {
        key: generateIdempotencyKey(),
      }),
    );
    const lookup = await userA.client.get('/api/v1/rates?base=USD&quote=LKR&date=2024-02-02');
    expect(lookup.status).toBe(404);
    expect((lookup.body as { error: { code: string } }).error.code).toBe('RATE_NOT_FOUND');
    const aRates = await userA.client.get('/api/v1/rates/manual');
    expect(aRates.status).toBe(200);
    expect(
      (aRates.body as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).not.toContain(bRateId);

    // 7. Drafts: read, replace, delete, post and list isolation.
    expectNotFoundEnvelope(await userA.client.get(`/api/v1/transaction-drafts/${bDraftId}`));
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'PUT', `/api/v1/transaction-drafts/${bDraftId}`, {
        key: generateIdempotencyKey(),
        body: { payee: 'Hacked' },
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(userA.client, 'DELETE', `/api/v1/transaction-drafts/${bDraftId}`, {
        key: generateIdempotencyKey(),
      }),
    );
    expectNotFoundEnvelope(
      await idempotentRequest(
        userA.client,
        'POST',
        `/api/v1/transaction-drafts/${bDraftId}/post`,
        { key: generateIdempotencyKey() },
      ),
    );
    const aDrafts = await userA.client.get('/api/v1/transaction-drafts');
    expect(aDrafts.status).toBe(200);
    expect(
      (aDrafts.body as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).not.toContain(bDraftId);

    // 8. Corrections: attempting a correction on B's transaction already returned 404 above and
    // must not have created any correction rows for either user.
    const aList = await userA.client.get('/api/v1/categories');
    expect(aList.status).toBe(200);
    expect(
      (aList.body as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).not.toContain(bCategoryId);
    const aBudgetList = await userA.client.get('/api/v1/budgets?month=2026-03-01');
    expect(aBudgetList.status).toBe(200);
    expect(
      (aBudgetList.body as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).not.toContain(bBudgetId);
    const aTagList = await userA.client.get('/api/v1/tags');
    expect(aTagList.status).toBe(200);
    expect(
      (aTagList.body as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).not.toContain(bTagId);

    // B's rows and A's financial rows are untouched; A wrote no audit events.
    const bAfter = await snapshotUserState(userB.userId, ids);
    expect(bAfter).toEqual(bBefore);
    const aAfter = await snapshotUserState(userA.userId, {
      accountId: aAccountId,
      txId: '00000000-0000-4000-8000-000000000000',
      categoryId: aFoodId,
      tagId: '00000000-0000-4000-8000-000000000000',
      budgetId: '00000000-0000-4000-8000-000000000000',
      rateId: '1',
      draftId: '00000000-0000-4000-8000-000000000000',
    });
    const aDomainTables = [
      'accounts',
      'ledger_accounts',
      'transactions',
      'postings',
      'categories',
      'tags',
      'budgets',
      'exchange_rates',
      'transaction_drafts',
      'corrections',
    ];
    for (const table of aDomainTables) {
      expect(aAfter.counts[table]).toBe(aBefore.counts[table]);
    }
    const aAuditAfter = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM audit_events WHERE actor_id = $1::uuid',
        [userA.userId],
      );
      return result.rows[0]?.count ?? 0;
    });
    expect(aAuditAfter).toBe(aAuditBefore);
  });
});
