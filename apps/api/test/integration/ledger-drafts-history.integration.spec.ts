import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { addDays, localToday } from '../../src/common/index.js';
import type { ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { createIntegrationPools, withOwnerClient } from './helpers.js';
import {
  createIdentityTestApp,
  type TestIdentityApp,
} from './identity-helpers.js';
import {
  findBuiltinCategoryFixture,
  generateIdempotencyKey,
  idempotentRequest,
  insertAccountFixture,
  insertCategoryFixture,
  insertTagFixture,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerClient,
  type LedgerTestUser,
} from './ledger-helpers.js';

interface DraftBody {
  id: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

interface TransactionBody {
  id: string;
  type: string;
  date: string;
  postedAt: string;
  postings: Array<{
    amount: string;
    currency: string;
    accountId?: string;
    categoryId?: string;
    system?: string;
  }>;
  payee: string | null;
  notes: string | null;
  tagIds: string[];
}

interface ListBody<T> {
  items: T[];
  nextCursor: string | null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ownerCount(
  table: string,
  userId: string,
): Promise<number> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${table} WHERE user_id = $1::uuid`,
      [userId],
    );
    return result.rows[0]?.count ?? 0;
  });
}

async function auditCount(userId: string, action: string): Promise<number> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit_events
        WHERE actor_id = $1::uuid AND action = $2`,
      [userId, action],
    );
    return result.rows[0]?.count ?? 0;
  });
}

function expectError(
  response: { status: number; body: unknown },
  status: number,
  code: string,
): void {
  expect(response.status).toBe(status);
  expect((response.body as { error: { code: string } }).error.code).toBe(code);
}

function expectValidationError(response: { status: number; body: unknown }): void {
  expectError(response, 422, 'VALIDATION_FAILED');
  const fields = (response.body as { error: { fields?: unknown[] } }).error.fields;
  expect(Array.isArray(fields)).toBe(true);
  expect((fields ?? []).length).toBeGreaterThan(0);
}

