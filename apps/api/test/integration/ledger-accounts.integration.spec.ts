import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { mapDatabaseError } from '../../src/common/errors/index.js';
import { installPlatformKernel } from '../../src/common/index.js';
import { AppConfig, type ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import {
  IDEMPOTENCY_SCOPES,
  computeRequestHash,
  type IdempotencyRequestContext,
} from '../../src/idempotency/index.js';
import { AccountsModule } from '../../src/ledger/accounts/accounts.module.js';
import { AccountsService } from '../../src/ledger/accounts/accounts.service.js';
import type { AccountDto } from '../../src/ledger/accounts/account.types.js';
import { createIntegrationPools, uniqueSuffix, withOwnerClient } from './helpers.js';
import { integrationApiConfig, prepareDatabaseEnv } from './identity-helpers.js';
import {
  findBuiltinCategoryFixture,
  generateIdempotencyKey,
  idempotentRequest,
  insertAccountFixture,
  resetLedgerTestState,
  signupLedgerUser,
  type AccountFixture,
  type LedgerTestUser,
} from './ledger-helpers.js';

const OPEN_DATE = '2024-01-15';

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

interface AccountBody extends AccountDto {
  card: {
    amountOwed: string;
    creditLimit: string | null;
    availableCredit: string | null;
    dueDay: number | null;
    nextDueDate: string | null;
  } | null;
  reportingValue: {
    amount: string;
    currency: string;
    rate: string;
    rateDate: string;
    source: string;
  } | null;
}

interface AuditRow {
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  outcome: string;
  request_id: string | null;
  metadata: Record<string, unknown>;
}

function expectedDueDate(dueDay: number): string {
  const today = todayUtc();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${today.slice(0, 7)}-${String(Math.min(dueDay, last)).padStart(2, '0')}`;
}

async function accountRow(
  userId: string,
  id: string,
): Promise<{
  name: string;
  type: string;
  currency: string;
  status: string;
  description: string | null;
  withdrawal_fee: string | null;
  credit_limit: string | null;
  due_day: number | null;
} | null> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{
      name: string;
      type: string;
      currency: string;
      status: string;
      description: string | null;
      withdrawal_fee: string | null;
      credit_limit: string | null;
      due_day: number | null;
    }>(
      `SELECT name, type, currency, status, description,
              withdrawal_fee::text AS withdrawal_fee, credit_limit::text AS credit_limit, due_day
         FROM accounts WHERE user_id = $1 AND id = $2`,
      [userId, id],
    );
    return result.rows[0] ?? null;
  });
}

// Tests asserting that no reporting rate exists clear exchange_rates themselves so they do not
// depend on suite ordering or on resetLedgerTestState having run beforehand.
async function clearExchangeRates(): Promise<void> {
  await withOwnerClient(async (client) => {
    await client.query('DELETE FROM exchange_rates');
  });
}

async function countAudits(userId: string, action: string): Promise<number> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit_events
        WHERE actor_id = $1 AND action = $2`,
      [userId, action],
    );
    return result.rows[0]?.count ?? 0;
  });
}

async function getAudits(userId: string, action: string): Promise<AuditRow[]> {
  return withOwnerClient(async (client) => {
    const result = await client.query<AuditRow>(
      `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
              outcome, request_id::text AS request_id, metadata
         FROM audit_events WHERE actor_id = $1 AND action = $2 ORDER BY id`,
      [userId, action],
    );
    return result.rows;
  });
}

async function postExpenseFixture(
  pools: DatabasePools,
  userId: string,
  account: AccountFixture,
  amount: string,
  categoryId?: string,
): Promise<string> {
  const builtin =
    categoryId === undefined
      ? await findBuiltinCategoryFixture(pools, userId, 'expense_food')
      : null;
  const targetCategoryId = categoryId ?? (builtin as { id: string }).id;
  return pools.withUserTx(userId, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ledger_accounts (user_id, kind, currency, category_id)
       VALUES ($1, 'CATEGORY', $2, $3)
       ON CONFLICT (user_id, category_id, currency) WHERE category_id IS NOT NULL
       DO NOTHING
       RETURNING id::text AS id`,
      [userId, account.currency, targetCategoryId],
    );
    let categoryLedgerId = inserted.rows[0]?.id;
    if (categoryLedgerId === undefined) {
      const existing = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM ledger_accounts
          WHERE user_id = $1 AND category_id = $2 AND currency = $3`,
        [userId, targetCategoryId, account.currency],
      );
      categoryLedgerId = existing.rows[0]?.id;
    }
    if (categoryLedgerId === undefined) throw new Error('category ledger missing');
    const tx = await client.query<{ id: string }>(
      `INSERT INTO transactions (user_id, type, effective_date)
       VALUES ($1, 'EXPENSE', $2::date) RETURNING id::text AS id`,
      [userId, OPEN_DATE],
    );
    const txId = tx.rows[0]?.id;
    if (txId === undefined) throw new Error('fixture transaction insert failed');
    await client.query(
      `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
       VALUES ($1, $2, $3, $4::numeric, $5), ($1, $2, $6, $7::numeric, $5)`,
      [userId, txId, account.ledgerAccountId, `-${amount}`, account.currency, categoryLedgerId, amount],
    );
    await client.query(
      `UPDATE transactions SET status = 'POSTED' WHERE user_id = $1 AND id = $2`,
      [userId, txId],
    );
    return txId;
  });
}

