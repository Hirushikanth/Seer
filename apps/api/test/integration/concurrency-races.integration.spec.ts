import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { localToday } from '../../src/common/index.js';
import type { ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { createIntegrationPools, withOwnerClient } from './helpers.js';
import {
  cookieValue,
  createIdentityTestApp,
  findSetCookie,
  signin,
  type SignedUpUser,
  type TestIdentityApp,
} from './identity-helpers.js';
import {
  createLedgerClient,
  findBuiltinCategoryFixture,
  generateIdempotencyKey,
  idempotentRequest,
  insertAccountFixture,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerClient,
  type LedgerTestUser,
} from './ledger-helpers.js';

interface RaceApp {
  app: INestApplication;
  server: Server;
  config: ApiConfig;
}

async function ownerCountWhere(
  table: string,
  where: string,
  params: unknown[],
): Promise<number> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${table} WHERE ${where}`,
      params,
    );
    return result.rows[0]?.count ?? 0;
  });
}

function expectStatus(response: { status: number }, status: number): void {
  expect(response.status).toBe(status);
}

function errorCode(response: { body: unknown }): string | undefined {
  return (response.body as { error?: { code?: string } }).error?.code;
}

describe('application-level concurrency races (PostgreSQL 16)', () => {
  let raceApp: RaceApp;
  let pools: DatabasePools;

  beforeAll(async () => {
    const testApp: TestIdentityApp = await createIdentityTestApp();
    raceApp = { app: testApp.app, server: testApp.server, config: testApp.config };
    pools = createIntegrationPools({ maxPoolSize: 6 });
  });

  afterAll(async () => {
    await raceApp.app.close();
    await pools.end();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  async function signInClient(user: LedgerTestUser): Promise<LedgerClient> {
    const response = await signin(
      raceApp.server,
      raceApp.config,
      user.username,
      user.password,
    );
    expect(response.status).toBe(200);
    const setCookie = findSetCookie(response, '__Host-seer_session');
    if (setCookie === undefined) throw new Error('sign-in did not set session cookie');
    const token = cookieValue(setCookie);
    const body = response.body as { csrfToken: string };
    const signedUp: SignedUpUser = {
      username: user.username,
      password: user.password,
      userId: user.userId,
      token,
      cookie: `__Host-seer_session=${token}`,
      csrf: body.csrfToken,
      recoveryCodes: [],
      response,
    };
    return createLedgerClient(raceApp.server, raceApp.config, signedUp);
  }

  async function setupUser(): Promise<{
    user: LedgerTestUser;
    second: LedgerClient;
    accountId: string;
    foodId: string;
    today: string;
  }> {
    const user = await signupLedgerUser(raceApp);
    const second = await signInClient(user);
    const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const today = localToday('UTC');
    return { user, second, accountId: account.id, foodId: food.id, today };
  }

  async function postPurchase(
    client: LedgerClient,
    input: { accountId: string; foodId: string; today: string; amount: string },
  ): Promise<string> {
    const response = await idempotentRequest(client, 'POST', '/api/v1/transactions', {
      key: generateIdempotencyKey(),
      body: {
        type: 'EXPENSE',
        date: input.today,
        accountId: input.accountId,
        amount: input.amount,
        categories: [{ categoryId: input.foodId, amount: input.amount }],
        payee: 'Purchase',
      },
    });
    expectStatus(response, 201);
    return (response.body as { id: string }).id;
  }

  it('runs two simultaneous linked refunds against one purchase: one succeeds, the loser gets REFUND_EXCEEDS_REMAINING', async () => {
    const { user, second, accountId, foodId, today } = await setupUser();
    const purchaseId = await postPurchase(user.client, {
      accountId,
      foodId,
      today,
      amount: '100.00',
    });
    const refundBody = {
      type: 'REFUND',
      date: today,
      accountId,
      amount: '100.00',
      categories: [{ categoryId: foodId, amount: '100.00' }],
      originalTransactionId: purchaseId,
    };
    const [left, right] = await Promise.all([
      idempotentRequest(user.client, 'POST', '/api/v1/transactions', {
        key: generateIdempotencyKey(),
        body: refundBody,
      }),
      idempotentRequest(second, 'POST', '/api/v1/transactions', {
        key: generateIdempotencyKey(),
        body: refundBody,
      }),
    ]);
    const responses = [left, right];
    const winners = responses.filter((response) => response.status === 201);
    const losers = responses.filter((response) => response.status !== 201);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const loser = losers[0];
    expectStatus(loser as { status: number }, 422);
    expect(errorCode(loser as { body: unknown })).toBe('REFUND_EXCEEDS_REMAINING');
    expect(responses.every((response) => response.status < 500)).toBe(true);

    expect(
      await ownerCountWhere('transactions', 'user_id = $1::uuid', [user.userId]),
    ).toBe(2);
    expect(
      await ownerCountWhere('transactions', "user_id = $1::uuid AND type = 'REFUND'", [
        user.userId,
      ]),
    ).toBe(1);
    expect(await ownerCountWhere('postings', 'user_id = $1::uuid', [user.userId])).toBe(4);
    expect(
      await ownerCountWhere(
        'audit_events',
        "actor_id = $1::uuid AND action = 'ledger.transaction.refund'",
        [user.userId],
      ),
    ).toBe(1);
    expect(
      await ownerCountWhere(
        'audit_events',
        "actor_id = $1::uuid AND action = 'ledger.transaction.post'",
        [user.userId],
      ),
    ).toBe(1);
    // purchase key + winning refund key + stored 422 failure key.
    expect(
      await ownerCountWhere('idempotency_keys', 'user_id = $1::uuid', [user.userId]),
    ).toBe(3);
    expect(
      await ownerCountWhere(
        'idempotency_keys',
        'user_id = $1::uuid AND response_status = 422',
        [user.userId],
      ),
    ).toBe(1);
  });

  it('runs two simultaneous reversals of one transaction: one wins, the loser gets ALREADY_REVERSED', async () => {
    const { user, second, accountId, foodId, today } = await setupUser();
    const purchaseId = await postPurchase(user.client, {
      accountId,
      foodId,
      today,
      amount: '40.00',
    });
    const [left, right] = await Promise.all([
      idempotentRequest(user.client, 'POST', `/api/v1/transactions/${purchaseId}/reverse`, {
        key: generateIdempotencyKey(),
      }),
      idempotentRequest(second, 'POST', `/api/v1/transactions/${purchaseId}/reverse`, {
        key: generateIdempotencyKey(),
      }),
    ]);
    const responses = [left, right];
    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    const loser = responses.find((response) => response.status !== 201);
    expect(loser).toBeDefined();
    expectStatus(loser as { status: number }, 409);
    expect(errorCode(loser as { body: unknown })).toBe('ALREADY_REVERSED');
    expect(responses.every((response) => response.status < 500)).toBe(true);

    expect(
      await ownerCountWhere('transactions', 'user_id = $1::uuid', [user.userId]),
    ).toBe(2);
    expect(
      await ownerCountWhere(
        'transactions',
        "user_id = $1::uuid AND type = 'REVERSAL' AND original_transaction_id = $2::uuid",
        [user.userId, purchaseId],
      ),
    ).toBe(1);
    expect(await ownerCountWhere('postings', 'user_id = $1::uuid', [user.userId])).toBe(4);
    expect(
      await ownerCountWhere(
        'audit_events',
        "actor_id = $1::uuid AND action = 'ledger.transaction.post'",
        [user.userId],
      ),
    ).toBe(2);
    expect(
      await ownerCountWhere('idempotency_keys', 'user_id = $1::uuid', [user.userId]),
    ).toBe(3);
    expect(
      await ownerCountWhere(
        'idempotency_keys',
        'user_id = $1::uuid AND response_status = 409',
        [user.userId],
      ),
    ).toBe(1);
  });

  it('races posting against account archive in both orders with a clean loser and no partial state', async () => {
    const { user } = await setupUser();
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const today = localToday('UTC');
    const scenarios: Array<'archive-first' | 'post-first' | 'simultaneous'> = [
      'archive-first',
      'post-first',
      'simultaneous',
    ];
    for (const scenario of scenarios) {
      const account = await insertAccountFixture(pools, user.userId, {
        currency: 'LKR',
        name: `Race ${scenario}`,
      });
      const postBody = {
        type: 'EXPENSE',
        date: today,
        accountId: account.id,
        amount: '15.00',
        categories: [{ categoryId: food.id, amount: '15.00' }],
      };
      const startPost = (): Promise<import('supertest').Response> =>
        idempotentRequest(user.client, 'POST', '/api/v1/transactions', {
          key: generateIdempotencyKey(),
          body: postBody,
        }).then((response) => response);
      const startArchive = (): Promise<import('supertest').Response> =>
        idempotentRequest(user.client, 'POST', `/api/v1/accounts/${account.id}/archive`, {
          key: generateIdempotencyKey(),
        }).then((response) => response);

      let postResponse: import('supertest').Response;
      let archiveResponse: import('supertest').Response;
      if (scenario === 'simultaneous') {
        [postResponse, archiveResponse] = await Promise.all([startPost(), startArchive()]);
      } else if (scenario === 'archive-first') {
        const archivePromise = startArchive();
        await new Promise((resolve) => setTimeout(resolve, 2));
        [archiveResponse, postResponse] = await Promise.all([archivePromise, startPost()]);
      } else {
        const postPromise = startPost();
        await new Promise((resolve) => setTimeout(resolve, 2));
        [postResponse, archiveResponse] = await Promise.all([postPromise, startArchive()]);
      }
      expect(postResponse.status).toBeLessThan(500);
      expect(archiveResponse.status).toBeLessThan(500);
      const postWon = postResponse.status === 201;
      const archiveWon = archiveResponse.status === 200;
      expect(Number(postWon) + Number(archiveWon)).toBe(1);
      if (postWon) {
        expectStatus(archiveResponse, 409);
        expect(errorCode(archiveResponse)).toBe('ACCOUNT_NOT_EMPTY');
      } else {
        expectStatus(postResponse, 409);
        expect(errorCode(postResponse)).toBe('ACCOUNT_ARCHIVED');
      }

      const accountRow = await withOwnerClient(async (client) => {
        const result = await client.query<{ status: string }>(
          'SELECT status FROM accounts WHERE id = $1::uuid',
          [account.id],
        );
        return result.rows[0];
      });
      expect(accountRow?.status).toBe(archiveWon ? 'ARCHIVED' : 'ACTIVE');
      const postingsForAccount = await withOwnerClient(async (client) => {
        const result = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count
             FROM postings p
             JOIN ledger_accounts l ON l.id = p.ledger_account_id
            WHERE l.account_id = $1::uuid`,
          [account.id],
        );
        return result.rows[0]?.count ?? -1;
      });
      expect(postingsForAccount).toBe(postWon ? 1 : 0);
      const txsForAccount = await withOwnerClient(async (client) => {
        const result = await client.query<{ count: number }>(
          `SELECT count(DISTINCT p.transaction_id)::int AS count
             FROM postings p
             JOIN ledger_accounts l ON l.id = p.ledger_account_id
            WHERE l.account_id = $1::uuid`,
          [account.id],
        );
        return result.rows[0]?.count ?? -1;
      });
      expect(txsForAccount).toBe(postWon ? 1 : 0);
      const auditArchive = await ownerCountWhere(
        'audit_events',
        "actor_id = $1::uuid AND action = 'ledger.account.archive' AND target_id = $2::uuid",
        [user.userId, account.id],
      );
      expect(auditArchive).toBe(archiveWon ? 1 : 0);
    }
  });

  it('races correction against reversal on the same transaction: one wins, the other fails cleanly', async () => {
    const { user, second, accountId, foodId, today } = await setupUser();
    const purchaseId = await postPurchase(user.client, {
      accountId,
      foodId,
      today,
      amount: '50.00',
    });
    const correctionBody = {
      replacement: {
        type: 'EXPENSE',
        date: today,
        accountId,
        amount: '50.00',
        categories: [{ categoryId: foodId, amount: '50.00' }],
        payee: 'Corrected',
      },
    };
    const [correctionRes, reversalRes] = await Promise.all([
      idempotentRequest(user.client, 'POST', `/api/v1/transactions/${purchaseId}/correct`, {
        key: generateIdempotencyKey(),
        body: correctionBody,
      }),
      idempotentRequest(second, 'POST', `/api/v1/transactions/${purchaseId}/reverse`, {
        key: generateIdempotencyKey(),
      }),
    ]);
    const responses = [correctionRes, reversalRes];
    expect(responses.every((response) => response.status < 500)).toBe(true);
    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    const loser = responses.find((response) => response.status !== 201);
    expect(loser).toBeDefined();
    expectStatus(loser as { status: number }, 409);
    expect(errorCode(loser as { body: unknown })).toBe('ALREADY_REVERSED');

    const correctionWon = correctionRes.status === 201;
    expect(
      await ownerCountWhere('transactions', 'user_id = $1::uuid', [user.userId]),
    ).toBe(correctionWon ? 3 : 2);
    expect(
      await ownerCountWhere('corrections', 'user_id = $1::uuid', [user.userId]),
    ).toBe(correctionWon ? 1 : 0);
    expect(
      await ownerCountWhere(
        'transactions',
        "user_id = $1::uuid AND type = 'REVERSAL' AND original_transaction_id = $2::uuid",
        [user.userId, purchaseId],
      ),
    ).toBe(1);
    expect(await ownerCountWhere('postings', 'user_id = $1::uuid', [user.userId])).toBe(
      correctionWon ? 6 : 4,
    );
    expect(
      await ownerCountWhere(
        'audit_events',
        "actor_id = $1::uuid AND action = 'ledger.transaction.correct'",
        [user.userId],
      ),
    ).toBe(correctionWon ? 1 : 0);
    expect(
      await ownerCountWhere(
        'audit_events',
        "actor_id = $1::uuid AND action = 'ledger.transaction.post'",
        [user.userId],
      ),
    ).toBe(correctionWon ? 1 : 2);
    expect(
      await ownerCountWhere('idempotency_keys', 'user_id = $1::uuid', [user.userId]),
    ).toBe(3);
    expect(
      await ownerCountWhere(
        'idempotency_keys',
        'user_id = $1::uuid AND response_status = 409',
        [user.userId],
      ),
    ).toBe(1);
  });

  it('races two different-key posts of one draft: one posts atomically, the other sees the draft gone', async () => {
    const { user, second, accountId, foodId, today } = await setupUser();
    const created = await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
      key: generateIdempotencyKey(),
      body: {
        type: 'EXPENSE',
        date: today,
        accountId,
        amount: '25.00',
        categories: [{ categoryId: foodId, amount: '25.00' }],
        payee: 'Draft race',
      },
    });
    expectStatus(created, 201);
    const draftId = (created.body as { id: string }).id;
    const [left, right] = await Promise.all([
      idempotentRequest(user.client, 'POST', `/api/v1/transaction-drafts/${draftId}/post`, {
        key: generateIdempotencyKey(),
      }),
      idempotentRequest(second, 'POST', `/api/v1/transaction-drafts/${draftId}/post`, {
        key: generateIdempotencyKey(),
      }),
    ]);
    const responses = [left, right];
    expect(responses.every((response) => response.status < 500)).toBe(true);
    const winners = responses.filter((response) => response.status === 201);
    expect(winners).toHaveLength(1);
    const loser = responses.find((response) => response.status !== 201);
    expect(loser).toBeDefined();
    expectStatus(loser as { status: number }, 404);
    expect(errorCode(loser as { body: unknown })).toBe('NOT_FOUND');

    expect(
      await ownerCountWhere('transaction_drafts', 'user_id = $1::uuid', [user.userId]),
    ).toBe(0);
    expect(
      await ownerCountWhere('transactions', 'user_id = $1::uuid', [user.userId]),
    ).toBe(1);
    expect(await ownerCountWhere('postings', 'user_id = $1::uuid', [user.userId])).toBe(2);
    expect(
      await ownerCountWhere(
        'audit_events',
        "actor_id = $1::uuid AND action = 'ledger.draft.post'",
        [user.userId],
      ),
    ).toBe(1);
    // draft create key + winning post key + stored 404 post failure key.
    expect(
      await ownerCountWhere('idempotency_keys', 'user_id = $1::uuid', [user.userId]),
    ).toBe(3);
  });

  it('replays a duplicate concurrent idempotency key instead of executing twice', async () => {
    const { user, second, accountId, foodId, today } = await setupUser();
    const key = generateIdempotencyKey();
    const body = {
      type: 'EXPENSE',
      date: today,
      accountId,
      amount: '30.00',
      categories: [{ categoryId: foodId, amount: '30.00' }],
      payee: 'Once',
    };
    const [left, right] = await Promise.all([
      idempotentRequest(user.client, 'POST', '/api/v1/transactions', { key, body }),
      idempotentRequest(second, 'POST', '/api/v1/transactions', { key, body }),
    ]);
    expect(left.status).toBe(201);
    expect(right.status).toBe(201);
    const replayed = [left, right].filter(
      (response) => response.headers['idempotency-replayed'] === 'true',
    );
    expect(replayed).toHaveLength(1);
    expect(left.text).toBe(right.text);
    expect((left.body as { id: string }).id).toBe((right.body as { id: string }).id);

    expect(
      await ownerCountWhere('transactions', 'user_id = $1::uuid', [user.userId]),
    ).toBe(1);
    expect(await ownerCountWhere('postings', 'user_id = $1::uuid', [user.userId])).toBe(2);
    expect(
      await ownerCountWhere(
        'audit_events',
        "actor_id = $1::uuid AND action = 'ledger.transaction.post'",
        [user.userId],
      ),
    ).toBe(1);
    expect(
      await ownerCountWhere('idempotency_keys', 'user_id = $1::uuid', [user.userId]),
    ).toBe(1);
    const balance = await withOwnerClient(async (client) => {
      const result = await client.query<{ balance: string }>(
        `SELECT COALESCE(SUM(p.amount), 0)::text AS balance
           FROM postings p
           JOIN ledger_accounts l ON l.id = p.ledger_account_id
          WHERE l.account_id = $1::uuid`,
        [accountId],
      );
      return result.rows[0]?.balance;
    });
    expect(balance).toBe('-30.00');
  });
});