describe('transaction drafts and history search (PostgreSQL 16)', () => {
  let app: INestApplication;
  let server: Server;
  let config: ApiConfig;
  let pools: DatabasePools;

  beforeAll(async () => {
    const testApp: TestIdentityApp = await createIdentityTestApp();
    app = testApp.app;
    server = testApp.server;
    config = testApp.config;
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  describe('transaction drafts', () => {
    beforeEach(async () => {
      await resetLedgerTestState();
    });

    async function signup(): Promise<LedgerTestUser> {
      return signupLedgerUser({ server, config });
    }

    it('creates, gets, replaces and deletes drafts with idempotency, audit and no ledger effect', async () => {
      const user = await signup();
      const payload = {
        type: 'EXPENSE',
        amount: '12.50',
        payee: 'Cafe',
        notes: 'Lunch',
        tagIds: [],
      };
      const createKey = generateIdempotencyKey();
      const created = await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
        key: createKey,
        body: payload,
      });
      expect(created.status).toBe(201);
      const draft = created.body as DraftBody;
      expect(draft.id).toMatch(UUID_REGEX);
      expect(draft.data).toEqual(payload);
      expect(draft.expiresAt).toBe(
        new Date(new Date(draft.updatedAt).getTime() + 90 * 24 * 60 * 60 * 1000).toISOString(),
      );
      expect(created.headers['cache-control']).toBe('no-store');
      expect(await ownerCount('transaction_drafts', user.userId)).toBe(1);
      expect(await ownerCount('transactions', user.userId)).toBe(0);
      expect(await ownerCount('postings', user.userId)).toBe(0);
      expect(await auditCount(user.userId, 'ledger.draft.create')).toBe(1);
      const audit = await withOwnerClient(async (client) => {
        const res = await client.query<{
          target_type: string;
          target_id: string;
          outcome: string;
          request_id: string;
          metadata: Record<string, unknown>;
        }>(
          `SELECT target_type, target_id::text AS target_id, outcome,
                  request_id::text AS request_id, metadata
             FROM audit_events WHERE actor_id = $1::uuid AND action = 'ledger.draft.create'`,
          [user.userId],
        );
        return res.rows[0];
      });
      expect(audit).toMatchObject({
        target_type: 'transaction_draft',
        target_id: draft.id,
        outcome: 'SUCCESS',
        request_id: created.headers['x-request-id'],
        metadata: { scope: 'transaction_drafts.create' },
      });

      const replay = await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
        key: createKey,
        body: payload,
      });
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotency-replayed']).toBe('true');
      expect(replay.text).toBe(created.text);
      expect(await ownerCount('transaction_drafts', user.userId)).toBe(1);
      expect(await auditCount(user.userId, 'ledger.draft.create')).toBe(1);

      expectError(
        await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
          key: createKey,
          body: { ...payload, payee: 'Different' },
        }),
        409,
        'IDEMPOTENCY_KEY_REUSED',
      );
      expectError(
        await user.client.post('/api/v1/transaction-drafts', payload),
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
      );
      expectError(
        await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
          key: 'short',
          body: payload,
        }),
        400,
        'INVALID_IDEMPOTENCY_KEY',
      );

      const fetched = await user.client.get(`/api/v1/transaction-drafts/${draft.id}`);
      expect(fetched.status).toBe(200);
      expect(fetched.body).toEqual(draft);
      expectError(
        await user.client.get('/api/v1/transaction-drafts/00000000-0000-4000-8000-000000000000'),
        404,
        'NOT_FOUND',
      );
      expectError(
        await user.client.get('/api/v1/transaction-drafts/not-a-uuid'),
        404,
        'NOT_FOUND',
      );

      const replaceKey = generateIdempotencyKey();
      const newPayload = { type: 'INCOME', amount: '99.95', payee: 'Refreshed', tagIds: [] };
      const replaced = await idempotentRequest(
        user.client,
        'PUT',
        `/api/v1/transaction-drafts/${draft.id}`,
        { key: replaceKey, body: newPayload },
      );
      expect(replaced.status).toBe(200);
      const updated = replaced.body as DraftBody;
      expect(updated.id).toBe(draft.id);
      expect(updated.data).toEqual(newPayload);
      expect(updated.createdAt).toBe(draft.createdAt);
      expect(new Date(updated.updatedAt).getTime()).toBeGreaterThanOrEqual(
        new Date(draft.updatedAt).getTime(),
      );
      expect(updated.expiresAt).toBe(
        new Date(new Date(updated.updatedAt).getTime() + 90 * 24 * 60 * 60 * 1000).toISOString(),
      );
      expect(await auditCount(user.userId, 'ledger.draft.update')).toBe(1);
      const replaceReplay = await idempotentRequest(
        user.client,
        'PUT',
        `/api/v1/transaction-drafts/${draft.id}`,
        { key: replaceKey, body: newPayload },
      );
      expect(replaceReplay.status).toBe(200);
      expect(replaceReplay.headers['idempotency-replayed']).toBe('true');
      expect(replaceReplay.text).toBe(replaced.text);

      const deleteKey = generateIdempotencyKey();
      const removed = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/transaction-drafts/${draft.id}`,
        { key: deleteKey },
      );
      expect(removed.status).toBe(204);
      expect(removed.text).toBe('');
      const deleteReplay = await idempotentRequest(
        user.client,
        'DELETE',
        `/api/v1/transaction-drafts/${draft.id}`,
        { key: deleteKey },
      );
      expect(deleteReplay.status).toBe(204);
      expect(deleteReplay.text).toBe('');
      expect(deleteReplay.headers['idempotency-replayed']).toBe('true');
      expect(await ownerCount('transaction_drafts', user.userId)).toBe(0);
      expect(await auditCount(user.userId, 'ledger.draft.delete')).toBe(1);
      expectError(
        await user.client.get(`/api/v1/transaction-drafts/${draft.id}`),
        404,
        'NOT_FOUND',
      );
    });

    it('rejects structurally invalid draft payloads with 422 and oversized payloads with 413', async () => {
      const user = await signup();
      const longPayee = 'x'.repeat(121);
      const categoryId = '11111111-1111-4111-8111-111111111111';
      const tagId = '22222222-2222-4222-8222-222222222222';
      const invalidBodies: unknown[] = [
        [],
        { type: 'OPENING_BALANCE' },
        { type: 'EXPENSE', date: '2026-02-30' },
        { type: 'EXPENSE', accountId: 'not-a-uuid' },
        { type: 'EXPENSE', amount: '-1.00' },
        { type: 'EXPENSE', amount: '0' },
        { type: 'EXPENSE', amount: '1.23456' },
        { type: 'EXPENSE', fee: '-0.01' },
        { type: 'EXPENSE', categories: [] },
        { type: 'EXPENSE', categories: [{ categoryId, amount: '1.00' }, { categoryId, amount: '2.00' }] },
        { type: 'EXPENSE', categories: [{ categoryId, amount: '1.00', extra: true }] },
        { type: 'EXPENSE', tagIds: [tagId, tagId] },
        { type: 'EXPENSE', tagIds: ['bad'] },
        { type: 'EXPENSE', payee: longPayee },
        { type: 'EXPENSE', bogus: true },
        { type: 'INCOME', sourceAccountId: '33333333-3333-4333-8333-333333333333' },
      ];
      for (const body of invalidBodies) {
        const res = await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
          key: generateIdempotencyKey(),
          body,
        });
        expectValidationError(res);
      }
      expect(await ownerCount('transaction_drafts', user.userId)).toBe(0);

      const tagIds: string[] = [];
      for (let i = 1; i <= 430; i += 1) {
        tagIds.push(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
      }
      const oversized = await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
        key: generateIdempotencyKey(),
        body: { tagIds },
      });
      expectError(oversized, 413, 'PAYLOAD_TOO_LARGE');
      expect(await ownerCount('transaction_drafts', user.userId)).toBe(0);
    });

    it('paginates unexpired drafts newest-updated first and treats expired drafts as gone', async () => {
      const user = await signup();
      const ids: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const res = await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
          key: generateIdempotencyKey(),
          body: { payee: `Draft ${String(i)}`, amount: '5.00' },
        });
        expect(res.status).toBe(201);
        ids.push((res.body as DraftBody).id);
      }
      await withOwnerClient(async (client) => {
        await client.query(
          `UPDATE transaction_drafts SET updated_at = now() - interval '3 minutes' WHERE id = $1::uuid`,
          [ids[0]],
        );
        await client.query(
          `UPDATE transaction_drafts SET updated_at = now() - interval '2 minutes' WHERE id = $1::uuid`,
          [ids[1]],
        );
        await client.query(
          `UPDATE transaction_drafts SET updated_at = now() - interval '1 minute' WHERE id = $1::uuid`,
          [ids[2]],
        );
      });
      const first = await user.client.get('/api/v1/transaction-drafts?limit=2');
      expect(first.status).toBe(200);
      const firstBody = first.body as ListBody<DraftBody>;
      expect(firstBody.items.map((item) => item.id)).toEqual([ids[2], ids[1]]);
      expect(typeof firstBody.nextCursor).toBe('string');
      const second = await user.client.get(
        `/api/v1/transaction-drafts?limit=2&cursor=${String(firstBody.nextCursor)}`,
      );
      expect(second.status).toBe(200);
      const secondBody = second.body as ListBody<DraftBody>;
      expect(secondBody.items.map((item) => item.id)).toEqual([ids[0]]);
      expect(secondBody.nextCursor).toBeNull();

      for (const query of ['limit=0', 'limit=101', 'limit=abc', 'limit=1.5', 'extra=1']) {
        expectValidationError(await user.client.get(`/api/v1/transaction-drafts?${query}`));
      }
      for (const cursor of ['!!!', 'a', Buffer.from('{}').toString('base64url'), 'abc_def']) {
        expectError(
          await user.client.get(
            `/api/v1/transaction-drafts?cursor=${encodeURIComponent(cursor)}`,
          ),
          400,
          'INVALID_CURSOR',
        );
      }

      await withOwnerClient(async (client) => {
        await client.query(
          `UPDATE transaction_drafts SET updated_at = now() - interval '91 days' WHERE id = $1::uuid`,
          [ids[1]],
        );
        await client.query(
          `UPDATE transaction_drafts SET updated_at = now() - interval '90 days' WHERE id = $1::uuid`,
          [ids[2]],
        );
        await client.query(
          `UPDATE transaction_drafts SET updated_at = now() - interval '89 days' WHERE id = $1::uuid`,
          [ids[0]],
        );
      });
      const list = await user.client.get('/api/v1/transaction-drafts');
      expect(list.status).toBe(200);
      expect((list.body as ListBody<DraftBody>).items.map((item) => item.id)).toEqual([ids[0]]);
      for (const expiredId of [ids[1], ids[2]]) {
        expectError(
          await user.client.get(`/api/v1/transaction-drafts/${expiredId}`),
          404,
          'NOT_FOUND',
        );
        expectError(
          await idempotentRequest(user.client, 'PUT', `/api/v1/transaction-drafts/${expiredId}`, {
            key: generateIdempotencyKey(),
            body: { payee: 'Expired edit' },
          }),
          404,
          'NOT_FOUND',
        );
        expectError(
          await idempotentRequest(
            user.client,
            'DELETE',
            `/api/v1/transaction-drafts/${expiredId}`,
            { key: generateIdempotencyKey() },
          ),
          404,
          'NOT_FOUND',
        );
        expectError(
          await idempotentRequest(
            user.client,
            'POST',
            `/api/v1/transaction-drafts/${expiredId}/post`,
            { key: generateIdempotencyKey() },
          ),
          404,
          'NOT_FOUND',
        );
      }
    });

    it('posts a draft atomically, removes it, audits and replays the stored response', async () => {
      const user = await signup();
      const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
      const tag = await insertTagFixture(pools, user.userId);
      const date = addDays(localToday('UTC'), -1);
      const payload = {
        type: 'EXPENSE',
        date,
        accountId: account.id,
        amount: '25.50',
        categories: [{ categoryId: food.id, amount: '25.50' }],
        payee: 'Cafe',
        notes: 'Lunch',
        tagIds: [tag.id],
      };
      const createRes = await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
        key: generateIdempotencyKey(),
        body: payload,
      });
      expect(createRes.status).toBe(201);
      const draftId = (createRes.body as DraftBody).id;
      expect(await ownerCount('transactions', user.userId)).toBe(0);

      const postKey = generateIdempotencyKey();
      const posted = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/transaction-drafts/${draftId}/post`,
        { key: postKey },
      );
      expect(posted.status).toBe(201);
      const tx = posted.body as TransactionBody;
      expect(tx).toMatchObject({
        type: 'EXPENSE',
        date,
        payee: 'Cafe',
        notes: 'Lunch',
        tagIds: [tag.id],
      });
      expect(tx.postings).toHaveLength(2);
      expect(tx.postings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ accountId: account.id, amount: '-25.50', currency: 'LKR' }),
          expect.objectContaining({ categoryId: food.id, amount: '25.50', currency: 'LKR' }),
        ]),
      );
      expect(await ownerCount('transaction_drafts', user.userId)).toBe(0);
      expect(await ownerCount('transactions', user.userId)).toBe(1);
      expect(await ownerCount('postings', user.userId)).toBe(2);
      expect(await auditCount(user.userId, 'ledger.draft.post')).toBe(1);
      const draftPostAudit = await withOwnerClient(async (client) => {
        const res = await client.query<{
          target_type: string;
          target_id: string;
          request_id: string;
        }>(
          `SELECT target_type, target_id::text AS target_id, request_id::text AS request_id
             FROM audit_events WHERE actor_id = $1::uuid AND action = 'ledger.draft.post'`,
          [user.userId],
        );
        return res.rows[0];
      });
      expect(draftPostAudit).toEqual({
        target_type: 'transaction_draft',
        target_id: draftId,
        request_id: posted.headers['x-request-id'],
      });
      expectError(
        await user.client.get(`/api/v1/transaction-drafts/${draftId}`),
        404,
        'NOT_FOUND',
      );

      const replay = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/transaction-drafts/${draftId}/post`,
        { key: postKey },
      );
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotency-replayed']).toBe('true');
      expect(replay.text).toBe(posted.text);
      expect(await ownerCount('transactions', user.userId)).toBe(1);
      expect(await auditCount(user.userId, 'ledger.draft.post')).toBe(1);

      expectError(
        await idempotentRequest(
          user.client,
          'POST',
          `/api/v1/transaction-drafts/${draftId}/post`,
          { key: generateIdempotencyKey() },
        ),
        404,
        'NOT_FOUND',
      );
      expect(await ownerCount('transactions', user.userId)).toBe(1);
    });

    it('leaves a stale or incomplete draft intact when posting fails with a 4xx', async () => {
      const user = await signup();
      const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
      const date = addDays(localToday('UTC'), -1);
      const incomplete = {
        type: 'EXPENSE',
        accountId: account.id,
        amount: '5.00',
        categories: [{ categoryId: food.id, amount: '5.00' }],
      };
      const created = await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
        key: generateIdempotencyKey(),
        body: incomplete,
      });
      expect(created.status).toBe(201);
      const draftId = (created.body as DraftBody).id;
      const failedKey = generateIdempotencyKey();
      const failed = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/transaction-drafts/${draftId}/post`,
        { key: failedKey },
      );
      expectValidationError(failed);
      expect((await user.client.get(`/api/v1/transaction-drafts/${draftId}`)).status).toBe(200);
      const failedReplay = await idempotentRequest(
        user.client,
        'POST',
        `/api/v1/transaction-drafts/${draftId}/post`,
        { key: failedKey },
      );
      expect(failedReplay.status).toBe(422);
      expect(failedReplay.headers['idempotency-replayed']).toBe('true');
      expect(failedReplay.text).toBe(failed.text);

      const completed = {
        ...incomplete,
        date,
      };
      const replaced = await idempotentRequest(
        user.client,
        'PUT',
        `/api/v1/transaction-drafts/${draftId}`,
        { key: generateIdempotencyKey(), body: completed },
      );
      expect(replaced.status).toBe(200);
      await withOwnerClient(async (client) => {
        await client.query(
          `UPDATE accounts SET status = 'ARCHIVED' WHERE user_id = $1::uuid AND id = $2::uuid`,
          [user.userId, account.id],
        );
      });
      expectError(
        await idempotentRequest(
          user.client,
          'POST',
          `/api/v1/transaction-drafts/${draftId}/post`,
          { key: generateIdempotencyKey() },
        ),
        409,
        'ACCOUNT_ARCHIVED',
      );
      expect((await user.client.get(`/api/v1/transaction-drafts/${draftId}`)).status).toBe(200);
      expect(await ownerCount('transactions', user.userId)).toBe(0);
      expect(await auditCount(user.userId, 'ledger.draft.post')).toBe(0);

      const foreignDraft = await idempotentRequest(
        user.client,
        'POST',
        '/api/v1/transaction-drafts',
        {
          key: generateIdempotencyKey(),
          body: {
            type: 'EXPENSE',
            date,
            accountId: '99999999-9999-4999-8999-999999999999',
            amount: '1.00',
            categories: [{ categoryId: food.id, amount: '1.00' }],
          },
        },
      );
      expect(foreignDraft.status).toBe(201);
      expectError(
        await idempotentRequest(
          user.client,
          'POST',
          `/api/v1/transaction-drafts/${(foreignDraft.body as DraftBody).id}/post`,
          { key: generateIdempotencyKey() },
        ),
        404,
        'NOT_FOUND',
      );
    });
  });

  describe('history search (GET /transactions)', () => {
    interface HistoryFixture {
      userA: LedgerTestUser;
      userB: LedgerTestUser;
      accountCashA: { id: string };
      accountCashB: { id: string };
      accountUsd: { id: string };
      food: { id: string };
      childFood: { id: string };
      salary: { id: string };
      tagA: { id: string };
      tagB: { id: string };
      bAccount: { id: string };
      bCategory: { id: string };
      bTag: { id: string };
      tx: Record<string, string>;
    }

    let fixture: HistoryFixture;
    let today: string;
    let dates: { d5: string; d3: string; d2: string; d1: string };

    beforeAll(async () => {
      await resetLedgerTestState();
      const userA = await signupLedgerUser({ server, config });
      const userB = await signupLedgerUser({ server, config });
      const accountCashA = await insertAccountFixture(pools, userA.userId, {
        name: 'Cash A',
        currency: 'LKR',
      });
      const accountCashB = await insertAccountFixture(pools, userA.userId, {
        name: 'Cash B',
        currency: 'LKR',
      });
      const accountUsd = await insertAccountFixture(pools, userA.userId, {
        name: 'USD Wallet',
        type: 'EWALLET',
        currency: 'USD',
      });
      const food = await findBuiltinCategoryFixture(pools, userA.userId, 'expense_food');
      const childFood = await insertCategoryFixture(pools, userA.userId, {
        name: 'Snacks',
        kind: 'EXPENSE',
        parentId: food.id,
      });
      const salary = await findBuiltinCategoryFixture(pools, userA.userId, 'income_salary');
      const tagA = await insertTagFixture(pools, userA.userId, { name: 'TagA' });
      const tagB = await insertTagFixture(pools, userA.userId, { name: 'TagB' });
      const bAccount = await insertAccountFixture(pools, userB.userId, { currency: 'LKR' });
      const bCategory = await insertCategoryFixture(pools, userB.userId, {
        name: 'B Category',
        kind: 'EXPENSE',
      });
      const bTag = await insertTagFixture(pools, userB.userId, { name: 'BTag' });
      today = localToday('UTC');
      dates = {
        d5: addDays(today, -5),
        d3: addDays(today, -3),
        d2: addDays(today, -2),
        d1: addDays(today, -1),
      };
      const tx: Record<string, string> = {};
      const post = async (
        key: string,
        body: Record<string, unknown>,
        sleep = false,
      ): Promise<string> => {
        if (sleep) await new Promise((resolve) => setTimeout(resolve, 8));
        const res = await idempotentRequest(userA.client, 'POST', '/api/v1/transactions', {
          key: generateIdempotencyKey(),
          body,
        });
        expect(res.status).toBe(201);
        tx[key] = (res.body as TransactionBody).id;
        return tx[key] as string;
      };
      await post('t1', {
        type: 'EXPENSE',
        date: dates.d5,
        accountId: accountCashA.id,
        amount: '100.00',
        categories: [{ categoryId: food.id, amount: '100.00' }],
        payee: 'Cafe 50%_off',
        notes: 'Lunch \\ special',
        tagIds: [tagA.id],
      });
      await post('t2', {
        type: 'EXPENSE',
        date: dates.d3,
        accountId: accountCashA.id,
        amount: '25.00',
        categories: [{ categoryId: childFood.id, amount: '25.00' }],
        payee: 'Shop',
        tagIds: [tagB.id],
      });
      await post('t3', {
        type: 'INCOME',
        date: dates.d2,
        accountId: accountCashA.id,
        amount: '500.00',
        categories: [{ categoryId: salary.id, amount: '500.00' }],
        payee: 'Employer',
      });
      await post(
        't4',
        {
          type: 'TRANSFER',
          date: dates.d1,
          sourceAccountId: accountCashA.id,
          destinationAccountId: accountCashB.id,
          amount: '50.00',
          payee: 'Transfer',
        },
        true,
      );
      await post(
        't5',
        {
          type: 'EXPENSE',
          date: dates.d1,
          accountId: accountUsd.id,
          amount: '10.00',
          categories: [{ categoryId: food.id, amount: '10.00' }],
          payee: 'Amazon',
        },
        true,
      );
      await post(
        't6',
        {
          type: 'EXPENSE',
          date: dates.d1,
          accountId: accountCashA.id,
          amount: '7.00',
          categories: [{ categoryId: food.id, amount: '7.00' }],
          payee: 'Corner',
          notes: 'coffee',
        },
        true,
      );
      const bTx = await idempotentRequest(userB.client, 'POST', '/api/v1/transactions', {
        key: generateIdempotencyKey(),
        body: {
          type: 'EXPENSE',
          date: dates.d1,
          accountId: bAccount.id,
          amount: '3.00',
          categories: [{ categoryId: bCategory.id, amount: '3.00' }],
          payee: 'Secret B Payee',
          tagIds: [bTag.id],
        },
      });
      expect(bTx.status).toBe(201);
      fixture = {
        userA,
        userB,
        accountCashA,
        accountCashB,
        accountUsd,
        food,
        childFood,
        salary,
        tagA,
        tagB,
        bAccount,
        bCategory,
        bTag,
        tx,
      };
    });

    async function list(
      query = '',
      client: LedgerClient = fixture.userA.client,
    ): Promise<{ status: number; body: unknown }> {
      const res = await client.get(`/api/v1/transactions${query === '' ? '' : `?${query}`}`);
      return { status: res.status, body: res.body };
    }

    function idsOf(body: unknown): string[] {
      return (body as ListBody<TransactionBody>).items.map((item) => item.id);
    }

    it('lists only the user posted transactions in contract order and applies date and type filters', async () => {
      const all = await list();
      expect(all.status).toBe(200);
      const allIds = idsOf(all.body);
      expect(allIds).toHaveLength(6);
      expect(new Set(allIds)).toEqual(
        new Set([fixture.tx['t1'], fixture.tx['t2'], fixture.tx['t3'], fixture.tx['t4'], fixture.tx['t5'], fixture.tx['t6']]),
      );
      const items = (all.body as ListBody<TransactionBody>).items;
      for (let i = 1; i < items.length; i += 1) {
        const prev = items[i - 1] as TransactionBody;
        const cur = items[i] as TransactionBody;
        const prevKey = [prev.date, prev.postedAt, prev.id];
        const curKey = [cur.date, cur.postedAt, cur.id];
        expect(prevKey >= curKey).toBe(true);
      }
      expect(allIds[0]).toBe(fixture.tx['t6']);

      const bList = await list('', fixture.userB.client);
      expect(bList.status).toBe(200);
      expect((bList.body as ListBody<TransactionBody>).items).toHaveLength(1);
      expect(allIds).not.toContain(
        (bList.body as ListBody<TransactionBody>).items[0]?.id,
      );

      const range = await list(`from=${dates.d3}&to=${dates.d1}&limit=100`);
      expect(idsOf(range.body).sort()).toEqual(
        [fixture.tx['t2'], fixture.tx['t3'], fixture.tx['t4'], fixture.tx['t5'], fixture.tx['t6']].sort(),
      );
      const exactDay = await list(`from=${dates.d1}&to=${dates.d1}&limit=100`);
      expect(idsOf(exactDay.body).sort()).toEqual(
        [fixture.tx['t4'], fixture.tx['t5'], fixture.tx['t6']].sort(),
      );
      expect(idsOf((await list('type=EXPENSE&limit=100')).body).sort()).toEqual(
        [fixture.tx['t1'], fixture.tx['t2'], fixture.tx['t5'], fixture.tx['t6']].sort(),
      );
      expect(idsOf((await list('type=REFUND')).body)).toEqual([]);
      expect(idsOf((await list('type=TRANSFER')).body)).toEqual([fixture.tx['t4']]);
      expect(idsOf((await list('type=OPENING_BALANCE')).body)).toEqual([]);

      expectError(await list(`from=${dates.d1}&to=${dates.d5}`), 422, 'VALIDATION_FAILED');
      expectError(await list(`from=2026-2-3`), 422, 'VALIDATION_FAILED');
      expectError(await list(`to=${addDays(today, 1)}`), 422, 'DATE_OUT_OF_RANGE');
      expectError(await list('from=1999-12-31'), 422, 'DATE_OUT_OF_RANGE');
      expectError(await list('type=BOGUS'), 422, 'VALIDATION_FAILED');
      expectError(await list('unknown=1'), 422, 'VALIDATION_FAILED');
    });

    it('filters by owned account, category subtree and tag and returns 404 for foreign or missing ids', async () => {
      expect(idsOf((await list(`accountId=${fixture.accountCashA.id}&limit=100`)).body).sort()).toEqual(
        [fixture.tx['t1'], fixture.tx['t2'], fixture.tx['t3'], fixture.tx['t4'], fixture.tx['t6']].sort(),
      );
      expect(idsOf((await list(`accountId=${fixture.accountCashB.id}&limit=100`)).body)).toEqual([
        fixture.tx['t4'],
      ]);
      expect(idsOf((await list(`categoryId=${fixture.food.id}&limit=100`)).body).sort()).toEqual(
        [fixture.tx['t1'], fixture.tx['t2'], fixture.tx['t5'], fixture.tx['t6']].sort(),
      );
      expect(idsOf((await list(`tagId=${fixture.tagA.id}`)).body)).toEqual([fixture.tx['t1']]);
      expect(idsOf((await list(`tagId=${fixture.tagB.id}`)).body)).toEqual([fixture.tx['t2']]);
      expect(
        idsOf(
          (
            await list(
              `accountId=${fixture.accountCashA.id}&categoryId=${fixture.food.id}&tagId=${fixture.tagA.id}`,
            )
          ).body,
        ),
      ).toEqual([fixture.tx['t1']]);

      expectError(await list(`accountId=${fixture.bAccount.id}`), 404, 'NOT_FOUND');
      expectError(await list(`categoryId=${fixture.bCategory.id}`), 404, 'NOT_FOUND');
      expectError(await list(`tagId=${fixture.bTag.id}`), 404, 'NOT_FOUND');
      const missing = '99999999-9999-4999-8999-999999999999';
      expectError(await list(`accountId=${missing}`), 404, 'NOT_FOUND');
      expectError(await list(`categoryId=${missing}`), 404, 'NOT_FOUND');
      expectError(await list(`tagId=${missing}`), 404, 'NOT_FOUND');
      expectError(await list('accountId=not-a-uuid'), 422, 'VALIDATION_FAILED');
    });

    it('compares absolute account-posting amounts in the required currency', async () => {
      expect(idsOf((await list('currency=LKR&limit=100')).body).sort()).toEqual(
        [fixture.tx['t1'], fixture.tx['t2'], fixture.tx['t3'], fixture.tx['t4'], fixture.tx['t6']].sort(),
      );
      expect(idsOf((await list('currency=USD&limit=100')).body)).toEqual([fixture.tx['t5']]);
      expect(idsOf((await list('currency=USD&minAmount=10&maxAmount=10')).body)).toEqual([
        fixture.tx['t5'],
      ]);
      expect(idsOf((await list('currency=USD&minAmount=11')).body)).toEqual([]);
      expect(idsOf((await list('currency=LKR&minAmount=50&limit=100')).body).sort()).toEqual(
        [fixture.tx['t1'], fixture.tx['t3'], fixture.tx['t4']].sort(),
      );
      expect(idsOf((await list('currency=LKR&maxAmount=25&limit=100')).body).sort()).toEqual(
        [fixture.tx['t2'], fixture.tx['t6']].sort(),
      );
      expect(idsOf((await list('currency=LKR&minAmount=25&maxAmount=50&limit=100')).body).sort()).toEqual(
        [fixture.tx['t2'], fixture.tx['t4']].sort(),
      );

      expectError(await list('minAmount=1.00'), 422, 'VALIDATION_FAILED');
      expectError(await list('currency=LKR&minAmount=1.234'), 422, 'VALIDATION_FAILED');
      expectError(await list('currency=LKR&minAmount=-1'), 422, 'VALIDATION_FAILED');
      expectError(await list('currency=LKR&minAmount=10&maxAmount=5'), 422, 'VALIDATION_FAILED');
      expectError(await list('currency=XYZ&minAmount=1'), 422, 'VALIDATION_FAILED');
      expectError(await list('currency=JPY&minAmount=1.5'), 422, 'VALIDATION_FAILED');
    });

    it('matches q literally and case-insensitively across payee, notes, category and tag names', async () => {
      const q = async (value: string): Promise<string[]> =>
        idsOf((await list(`q=${encodeURIComponent(value)}&limit=100`)).body);
      expect(await q('cafe')).toEqual([fixture.tx['t1']]);
      expect(await q('  CAFE  ')).toEqual([fixture.tx['t1']]);
      expect(await q('50%_off')).toEqual([fixture.tx['t1']]);
      expect(await q('%')).toEqual([fixture.tx['t1']]);
      expect(await q('_')).toEqual([fixture.tx['t1']]);
      expect(await q('\\')).toEqual([fixture.tx['t1']]);
      expect(await q('special')).toEqual([fixture.tx['t1']]);
      expect(await q('TagA')).toEqual([fixture.tx['t1']]);
      expect(await q('taga')).toEqual([fixture.tx['t1']]);
      expect(await q('Snacks')).toEqual([fixture.tx['t2']]);
      expect((await q('Food')).sort()).toEqual(
        [fixture.tx['t1'], fixture.tx['t5'], fixture.tx['t6']].sort(),
      );
      expect(await q('does-not-exist')).toEqual([]);
      expect(await q('Secret B Payee')).toEqual([]);
      expectError(await list(`q=${'a'.repeat(121)}`), 422, 'VALIDATION_FAILED');
      expectError(await list('q=a&q=b'), 422, 'VALIDATION_FAILED');
    });

    it('paginates with an opaque cursor over (effective_date DESC, posted_at DESC, id DESC)', async () => {
      const allIds = idsOf((await list('limit=100')).body);
      const collected: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const query: string =
          cursor === null ? 'limit=2' : `limit=2&cursor=${encodeURIComponent(cursor)}`;
        const res = await list(query);
        expect(res.status).toBe(200);
        const body = res.body as ListBody<TransactionBody>;
        collected.push(...body.items.map((item) => item.id));
        cursor = body.nextCursor;
        if (cursor === null) break;
      }
      expect(collected).toEqual(allIds);
      expect(new Set(collected).size).toBe(allIds.length);

      const filteredFirst = await list(
        `currency=LKR&from=${dates.d3}&limit=1`,
      );
      const filteredBody = filteredFirst.body as ListBody<TransactionBody>;
      expect(filteredBody.items).toHaveLength(1);
      expect(typeof filteredBody.nextCursor).toBe('string');
      const filteredSecond = await list(
        `currency=LKR&from=${dates.d3}&limit=10&cursor=${encodeURIComponent(String(filteredBody.nextCursor))}`,
      );
      const expectedFiltered = idsOf(
        (await list(`currency=LKR&from=${dates.d3}&limit=100`)).body,
      );
      expect([
        ...filteredBody.items.map((item) => item.id),
        ...(filteredSecond.body as ListBody<TransactionBody>).items.map((item) => item.id),
      ]).toEqual(expectedFiltered);

      for (const query of ['limit=0', 'limit=101', 'limit=abc', 'extra=1']) {
        expectValidationError(await list(query));
      }
      for (const bad of [
        '!!!',
        'abc',
        Buffer.from('{}').toString('base64url'),
        Buffer.from(JSON.stringify({ d: dates.d1, p: 'not-a-time', i: fixture.tx['t1'] })).toString(
          'base64url',
        ),
      ]) {
        expectError(await list(`cursor=${encodeURIComponent(bad)}`), 400, 'INVALID_CURSOR');
      }
    });
  });
});