async function postRefundFixture(
  pools: DatabasePools,
  userId: string,
  account: AccountFixture,
  amount: string,
): Promise<string> {
  const builtin = await findBuiltinCategoryFixture(pools, userId, 'expense_food');
  return pools.withUserTx(userId, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ledger_accounts (user_id, kind, currency, category_id)
       VALUES ($1, 'CATEGORY', $2, $3)
       ON CONFLICT (user_id, category_id, currency) WHERE category_id IS NOT NULL
       DO NOTHING
       RETURNING id::text AS id`,
      [userId, account.currency, builtin.id],
    );
    let categoryLedgerId = inserted.rows[0]?.id;
    if (categoryLedgerId === undefined) {
      const existing = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM ledger_accounts
          WHERE user_id = $1 AND category_id = $2 AND currency = $3`,
        [userId, builtin.id, account.currency],
      );
      categoryLedgerId = existing.rows[0]?.id;
    }
    if (categoryLedgerId === undefined) throw new Error('category ledger missing');
    const tx = await client.query<{ id: string }>(
      `INSERT INTO transactions (user_id, type, effective_date)
       VALUES ($1, 'REFUND', $2::date) RETURNING id::text AS id`,
      [userId, OPEN_DATE],
    );
    const txId = tx.rows[0]?.id;
    if (txId === undefined) throw new Error('fixture transaction insert failed');
    await client.query(
      `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
       VALUES ($1, $2, $3, $4::numeric, $5), ($1, $2, $6, $7::numeric, $5)`,
      [userId, txId, account.ledgerAccountId, amount, account.currency, categoryLedgerId, `-${amount}`],
    );
    await client.query(
      `UPDATE transactions SET status = 'POSTED' WHERE user_id = $1 AND id = $2`,
      [userId, txId],
    );
    return txId;
  });
}

describe('accounts endpoints (PostgreSQL 16, booted Nest app)', () => {
  let app: INestApplication;
  let server: Server;
  let config: ApiConfig;
  let pools: DatabasePools;

  beforeAll(async () => {
    prepareDatabaseEnv();
    config = integrationApiConfig();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, AccountsModule],
    })
      .overrideProvider(AppConfig)
      .useValue({ get: () => config })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    installPlatformKernel(app, { appOrigin: config.appOrigin });
    await app.init();
    server = app.getHttpServer() as Server;
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  async function signup(): Promise<LedgerTestUser> {
    return signupLedgerUser({ server, config });
  }

  it('creates, gets, lists, updates and deletes an account with DB and audit assertions', async () => {
    const user = await signup();
    const create = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Wallet', type: 'CASH', currency: 'LKR', description: 'Daily' },
    });
    expect(create.status).toBe(201);
    const created = create.body as AccountBody;
    expect(created).toMatchObject({
      name: 'Wallet',
      type: 'CASH',
      currency: 'LKR',
      status: 'ACTIVE',
      description: 'Daily',
      balance: '0.00',
      withdrawalFee: null,
      card: null,
      warnings: [],
    });
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.reportingValue).toEqual({
      amount: '0.00',
      currency: 'LKR',
      rate: '1',
      rateDate: todayUtc(),
      source: 'SAME_CURRENCY',
    });
    const requestId = create.headers['x-request-id'];
    expect(typeof requestId).toBe('string');

    const dbRow = await accountRow(user.userId, created.id);
    expect(dbRow).toEqual({
      name: 'Wallet',
      type: 'CASH',
      currency: 'LKR',
      status: 'ACTIVE',
      description: 'Daily',
      withdrawal_fee: null,
      credit_limit: null,
      due_day: null,
    });
    const ledgers = await withOwnerClient(async (client) => {
      const result = await client.query<{ kind: string; currency: string; account_id: string | null }>(
        `SELECT kind, currency::text AS currency, account_id::text AS account_id
           FROM ledger_accounts WHERE user_id = $1 AND account_id = $2`,
        [user.userId, created.id],
      );
      return result.rows;
    });
    expect(ledgers).toEqual([{ kind: 'ACCOUNT', currency: 'LKR', account_id: created.id }]);

    const createAudits = await getAudits(user.userId, 'ledger.account.create');
    expect(createAudits).toHaveLength(1);
    expect(createAudits[0]).toMatchObject({
      actor_id: user.userId,
      action: 'ledger.account.create',
      target_type: 'account',
      target_id: created.id,
      outcome: 'SUCCESS',
      request_id: requestId,
    });

    const get = await user.client.get(`/api/v1/accounts/${created.id}`);
    expect(get.status).toBe(200);
    expect((get.body as AccountBody).id).toBe(created.id);
    const list = await user.client.get('/api/v1/accounts');
    expect(list.status).toBe(200);
    expect((list.body as { items: AccountBody[] }).items.map((item) => item.id)).toEqual([
      created.id,
    ]);

    const patch = await idempotentRequest(user.client, 'PATCH', `/api/v1/accounts/${created.id}`, {
      body: { name: 'Pocket', description: null },
    });
    expect(patch.status).toBe(200);
    expect(patch.body).toMatchObject({ id: created.id, name: 'Pocket', description: null });
    expect((await accountRow(user.userId, created.id))?.name).toBe('Pocket');
    expect((await accountRow(user.userId, created.id))?.description).toBeNull();
    expect(await countAudits(user.userId, 'ledger.account.update')).toBe(1);

    const badFee = await idempotentRequest(user.client, 'PATCH', `/api/v1/accounts/${created.id}`, {
      body: { withdrawalFee: '1.00' },
    });
    expect(badFee.status).toBe(422);
    expect(badFee.body.error.code).toBe('VALIDATION_FAILED');

    const remove = await idempotentRequest(user.client, 'DELETE', `/api/v1/accounts/${created.id}`);
    expect(remove.status).toBe(204);
    expect(remove.text).toBe('');
    expect(await accountRow(user.userId, created.id)).toBeNull();
    const remainingLedgers = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM ledger_accounts WHERE user_id = $1 AND account_id = $2',
        [user.userId, created.id],
      );
      return result.rows[0]?.count ?? -1;
    });
    expect(remainingLedgers).toBe(0);
    expect(await countAudits(user.userId, 'ledger.account.delete')).toBe(1);

    const missing = await user.client.get(`/api/v1/accounts/${created.id}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('applies bank and card defaults, card fields and request validation rules', async () => {
    await clearExchangeRates();
    const user = await signup();
    const bank = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Bank', type: 'BANK', currency: 'USD' },
    });
    expect(bank.status).toBe(201);
    const bankBody = bank.body as AccountBody;
    expect(bankBody.withdrawalFee).toBe('0.00');
    expect(bankBody.card).toBeNull();
    expect(bankBody.reportingValue).toBeNull();
    expect((await accountRow(user.userId, bankBody.id))?.withdrawal_fee).toBe('0');

    const bankFee = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Bank2', type: 'BANK', currency: 'USD', withdrawalFee: '15.5' },
    });
    expect(bankFee.status).toBe(201);
    expect((bankFee.body as AccountBody).withdrawalFee).toBe('15.50');

    const card = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Card', type: 'CARD', currency: 'LKR', creditLimit: '50000', dueDay: 31 },
    });
    expect(card.status).toBe(201);
    const cardBody = card.body as AccountBody;
    expect(cardBody.card).toEqual({
      amountOwed: '0.00',
      creditLimit: '50000.00',
      availableCredit: '50000.00',
      dueDay: 31,
      nextDueDate: expectedDueDate(31),
    });
    expect(cardBody.withdrawalFee).toBeNull();
    expect(cardBody.warnings).toEqual([]);

    const emptyCard = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Card2', type: 'CARD', currency: 'LKR' },
    });
    expect(emptyCard.status).toBe(201);
    expect((emptyCard.body as AccountBody).card).toEqual({
      amountOwed: '0.00',
      creditLimit: null,
      availableCredit: null,
      dueDay: null,
      nextDueDate: null,
    });

    const invalidBodies: unknown[] = [
      { name: 'Cash', type: 'CASH', currency: 'LKR', creditLimit: '100' },
      { name: 'Cash', type: 'CASH', currency: 'LKR', dueDay: 5 },
      { name: 'Cash', type: 'CASH', currency: 'LKR', withdrawalFee: '0' },
      { name: 'Card', type: 'CARD', currency: 'LKR', withdrawalFee: '1' },
      { name: 'Card', type: 'CARD', currency: 'LKR', creditLimit: '0' },
      { name: 'Card', type: 'CARD', currency: 'LKR', dueDay: 0 },
      { name: 'Card', type: 'CARD', currency: 'LKR', dueDay: 32 },
      { name: 'Card', type: 'CARD', currency: 'LKR', dueDay: 1.5 },
      { name: 'Card', type: 'CARD', currency: 'LKR', creditLimit: '10.001' },
      { name: 'X', type: 'CASH', currency: 'XYZ' },
      { name: 'X', type: 'LOAN', currency: 'LKR' },
      { name: '', type: 'CASH', currency: 'LKR' },
      { name: 'X', type: 'CASH', currency: 'LKR', unknown: 1 },
      { type: 'CASH', currency: 'LKR' },
    ];
    for (const body of invalidBodies) {
      const response = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', { body });
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
    }

    const filtered = await user.client.get('/api/v1/accounts?status=ACTIVE');
    expect(filtered.status).toBe(200);
    expect((filtered.body as { items: AccountBody[] }).items).toHaveLength(4);
    const badStatus = await user.client.get('/api/v1/accounts?status=DELETED');
    expect(badStatus.status).toBe(422);
    const badQuery = await user.client.get('/api/v1/accounts?other=1');
    expect(badQuery.status).toBe(422);
  });

  it('creates a card with negative-debt opening balance, postings and over-limit warning', async () => {
    const user = await signup();
    const response = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Card',
        type: 'CARD',
        currency: 'LKR',
        creditLimit: '500',
        dueDay: 15,
        openingBalance: { date: OPEN_DATE, amountOwed: '1000' },
      },
    });
    expect(response.status).toBe(201);
    const body = response.body as AccountBody;
    expect(body.balance).toBe('-1000.00');
    expect(body.card).toEqual({
      amountOwed: '1000.00',
      creditLimit: '500.00',
      availableCredit: '-500.00',
      dueDay: 15,
      nextDueDate: expectedDueDate(15),
    });
    expect(body.warnings).toEqual(['OVER_CREDIT_LIMIT']);

    const db = await withOwnerClient(async (client) => {
      const txns = await client.query<{
        id: string;
        type: string;
        status: string;
        effective_date: string;
      }>(
        `SELECT id::text AS id, type, status, to_char(effective_date, 'YYYY-MM-DD') AS effective_date
           FROM transactions WHERE user_id = $1 ORDER BY id`,
        [user.userId],
      );
      const txId = txns.rows[0]?.id;
      const postings = await client.query<{
        kind: string;
        system_code: string | null;
        amount: string;
        currency: string;
      }>(
        `SELECT l.kind, l.system_code, p.amount::text AS amount, p.currency::text AS currency
           FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
          WHERE p.user_id = $1 AND p.transaction_id = $2
          ORDER BY l.kind`,
        [user.userId, txId],
      );
      return { txns: txns.rows, postings: postings.rows };
    });
    expect(db.txns).toHaveLength(1);
    expect(db.txns[0]).toMatchObject({
      type: 'OPENING_BALANCE',
      status: 'POSTED',
      effective_date: OPEN_DATE,
    });
    expect(db.postings).toEqual([
      { kind: 'ACCOUNT', system_code: null, amount: '-1000.00', currency: 'LKR' },
      { kind: 'SYSTEM', system_code: 'OPENING_EQUITY', amount: '1000.00', currency: 'LKR' },
    ]);

    const wrongField = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Card2',
        type: 'CARD',
        currency: 'LKR',
        openingBalance: { date: OPEN_DATE, amount: '100' },
      },
    });
    expect(wrongField.status).toBe(422);
    for (const amountOwed of ['0', '-5.00']) {
      const bad = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
        body: {
          name: 'Card3',
          type: 'CARD',
          currency: 'LKR',
          openingBalance: { date: OPEN_DATE, amountOwed },
        },
      });
      expect(bad.status).toBe(422);
    }
    const both = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Card4',
        type: 'CARD',
        currency: 'LKR',
        openingBalance: { date: OPEN_DATE, amount: '10', amountOwed: '10' },
      },
    });
    expect(both.status).toBe(422);
    const future = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Card5',
        type: 'CARD',
        currency: 'LKR',
        openingBalance: { date: '2999-01-01', amountOwed: '10' },
      },
    });
    expect(future.status).toBe(422);
    expect(future.body.error.code).toBe('DATE_OUT_OF_RANGE');
  });

  it('zero opening balance creates nothing and negative non-card balance succeeds with warning', async () => {
    const user = await signup();
    const zero = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Zero',
        type: 'CASH',
        currency: 'LKR',
        openingBalance: { date: OPEN_DATE, amount: '0.00' },
      },
    });
    expect(zero.status).toBe(201);
    const zeroBody = zero.body as AccountBody;
    expect(zeroBody.balance).toBe('0.00');
    expect(zeroBody.warnings).toEqual([]);
    const zeroCounts = await withOwnerClient(async (client) => {
      const txns = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM transactions WHERE user_id = $1',
        [user.userId],
      );
      const postings = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM postings WHERE user_id = $1',
        [user.userId],
      );
      return { txns: txns.rows[0]?.count, postings: postings.rows[0]?.count };
    });
    expect(zeroCounts).toEqual({ txns: 0, postings: 0 });

    const negative = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Overdrawn',
        type: 'EWALLET',
        currency: 'LKR',
        openingBalance: { date: OPEN_DATE, amount: '-250.50' },
      },
    });
    expect(negative.status).toBe(201);
    const negBody = negative.body as AccountBody;
    expect(negBody.balance).toBe('-250.50');
    expect(negBody.warnings).toEqual(['NEGATIVE_BALANCE']);
    const negPostings = await withOwnerClient(async (client) => {
      const result = await client.query<{ kind: string; amount: string }>(
        `SELECT l.kind, p.amount::text AS amount
           FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
          WHERE p.user_id = $1
            AND p.transaction_id IN (
              SELECT p2.transaction_id
                FROM postings p2 JOIN ledger_accounts l2 ON l2.id = p2.ledger_account_id
               WHERE l2.account_id = $2 AND l2.kind = 'ACCOUNT'
            )
          ORDER BY l.kind`,
        [user.userId, (negative.body as AccountBody).id],
      );
      return result.rows;
    });
    expect(negPostings).toEqual([
      { kind: 'ACCOUNT', amount: '-250.50' },
      { kind: 'SYSTEM', amount: '250.50' },
    ]);
  });

  it('sets, corrects through the correction flow, removes and re-sets the opening balance', async () => {
    const user = await signup();
    const create = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Savings', type: 'BANK', currency: 'LKR' },
    });
    const accountId = (create.body as AccountBody).id;

    const set = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${accountId}/opening-balance`,
      { body: { openingBalance: { date: OPEN_DATE, amount: '1000' } } },
    );
    expect(set.status).toBe(200);
    expect((set.body as AccountBody).balance).toBe('1000.00');
    expect(await countAudits(user.userId, 'ledger.account.update')).toBe(1);

    const correct = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${accountId}/opening-balance`,
      { body: { openingBalance: { date: '2024-02-01', amount: '1500.50' } } },
    );
    expect(correct.status).toBe(200);
    expect((correct.body as AccountBody).balance).toBe('1500.50');

    const correctionRows = await withOwnerClient(async (client) => {
      const txns = await client.query<{
        id: string;
        type: string;
        status: string;
        correction_id: string | null;
        correction_role: string | null;
        original_transaction_id: string | null;
        effective_date: string;
      }>(
        `SELECT id::text AS id, type, status, correction_id::text AS correction_id,
                correction_role, original_transaction_id::text AS original_transaction_id,
                to_char(effective_date, 'YYYY-MM-DD') AS effective_date
           FROM transactions WHERE user_id = $1 ORDER BY id`,
        [user.userId],
      );
      const corrections = await client.query<{
        id: string;
        original_transaction_id: string;
        reversal_transaction_id: string;
        replacement_transaction_id: string;
      }>(
        `SELECT id::text AS id, original_transaction_id::text AS original_transaction_id,
                reversal_transaction_id::text AS reversal_transaction_id,
                replacement_transaction_id::text AS replacement_transaction_id
           FROM corrections WHERE user_id = $1`,
        [user.userId],
      );
      return { txns: txns.rows, corrections: corrections.rows };
    });
    expect(correctionRows.corrections).toHaveLength(1);
    const correction = correctionRows.corrections[0];
    if (correction === undefined) throw new Error('correction missing');
    const txns = correctionRows.txns;
    expect(txns).toHaveLength(3);
    const original = txns.find(
      (t) => t.type === 'OPENING_BALANCE' && t.correction_role === null,
    );
    const reversal = txns.find((t) => t.type === 'REVERSAL');
    const replacement = txns.find((t) => t.correction_role === 'REPLACEMENT');
    expect(original?.id).toBe(correction.original_transaction_id);
    expect(reversal).toMatchObject({
      id: correction.reversal_transaction_id,
      correction_id: correction.id,
      correction_role: 'REVERSAL',
      original_transaction_id: correction.original_transaction_id,
      effective_date: OPEN_DATE,
      status: 'POSTED',
    });
    expect(replacement).toMatchObject({
      id: correction.replacement_transaction_id,
      type: 'OPENING_BALANCE',
      correction_id: correction.id,
      correction_role: 'REPLACEMENT',
      effective_date: '2024-02-01',
      status: 'POSTED',
    });

    const mirrors = await withOwnerClient(async (client) => {
      const result = await client.query<{ ledger_account_id: string; total: string }>(
        `SELECT ledger_account_id::text AS ledger_account_id, SUM(amount)::text AS total
           FROM postings
          WHERE user_id = $1 AND transaction_id IN ($2, $3)
          GROUP BY ledger_account_id`,
        [user.userId, correction.original_transaction_id, correction.reversal_transaction_id],
      );
      return result.rows;
    });
    expect(mirrors).toHaveLength(2);
    for (const mirror of mirrors) expect(mirror.total).toMatch(/^-?0(\.0+)?$/);

    // Replacing posted a fresh replacement; set/ replace audit reason codes are allow-listed.
    const updateAudits = await getAudits(user.userId, 'ledger.account.update');
    expect(updateAudits.map((row) => row.metadata['reason_code'])).toEqual([
      'OPENING_BALANCE_SET',
      'OPENING_BALANCE_REPLACED',
    ]);

    const remove = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${accountId}/opening-balance`,
      { body: { openingBalance: null } },
    );
    expect(remove.status).toBe(200);
    expect((remove.body as AccountBody).balance).toBe('0.00');
    const afterRemove = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM transactions WHERE user_id = $1`,
        [user.userId],
      );
      return result.rows[0]?.count ?? 0;
    });
    // 3 original/correction transactions + 1 reversal of the replacement.
    expect(afterRemove).toBe(4);
    const removeAudits = await getAudits(user.userId, 'ledger.account.update');
    expect(removeAudits[removeAudits.length - 1]?.metadata['reason_code']).toBe(
      'OPENING_BALANCE_REMOVED',
    );

    const removeAgain = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${accountId}/opening-balance`,
      { body: { openingBalance: null } },
    );
    expect(removeAgain.status).toBe(200);
    expect(await countAudits(user.userId, 'ledger.account.update')).toBe(3);
    const afterNoop = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM transactions WHERE user_id = $1',
        [user.userId],
      );
      return result.rows[0]?.count;
    });
    expect(afterNoop).toBe(4);

    const zeroWhenNone = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${accountId}/opening-balance`,
      { body: { openingBalance: { date: OPEN_DATE, amount: '0.00' } } },
    );
    expect(zeroWhenNone.status).toBe(200);
    expect(await countAudits(user.userId, 'ledger.account.update')).toBe(3);

    // Set then zero amount reverses the live opening balance.
    await idempotentRequest(user.client, 'PUT', `/api/v1/accounts/${accountId}/opening-balance`, {
      body: { openingBalance: { date: '2024-03-01', amount: '200.00' } },
    });
    const zeroRemoves = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${accountId}/opening-balance`,
      { body: { openingBalance: { date: '2024-03-01', amount: '0' } } },
    );
    expect(zeroRemoves.status).toBe(200);
    expect((zeroRemoves.body as AccountBody).balance).toBe('0.00');

    // Card opening balance lifecycle via PUT.
    const card = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Card', type: 'CARD', currency: 'LKR' },
    });
    const cardId = (card.body as AccountBody).id;
    const cardSet = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${cardId}/opening-balance`,
      { body: { openingBalance: { date: OPEN_DATE, amountOwed: '500' } } },
    );
    expect(cardSet.status).toBe(200);
    expect((cardSet.body as AccountBody).balance).toBe('-500.00');
    expect((cardSet.body as AccountBody).card?.amountOwed).toBe('500.00');
    const cardZero = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${cardId}/opening-balance`,
      { body: { openingBalance: { date: OPEN_DATE, amountOwed: '0' } } },
    );
    expect(cardZero.status).toBe(422);
    const cardWrong = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${cardId}/opening-balance`,
      { body: { openingBalance: { date: OPEN_DATE, amount: '0' } } },
    );
    expect(cardWrong.status).toBe(422);
    const cardRemove = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${cardId}/opening-balance`,
      { body: { openingBalance: null } },
    );
    expect(cardRemove.status).toBe(200);
    expect((cardRemove.body as AccountBody).balance).toBe('0.00');

    const archived = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/accounts/${accountId}/archive`,
    );
    expect(archived.status).toBe(200);
    const onArchived = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${accountId}/opening-balance`,
      { body: { openingBalance: { date: OPEN_DATE, amount: '10' } } },
    );
    expect(onArchived.status).toBe(409);
    expect(onArchived.body.error.code).toBe('ACCOUNT_ARCHIVED');

    const missing = await idempotentRequest(
      user.client,
      'PUT',
      `/api/v1/accounts/${randomUUID()}/opening-balance`,
      { body: { openingBalance: null } },
    );
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('maps a second unreversed opening balance to 409 OPENING_BALANCE_EXISTS', async () => {
    const user = await signup();
    const create = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Cash',
        type: 'CASH',
        currency: 'LKR',
        openingBalance: { date: OPEN_DATE, amount: '100.00' },
      },
    });
    expect(create.status).toBe(201);
    const account = await accountRow(user.userId, (create.body as AccountBody).id);
    expect(account?.name).toBe('Cash');

    let caught: unknown;
    try {
      await pools.withUserTx(user.userId, async (client) => {
        const info = await client.query<{
          account_ledger_id: string;
          system_ledger_id: string;
        }>(
          `SELECT
             (SELECT id::text FROM ledger_accounts WHERE user_id = $1 AND account_id = $2) AS account_ledger_id,
             (SELECT id::text FROM ledger_accounts WHERE user_id = $1 AND system_code = 'OPENING_EQUITY' AND currency = 'LKR') AS system_ledger_id`,
          [user.userId, (create.body as AccountBody).id],
        );
        const row = info.rows[0];
        if (row === undefined) throw new Error('ledger accounts missing');
        const tx = await client.query<{ id: string }>(
          `INSERT INTO transactions (user_id, type, effective_date)
           VALUES ($1, 'OPENING_BALANCE', $2::date) RETURNING id::text AS id`,
          [user.userId, OPEN_DATE],
        );
        const txId = tx.rows[0]?.id;
        if (txId === undefined) throw new Error('fixture transaction insert failed');
        await client.query(
          `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
           VALUES ($1, $2, $3, 50.00, 'LKR'), ($1, $2, $4, -50.00, 'LKR')`,
          [user.userId, txId, row.account_ledger_id, row.system_ledger_id],
        );
        await client.query(
          `UPDATE transactions SET status = 'POSTED' WHERE user_id = $1 AND id = $2`,
          [user.userId, txId],
        );
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect((caught as { code?: string }).code).toBe('SE050');
    expect(mapDatabaseError(caught)).toMatchObject({
      status: 409,
      code: 'OPENING_BALANCE_EXISTS',
    });
  });

  it('archives only at zero balance, repeats unchanged and audits unarchive as an update', async () => {
    const user = await signup();
    const create = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Wallet',
        type: 'CASH',
        currency: 'LKR',
        openingBalance: { date: OPEN_DATE, amount: '100' },
      },
    });
    const id = (create.body as AccountBody).id;

    const refused = await idempotentRequest(user.client, 'POST', `/api/v1/accounts/${id}/archive`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('ACCOUNT_NOT_EMPTY');
    expect((await accountRow(user.userId, id))?.status).toBe('ACTIVE');

    await idempotentRequest(user.client, 'PUT', `/api/v1/accounts/${id}/opening-balance`, {
      body: { openingBalance: null },
    });

    const archive = await idempotentRequest(user.client, 'POST', `/api/v1/accounts/${id}/archive`);
    expect(archive.status).toBe(200);
    expect((archive.body as AccountBody).status).toBe('ARCHIVED');
    expect((archive.body as AccountBody).balance).toBe('0.00');
    expect(await countAudits(user.userId, 'ledger.account.archive')).toBe(1);

    const repeatArchive = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/accounts/${id}/archive`,
    );
    expect(repeatArchive.status).toBe(200);
    expect(repeatArchive.text).toBe(archive.text);
    expect(await countAudits(user.userId, 'ledger.account.archive')).toBe(1);

    const unarchive = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/accounts/${id}/unarchive`,
    );
    expect(unarchive.status).toBe(200);
    expect((unarchive.body as AccountBody).status).toBe('ACTIVE');
    const updateAudits = await getAudits(user.userId, 'ledger.account.update');
    expect(
      updateAudits.filter((row) => row.metadata['result_code'] === 'UNARCHIVED'),
    ).toHaveLength(1);
    expect(
      updateAudits[updateAudits.length - 1],
    ).toMatchObject({
      target_id: id,
      metadata: { result_code: 'UNARCHIVED' },
    });

    const repeatUnarchive = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/accounts/${id}/unarchive`,
    );
    expect(repeatUnarchive.status).toBe(200);
    expect(repeatUnarchive.text).toBe(unarchive.text);
    const updateAuditsAfter = await getAudits(user.userId, 'ledger.account.update');
    expect(
      updateAuditsAfter.filter((row) => row.metadata['result_code'] === 'UNARCHIVED'),
    ).toHaveLength(1);

    // Posting through fixture SQL makes the account non-zero and blocks archiving.
    const fixture = await insertAccountFixture(pools, user.userId, { type: 'BANK' });
    await postExpenseFixture(pools, user.userId, fixture, '25.00');
    const fixtureArchive = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/accounts/${fixture.id}/archive`,
    );
    expect(fixtureArchive.status).toBe(409);
    expect(fixtureArchive.body.error.code).toBe('ACCOUNT_NOT_EMPTY');

    const archivedList = await user.client.get('/api/v1/accounts');
    expect((archivedList.body as { items: AccountBody[] }).items).toHaveLength(2);
  });

  it('deletes only accounts that never had postings, including archived unused accounts', async () => {
    const user = await signup();
    const fixture = await insertAccountFixture(pools, user.userId);
    const removeFixture = await idempotentRequest(
      user.client,
      'DELETE',
      `/api/v1/accounts/${fixture.id}`,
    );
    expect(removeFixture.status).toBe(204);
    expect(await accountRow(user.userId, fixture.id)).toBeNull();

    const withOpening = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Used',
        type: 'CASH',
        currency: 'LKR',
        openingBalance: { date: OPEN_DATE, amount: '50' },
      },
    });
    const usedId = (withOpening.body as AccountBody).id;
    const removeUsed = await idempotentRequest(user.client, 'DELETE', `/api/v1/accounts/${usedId}`);
    expect(removeUsed.status).toBe(409);
    expect(removeUsed.body.error.code).toBe('ACCOUNT_NOT_EMPTY');
    expect(await accountRow(user.userId, usedId)).not.toBeNull();

    // Removing the opening balance reverses it but postings still exist.
    await idempotentRequest(user.client, 'PUT', `/api/v1/accounts/${usedId}/opening-balance`, {
      body: { openingBalance: null },
    });
    const removeAfterReverse = await idempotentRequest(
      user.client,
      'DELETE',
      `/api/v1/accounts/${usedId}`,
    );
    expect(removeAfterReverse.status).toBe(409);
    expect(removeAfterReverse.body.error.code).toBe('ACCOUNT_NOT_EMPTY');

    const unused = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Unused', type: 'CASH', currency: 'LKR' },
    });
    const unusedId = (unused.body as AccountBody).id;
    const archive = await idempotentRequest(user.client, 'POST', `/api/v1/accounts/${unusedId}/archive`);
    expect(archive.status).toBe(200);
    const removeArchived = await idempotentRequest(
      user.client,
      'DELETE',
      `/api/v1/accounts/${unusedId}`,
    );
    expect(removeArchived.status).toBe(204);

    const postedFixture = await insertAccountFixture(pools, user.userId);
    await postExpenseFixture(pools, user.userId, postedFixture, '10.00');
    const removePostedFixture = await idempotentRequest(
      user.client,
      'DELETE',
      `/api/v1/accounts/${postedFixture.id}`,
    );
    expect(removePostedFixture.status).toBe(409);
    expect(removePostedFixture.body.error.code).toBe('ACCOUNT_NOT_EMPTY');
  });

  it('rejects type and currency changes on PATCH and the database trigger backs it up', async () => {
    const user = await signup();
    const create = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Cash', type: 'CASH', currency: 'LKR' },
    });
    const id = (create.body as AccountBody).id;
    for (const body of [{ type: 'BANK' }, { currency: 'USD' }, { type: 'CASH', name: 'Other' }]) {
      const response = await idempotentRequest(user.client, 'PATCH', `/api/v1/accounts/${id}`, {
        body,
      });
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
    }
    const row = await accountRow(user.userId, id);
    expect(row?.type).toBe('CASH');
    expect(row?.currency).toBe('LKR');
    expect(row?.name).toBe('Cash');

    let caught: unknown;
    try {
      await pools.withUserTx(user.userId, async (client) => {
        await client.query(`UPDATE accounts SET type = 'BANK' WHERE user_id = $1 AND id = $2`, [
          user.userId,
          id,
        ]);
      });
    } catch (error) {
      caught = error;
    }
    expect((caught as { code?: string }).code).toBe('SE011');
    expect(mapDatabaseError(caught)).toMatchObject({ status: 422, code: 'VALIDATION_FAILED' });
  });

  it('reports CARD_OVERPAID and availableCredit when a card has a positive balance', async () => {
    const user = await signup();
    const card = await insertAccountFixture(pools, user.userId, { type: 'CARD' });
    await postRefundFixture(pools, user.userId, card, '50.00');
    const get = await user.client.get(`/api/v1/accounts/${card.id}`);
    expect(get.status).toBe(200);
    const body = get.body as AccountBody;
    expect(body.balance).toBe('50.00');
    expect(body.card).toEqual({
      amountOwed: '-50.00',
      creditLimit: null,
      availableCredit: null,
      dueDay: null,
      nextDueDate: null,
    });
    expect(body.warnings).toEqual(['CARD_OVERPAID']);

    const patch = await idempotentRequest(user.client, 'PATCH', `/api/v1/accounts/${card.id}`, {
      body: { creditLimit: '100.00', dueDay: 10 },
    });
    expect(patch.status).toBe(200);
    expect((patch.body as AccountBody).card).toEqual({
      amountOwed: '-50.00',
      creditLimit: '100.00',
      availableCredit: '150.00',
      dueDay: 10,
      nextDueDate: expectedDueDate(10),
    });
    expect((patch.body as AccountBody).warnings).toEqual(['CARD_OVERPAID']);

    const clear = await idempotentRequest(user.client, 'PATCH', `/api/v1/accounts/${card.id}`, {
      body: { creditLimit: null, dueDay: null },
    });
    expect(clear.status).toBe(200);
    expect((clear.body as AccountBody).card).toMatchObject({
      creditLimit: null,
      availableCredit: null,
      dueDay: null,
      nextDueDate: null,
    });
  });

  it('returns 404 for another user on every account route', async () => {
    const owner = await signup();
    const other = await signup();
    const create = await idempotentRequest(owner.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Private',
        type: 'CASH',
        currency: 'LKR',
        openingBalance: { date: OPEN_DATE, amount: '75.00' },
      },
    });
    const id = (create.body as AccountBody).id;

    const get = await other.client.get(`/api/v1/accounts/${id}`);
    expect(get.status).toBe(404);
    expect(get.body.error.code).toBe('NOT_FOUND');
    const list = await other.client.get('/api/v1/accounts');
    expect((list.body as { items: AccountBody[] }).items).toEqual([]);

    const attempts: Array<[string, string, unknown?]> = [
      ['PATCH', `/api/v1/accounts/${id}`, { name: 'Hijacked' }],
      ['POST', `/api/v1/accounts/${id}/archive`],
      ['POST', `/api/v1/accounts/${id}/unarchive`],
      ['DELETE', `/api/v1/accounts/${id}`],
      ['PUT', `/api/v1/accounts/${id}/opening-balance`, { openingBalance: null }],
    ];
    for (const [method, path, body] of attempts) {
      const response = await idempotentRequest(
        other.client,
        method as 'PATCH' | 'POST' | 'DELETE' | 'PUT',
        path,
        body === undefined ? {} : { body },
      );
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('NOT_FOUND');
    }
    const row = await accountRow(owner.userId, id);
    expect(row?.name).toBe('Private');
    expect(row?.status).toBe('ACTIVE');
    expect(await countAudits(other.userId, 'ledger.account.update')).toBe(0);
  });

  it('replays create, archive and 204 delete idempotently and rejects key reuse', async () => {
    const user = await signup();
    const body = { name: 'Idem', type: 'CASH', currency: 'LKR' };
    const key = generateIdempotencyKey();
    const first = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      key,
      body,
    });
    expect(first.status).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    expect(first.headers['cache-control']).toBe('no-store');
    const accountId = (first.body as AccountBody).id;

    const replay = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      key,
      body: { currency: 'LKR', type: 'CASH', name: 'Idem' },
    });
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.text).toBe(first.text);

    const reused = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      key,
      body: { name: 'Different', type: 'CASH', currency: 'LKR' },
    });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const counts = await withOwnerClient(async (client) => {
      const accounts = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM accounts WHERE user_id = $1',
        [user.userId],
      );
      const audits = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM audit_events
          WHERE actor_id = $1 AND action = 'ledger.account.create'`,
        [user.userId],
      );
      const keys = await client.query<{
        scope: string;
        response_status: number;
        resource_id: string | null;
      }>(
        `SELECT scope, response_status, resource_id::text AS resource_id
           FROM idempotency_keys WHERE user_id = $1`,
        [user.userId],
      );
      return {
        accounts: accounts.rows[0]?.count,
        audits: audits.rows[0]?.count,
        keys: keys.rows,
      };
    });
    expect(counts.accounts).toBe(1);
    expect(counts.audits).toBe(1);
    expect(counts.keys).toEqual([
      {
        scope: IDEMPOTENCY_SCOPES.ACCOUNTS_CREATE,
        response_status: 201,
        resource_id: accountId,
      },
    ]);

    const missingKey = await user.client.post('/api/v1/accounts', body);
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const malformedKey = await user.client.post('/api/v1/accounts', body, {
      idempotencyKey: 'too-short',
    });
    expect(malformedKey.status).toBe(400);
    expect(malformedKey.body.error.code).toBe('INVALID_IDEMPOTENCY_KEY');

    const archiveKey = generateIdempotencyKey();
    const archive = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/accounts/${accountId}/archive`,
      { key: archiveKey },
    );
    expect(archive.status).toBe(200);
    const archiveReplay = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/accounts/${accountId}/archive`,
      { key: archiveKey },
    );
    expect(archiveReplay.status).toBe(200);
    expect(archiveReplay.headers['idempotency-replayed']).toBe('true');
    expect(archiveReplay.text).toBe(archive.text);
    expect(await countAudits(user.userId, 'ledger.account.archive')).toBe(1);

    const deleteKey = generateIdempotencyKey();
    const remove = await idempotentRequest(user.client, 'DELETE', `/api/v1/accounts/${accountId}`, {
      key: deleteKey,
    });
    expect(remove.status).toBe(204);
    expect(remove.text).toBe('');
    const removeReplay = await idempotentRequest(
      user.client,
      'DELETE',
      `/api/v1/accounts/${accountId}`,
      { key: deleteKey },
    );
    expect(removeReplay.status).toBe(204);
    expect(removeReplay.text).toBe('');
    expect(removeReplay.headers['idempotency-replayed']).toBe('true');
    expect(await countAudits(user.userId, 'ledger.account.delete')).toBe(1);

    const deleteRow = await withOwnerClient(async (client) => {
      const result = await client.query<{
        scope: string;
        response_status: number;
        response_body: unknown;
      }>(
        `SELECT scope, response_status, response_body FROM idempotency_keys
          WHERE user_id = $1 AND key = $2`,
        [user.userId, deleteKey],
      );
      return result.rows[0];
    });
    expect(deleteRow).toEqual({
      scope: IDEMPOTENCY_SCOPES.ACCOUNTS_DELETE,
      response_status: 204,
      response_body: null,
    });

    // A recorded 4xx business failure replays the same error envelope.
    const failKey = generateIdempotencyKey();
    const failBody = { name: '', type: 'CASH', currency: 'LKR' };
    const failFirst = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      key: failKey,
      body: failBody,
    });
    expect(failFirst.status).toBe(422);
    const failReplay = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      key: failKey,
      body: failBody,
    });
    expect(failReplay.status).toBe(422);
    expect(failReplay.headers['idempotency-replayed']).toBe('true');
    expect(failReplay.text).toBe(failFirst.text);
  });

  it('values a foreign-currency account from the latest rate with manual rates winning ties', async () => {
    await clearExchangeRates();
    const user = await signup();
    const create = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'USD wallet',
        type: 'EWALLET',
        currency: 'USD',
        openingBalance: { date: OPEN_DATE, amount: '100.00' },
      },
    });
    expect(create.status).toBe(201);
    const accountId = (create.body as AccountBody).id;
    expect((create.body as AccountBody).reportingValue).toBeNull();

    const today = todayUtc();
    // Global fetched rates are written by the rate lane (not app_user); seed one as owner.
    await withOwnerClient(async (client) => {
      await client.query(
        `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
         VALUES (NULL, 'USD', 'LKR', $1::date, 300.0000000000, 'FRANKFURTER')`,
        [today],
      );
    });
    const valued = await user.client.get(`/api/v1/accounts/${accountId}`);
    expect(valued.status).toBe(200);
    expect((valued.body as AccountBody).reportingValue).toEqual({
      amount: '30000.00',
      currency: 'LKR',
      rate: '300',
      rateDate: today,
      source: 'FRANKFURTER',
    });

    await pools.withUserTx(user.userId, async (client) => {
      await client.query(
        `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
         VALUES ($1, 'USD', 'LKR', $2::date, 310.5000000000, 'MANUAL')`,
        [user.userId, today],
      );
    });
    const manual = await user.client.get(`/api/v1/accounts/${accountId}`);
    expect((manual.body as AccountBody).reportingValue).toEqual({
      amount: '31050.00',
      currency: 'LKR',
      rate: '310.5',
      rateDate: today,
      source: 'MANUAL',
    });
  });

  it('rolls back the account change and audit when the audit insert fails', async () => {
    const user = await signup();
    const created = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: { name: 'Original', type: 'CASH', currency: 'LKR' },
    });
    const accountId = (created.body as AccountBody).id;
    const beforeAudits = await countAudits(user.userId, 'ledger.account.update');
    const service = app.get(AccountsService);
    const key = generateIdempotencyKey();
    const context: IdempotencyRequestContext = {
      userId: user.userId,
      scope: IDEMPOTENCY_SCOPES.ACCOUNTS_UPDATE,
      key,
      requestHash: computeRequestHash({
        method: 'PATCH',
        path: `/api/v1/accounts/${accountId}`,
        body: { name: 'Changed' },
      }),
    };
    await expect(
      service.update(
        context,
        {
          userId: user.userId,
          timeZone: 'UTC',
          reportingCurrency: 'LKR',
          requestId: 'not-a-uuid',
        },
        accountId,
        { name: 'Changed' },
      ),
    ).rejects.toThrow();
    expect((await accountRow(user.userId, accountId))?.name).toBe('Original');
    expect(await countAudits(user.userId, 'ledger.account.update')).toBe(beforeAudits);
    const idemRows = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM idempotency_keys WHERE user_id = $1 AND key = $2',
        [user.userId, key],
      );
      return result.rows[0]?.count ?? 0;
    });
    expect(idemRows).toBe(0);
  });

  it('rejects unauthenticated and foreign-origin requests', async () => {
    const user = await signup();
    const noAuth = await user.client.get('/api/v1/accounts', { omitAuth: true });
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error.code).toBe('UNAUTHENTICATED');
    const noOrigin = await user.client.post(
      '/api/v1/accounts',
      { name: 'X', type: 'CASH', currency: 'LKR', tag: uniqueSuffix() },
      { omitOrigin: true, idempotencyKey: generateIdempotencyKey() },
    );
    expect(noOrigin.status).toBe(403);
    expect(noOrigin.body.error.code).toBe('ORIGIN_REJECTED');
  });

  it('requires a matching X-CSRF-Token on ledger unsafe routes', async () => {
    const user = await signup();
    const account = await insertAccountFixture(pools, user.userId, {
      name: 'CSRF Wallet',
      currency: 'LKR',
    });

    const missing = await user.client.patch(
      `/api/v1/accounts/${account.id}`,
      { name: 'Changed without CSRF' },
      { omitCsrf: true, idempotencyKey: generateIdempotencyKey() },
    );
    expect(missing.status).toBe(403);
    expect(missing.body.error.code).toBe('CSRF_INVALID');

    const wrong = await user.client.patch(
      `/api/v1/accounts/${account.id}`,
      { name: 'Changed with wrong CSRF' },
      {
        headers: { 'X-CSRF-Token': 'not-the-token' },
        idempotencyKey: generateIdempotencyKey(),
      },
    );
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.code).toBe('CSRF_INVALID');

    const createMissing = await user.client.post(
      '/api/v1/accounts',
      { name: 'CSRF Create', type: 'CASH', currency: 'LKR' },
      { omitCsrf: true, idempotencyKey: generateIdempotencyKey() },
    );
    expect(createMissing.status).toBe(403);
    expect(createMissing.body.error.code).toBe('CSRF_INVALID');

    // Neither the failed edits nor the failed create changed anything.
    const stored = await accountRow(user.userId, account.id);
    expect(stored?.name).toBe('CSRF Wallet');
    const list = await user.client.get('/api/v1/accounts');
    expect(list.status).toBe(200);
    expect((list.body as { items: AccountBody[] }).items).toHaveLength(1);
  });
});
