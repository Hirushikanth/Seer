import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import {
  LEDGER_AUDIT_EVENT_TYPES,
  writeLedgerAudit,
} from '../../src/audit/index.js';
import {
  addDays,
  applyMoneySign,
  installPlatformKernel,
  localToday,
  type IsoDate,
} from '../../src/common/index.js';
import { AppConfig, type ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { IDEMPOTENCY_SCOPES } from '../../src/idempotency/index.js';
import {
  EntryValidator,
  PostingEngine,
  TransactionsModule,
  type CorrectionResultDto,
  type TransactionDto,
} from '../../src/ledger/transactions/index.js';
import { createIntegrationPools, withOwnerClient } from './helpers.js';
import {
  integrationApiConfig,
  prepareDatabaseEnv,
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

interface AuditRow {
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  outcome: string;
  request_id: string | null;
  address_hash: Buffer | null;
  metadata: Record<string, unknown>;
}

interface IdempotencyRow {
  scope: string;
  key: string;
  request_hash: Buffer;
  response_status: number;
  response_body: unknown;
  resource_id: string | null;
  expiry_ok: boolean;
}

interface PostingRow {
  amount: string;
  currency: string;
  ledger_account_id: string;
  kind: string;
  account_id: string | null;
  category_id: string | null;
  system_code: string | null;
  transaction_id: string;
}

interface TransactionRow {
  id: string;
  type: string;
  status: string;
  effective_date: string;
  posted_at: Date | null;
  correction_id: string | null;
  correction_role: string | null;
  original_transaction_id: string | null;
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
    `SELECT p.amount::text AS amount, p.currency::text AS currency,
            p.ledger_account_id::text AS ledger_account_id,
            p.transaction_id::text AS transaction_id,
            l.kind, l.account_id::text AS account_id,
            l.category_id::text AS category_id, l.system_code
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
            correction_id::text AS correction_id, correction_role,
            original_transaction_id::text AS original_transaction_id,
            payee, notes, fx_rate::text AS fx_rate,
            fx_rate_date::text AS fx_rate_date, fx_rate_source
       FROM transactions WHERE id = $1::uuid`,
    [transactionId],
  );
  return rows[0];
}

async function countForUser(table: string, userId: string): Promise<number> {
  const rows = await ownerQuery<{ count: number }>(
    `SELECT count(*)::int AS count FROM ${table} WHERE user_id = $1::uuid`,
    [userId],
  );
  return rows[0]?.count ?? 0;
}

async function auditRowsFor(userId: string): Promise<AuditRow[]> {
  return ownerQuery<AuditRow>(
    `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
            outcome, request_id::text AS request_id, address_hash, metadata
       FROM audit_events WHERE actor_id = $1::uuid ORDER BY id`,
    [userId],
  );
}

async function ledgerAuditRowsFor(userId: string): Promise<AuditRow[]> {
  const rows = await auditRowsFor(userId);
  return rows.filter((row) => row.action.startsWith('ledger.'));
}

async function idempotencyRowsFor(userId: string): Promise<IdempotencyRow[]> {
  return ownerQuery<IdempotencyRow>(
    `SELECT scope, key, request_hash, response_status, response_body,
            resource_id::text AS resource_id,
            (expires_at = created_at + interval '7 days') AS expiry_ok
       FROM idempotency_keys WHERE user_id = $1::uuid ORDER BY created_at, scope`,
    [userId],
  );
}

function expectError(response: request.Response, status: number, code: string): void {
  expect(response.status).toBe(status);
  expect(response.body.error.code).toBe(code);
  expect(response.body.error.requestId).toBe(response.headers['x-request-id']);
}

function assertBalancedByCurrency(postings: PostingRow[]): void {
  const scaleByCurrency = new Map<string, number>();
  for (const posting of postings) {
    const dot = posting.amount.indexOf('.');
    const scale = dot < 0 ? 0 : posting.amount.length - dot - 1;
    scaleByCurrency.set(
      posting.currency,
      Math.max(scaleByCurrency.get(posting.currency) ?? 0, scale),
    );
  }
  const totals = new Map<string, bigint>();
  for (const posting of postings) {
    const scale = scaleByCurrency.get(posting.currency) ?? 0;
    const dot = posting.amount.indexOf('.');
    const ownScale = dot < 0 ? 0 : posting.amount.length - dot - 1;
    const negative = posting.amount.startsWith('-');
    const unsigned = negative ? posting.amount.slice(1) : posting.amount;
    const digits = unsigned.replace('.', '') + '0'.repeat(scale - ownScale);
    const value = BigInt(digits) * (negative ? -1n : 1n);
    totals.set(posting.currency, (totals.get(posting.currency) ?? 0n) + value);
  }
  for (const total of totals.values()) expect(total).toBe(0n);
}

describe('ledger transactions API (PostgreSQL 16)', () => {
  let app: INestApplication;
  let server: Server;
  let config: ApiConfig;
  let pools: DatabasePools;
  let validator: EntryValidator;
  let engine: PostingEngine;

  beforeAll(async () => {
    prepareDatabaseEnv();
    config = integrationApiConfig();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, TransactionsModule],
    })
      .overrideProvider(AppConfig)
      .useValue({ get: () => config })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    installPlatformKernel(app, { appOrigin: config.appOrigin });
    await app.init();
    server = app.getHttpServer() as Server;
    validator = app.get(EntryValidator);
    engine = app.get(PostingEngine);
    pools = createIntegrationPools({ maxPoolSize: 6 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  async function newUser(): Promise<LedgerTestUser> {
    return signupLedgerUser({ server, config });
  }

  function utcToday(): IsoDate {
    return localToday('UTC');
  }

  function daysAgo(days: number): IsoDate {
    return addDays(localToday('UTC'), -days);
  }

  function createTransaction(
    client: LedgerClient,
    body: unknown,
    key: string = generateIdempotencyKey(),
  ): request.Test {
    return idempotentRequest(client, 'POST', '/api/v1/transactions', { key, body });
  }

  it('posts income with tags, writes postings, audit and idempotency rows in one transaction', async () => {
    const user = await newUser();
    const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const salary = await findBuiltinCategoryFixture(pools, user.userId, 'income_salary');
    const tag = await insertTagFixture(pools, user.userId);
    const date = daysAgo(1);
    const key = generateIdempotencyKey();
    const response = await createTransaction(
      user.client,
      {
        type: 'INCOME',
        date,
        accountId: account.id,
        amount: '100000.00',
        categories: [{ categoryId: salary.id, amount: '100000.00' }],
        payee: 'Employer',
        notes: 'Monthly salary',
        tagIds: [tag.id],
      },
      key,
    );
    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['idempotency-replayed']).toBeUndefined();
    const requestId = response.headers['x-request-id'] as string;
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    const body = response.body as TransactionDto;
    expect(body).toMatchObject({
      type: 'INCOME',
      date,
      payee: 'Employer',
      notes: 'Monthly salary',
      tagIds: [tag.id],
      fx: null,
      originalTransactionId: null,
      reversedById: null,
      correction: null,
      warnings: [],
    });
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isNaN(Date.parse(body.postedAt))).toBe(false);
    const accountPosting = body.postings.find((posting) => posting.accountId === account.id);
    const categoryPosting = body.postings.find((posting) => posting.categoryId === salary.id);
    expect(accountPosting).toEqual({ amount: '100000.00', currency: 'LKR', accountId: account.id });
    expect(categoryPosting).toEqual({
      amount: '-100000.00',
      currency: 'LKR',
      categoryId: salary.id,
    });
    expect(body.postings).toHaveLength(2);

    const transaction = await transactionRow(body.id);
    expect(transaction).toMatchObject({
      id: body.id,
      type: 'INCOME',
      status: 'POSTED',
      effective_date: date,
      correction_id: null,
      correction_role: null,
      original_transaction_id: null,
      payee: 'Employer',
      notes: 'Monthly salary',
      fx_rate: null,
      fx_rate_date: null,
      fx_rate_source: null,
    });
    expect(transaction?.posted_at).toBeInstanceOf(Date);

    const postings = await postingsFor(body.id);
    expect(postings).toHaveLength(2);
    assertBalancedByCurrency(postings);
    expect(postings.map((posting) => posting.amount).sort()).toEqual([
      '-100000.00',
      '100000.00',
    ]);
    const categoryLedger = postings.find((posting) => posting.kind === 'CATEGORY');
    expect(categoryLedger?.category_id).toBe(salary.id);

    const tagRows = await ownerQuery<{ tag_id: string }>(
      'SELECT tag_id::text AS tag_id FROM transaction_tags WHERE transaction_id = $1::uuid',
      [body.id],
    );
    expect(tagRows).toEqual([{ tag_id: tag.id }]);

    const audits = await ledgerAuditRowsFor(user.userId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_id: user.userId,
      action: 'ledger.transaction.post',
      target_type: 'transaction',
      target_id: body.id,
      outcome: 'SUCCESS',
      request_id: requestId,
      metadata: { scope: 'transactions.create', result_code: 'POSTED' },
    });
    expect(audits[0]?.address_hash).toHaveLength(32);

    const idem = await idempotencyRowsFor(user.userId);
    expect(idem).toHaveLength(1);
    expect(idem[0]).toMatchObject({
      scope: IDEMPOTENCY_SCOPES.TRANSACTIONS_CREATE,
      key,
      response_status: 201,
      resource_id: body.id,
      response_body: response.body,
      expiry_ok: true,
    });

    const fetched = await user.client.get(`/api/v1/transactions/${body.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body).toEqual(response.body);
  });

  it('supports split-category expenses and reports account balance warnings', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const transport = await findBuiltinCategoryFixture(pools, user.userId, 'expense_transport');
    const response = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: cash.id,
      amount: '50.00',
      categories: [
        { categoryId: food.id, amount: '20.00' },
        { categoryId: transport.id, amount: '30.00' },
      ],
    });
    expect(response.status).toBe(201);
    const body = response.body as TransactionDto;
    expect(body.warnings).toEqual(['NEGATIVE_BALANCE']);
    expect(body.postings).toHaveLength(3);
    expect(body.postings.find((posting) => posting.accountId === cash.id)?.amount).toBe('-50.00');
    expect(body.postings.filter((posting) => posting.categoryId !== undefined)).toEqual(
      expect.arrayContaining([
        { amount: '20.00', currency: 'LKR', categoryId: food.id },
        { amount: '30.00', currency: 'LKR', categoryId: transport.id },
      ]),
    );
    const postings = await postingsFor(body.id);
    assertBalancedByCurrency(postings);
    const categoryIds = postings
      .filter((posting) => posting.kind === 'CATEGORY')
      .map((posting) => posting.category_id)
      .sort();
    expect(categoryIds).toEqual([food.id, transport.id].sort());

    const card = await insertAccountFixture(pools, user.userId, {
      type: 'CARD',
      currency: 'LKR',
      creditLimit: '1000.00',
    });
    const shopping = await findBuiltinCategoryFixture(pools, user.userId, 'expense_shopping');
    const overLimit = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: card.id,
      amount: '1200.00',
      categories: [{ categoryId: shopping.id, amount: '1200.00' }],
    });
    expect(overLimit.status).toBe(201);
    expect((overLimit.body as TransactionDto).warnings).toEqual(['OVER_CREDIT_LIMIT']);
    const overpaid = await createTransaction(user.client, {
      type: 'REFUND',
      date: utcToday(),
      accountId: card.id,
      amount: '1500.00',
      categories: [{ categoryId: shopping.id, amount: '1500.00' }],
    });
    expect(overpaid.status).toBe(201);
    expect((overpaid.body as TransactionDto).warnings).toEqual(['CARD_OVERPAID']);
    const refundAudits = await auditRowsFor(user.userId);
    expect(
      refundAudits.some(
        (row) =>
          row.action === 'ledger.transaction.refund' &&
          row.target_id === (overpaid.body as TransactionDto).id &&
          row.metadata['reason_code'] === 'UNLINKED_REFUND',
      ),
    ).toBe(true);
  });

  it('posts same-currency transfers with the bank-to-cash default fee and explicit fee waiver', async () => {
    const user = await newUser();
    const bank = await insertAccountFixture(pools, user.userId, {
      type: 'BANK',
      currency: 'LKR',
      withdrawalFee: '5.00',
    });
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const bankCharges = await findBuiltinCategoryFixture(pools, user.userId, 'expense_bank_charges');
    const date = utcToday();
    const defaultFee = await createTransaction(user.client, {
      type: 'TRANSFER',
      date,
      sourceAccountId: bank.id,
      destinationAccountId: cash.id,
      amount: '1000.00',
    });
    expect(defaultFee.status).toBe(201);
    const defaultBody = defaultFee.body as TransactionDto;
    expect(defaultBody.type).toBe('TRANSFER');
    expect(defaultBody.fx).toBeNull();
    expect(defaultBody.postings).toEqual([
      { amount: '-1005.00', currency: 'LKR', accountId: bank.id },
      { amount: '1000.00', currency: 'LKR', accountId: cash.id },
      { amount: '5.00', currency: 'LKR', categoryId: bankCharges.id },
    ]);
    const defaultPostings = await postingsFor(defaultBody.id);
    expect(defaultPostings).toHaveLength(3);
    assertBalancedByCurrency(defaultPostings);
    expect(defaultPostings.find((posting) => posting.category_id === bankCharges.id)?.kind).toBe(
      'CATEGORY',
    );
    const bankChargeLedgerCount = await ownerQuery<{ count: number }>(
      `SELECT count(*)::int AS count FROM ledger_accounts
        WHERE user_id = $1::uuid AND category_id = $2::uuid AND currency = 'LKR'`,
      [user.userId, bankCharges.id],
    );
    expect(bankChargeLedgerCount[0]?.count).toBe(1);

    const waived = await createTransaction(user.client, {
      type: 'TRANSFER',
      date,
      sourceAccountId: bank.id,
      destinationAccountId: cash.id,
      amount: '200.00',
      fee: '0',
    });
    expect(waived.status).toBe(201);
    expect((waived.body as TransactionDto).postings).toEqual([
      { amount: '-200.00', currency: 'LKR', accountId: bank.id },
      { amount: '200.00', currency: 'LKR', accountId: cash.id },
    ]);

    const explicit = await createTransaction(user.client, {
      type: 'TRANSFER',
      date,
      sourceAccountId: bank.id,
      destinationAccountId: cash.id,
      amount: '100.00',
      fee: '7.50',
    });
    expect(explicit.status).toBe(201);
    expect((explicit.body as TransactionDto).postings).toEqual([
      { amount: '-107.50', currency: 'LKR', accountId: bank.id },
      { amount: '100.00', currency: 'LKR', accountId: cash.id },
      { amount: '7.50', currency: 'LKR', categoryId: bankCharges.id },
    ]);

    const reverseDirection = await createTransaction(user.client, {
      type: 'TRANSFER',
      date,
      sourceAccountId: cash.id,
      destinationAccountId: bank.id,
      amount: '50.00',
    });
    expect(reverseDirection.status).toBe(201);
    // Cash-to-bank omitted fee defaults to 0, not the bank's withdrawal fee.
    expect((reverseDirection.body as TransactionDto).postings).toHaveLength(2);
  });

  it('posts cross-currency transfers with FX clearing accounts and stored effective rate', async () => {
    const user = await newUser();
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
    const bankCharges = await findBuiltinCategoryFixture(pools, user.userId, 'expense_bank_charges');
    const date = daysAgo(2);
    const response = await createTransaction(user.client, {
      type: 'TRANSFER',
      date,
      sourceAccountId: source.id,
      destinationAccountId: destination.id,
      amountSent: '30005.00',
      amountReceived: '100.00',
      fee: '5.00',
      payee: 'Bank',
      notes: 'Wire',
    });
    expect(response.status).toBe(201);
    const body = response.body as TransactionDto;
    expect(body.fx).toEqual({ rate: '0.0033333333', rateDate: date, source: 'MANUAL' });
    expect(body.payee).toBe('Bank');
    expect(body.notes).toBe('Wire');
    expect(body.postings).toEqual([
      { amount: '-30005.00', currency: 'LKR', accountId: source.id },
      { amount: '5.00', currency: 'LKR', categoryId: bankCharges.id },
      { amount: '30000.00', currency: 'LKR', system: 'FX_CLEARING' },
      { amount: '-100.00', currency: 'USD', system: 'FX_CLEARING' },
      { amount: '100.00', currency: 'USD', accountId: destination.id },
    ]);
    const postings = await postingsFor(body.id);
    expect(postings).toHaveLength(5);
    assertBalancedByCurrency(postings);
    const systems = postings.filter((posting) => posting.kind === 'SYSTEM');
    expect(systems.map((posting) => posting.system_code)).toEqual(['FX_CLEARING', 'FX_CLEARING']);
    expect(new Set(systems.map((posting) => posting.currency))).toEqual(new Set(['LKR', 'USD']));
    const tx = await transactionRow(body.id);
    expect(tx).toMatchObject({
      fx_rate: '0.0033333333',
      fx_rate_date: date,
      fx_rate_source: 'MANUAL',
    });

    const noFee = await createTransaction(user.client, {
      type: 'TRANSFER',
      date,
      sourceAccountId: source.id,
      destinationAccountId: destination.id,
      amountSent: '1000.00',
      amountReceived: '10.00',
    });
    expect(noFee.status).toBe(201);
    const noFeeBody = noFee.body as TransactionDto;
    expect(noFeeBody.fx).toEqual({ rate: '0.01', rateDate: date, source: 'MANUAL' });
    expect(noFeeBody.postings).toEqual([
      { amount: '-1000.00', currency: 'LKR', accountId: source.id },
      { amount: '1000.00', currency: 'LKR', system: 'FX_CLEARING' },
      { amount: '-10.00', currency: 'USD', system: 'FX_CLEARING' },
      { amount: '10.00', currency: 'USD', accountId: destination.id },
    ]);
  });

  it('enforces linked refund currency, date, per-category cap and original-category rules', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const usd = await insertAccountFixture(pools, user.userId, { currency: 'USD' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const transport = await findBuiltinCategoryFixture(pools, user.userId, 'expense_transport');
    const shopping = await findBuiltinCategoryFixture(pools, user.userId, 'expense_shopping');
    const salary = await findBuiltinCategoryFixture(pools, user.userId, 'income_salary');
    const purchaseDate = daysAgo(10);
    const purchase = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: purchaseDate,
      accountId: cash.id,
      amount: '1000.00',
      categories: [
        { categoryId: food.id, amount: '600.00' },
        { categoryId: transport.id, amount: '400.00' },
      ],
    });
    expect(purchase.status).toBe(201);
    const purchaseId = (purchase.body as TransactionDto).id;

    const refundPayload = (
      amount: string,
      categories: { categoryId: string; amount: string }[],
      extra: Record<string, unknown> = {},
    ): Record<string, unknown> => ({
      type: 'REFUND',
      date: daysAgo(9),
      accountId: cash.id,
      amount,
      categories,
      originalTransactionId: purchaseId,
      ...extra,
    });

    const first = await createTransaction(
      user.client,
      refundPayload('500.00', [{ categoryId: food.id, amount: '500.00' }]),
    );
    expect(first.status).toBe(201);
    const firstBody = first.body as TransactionDto;
    expect(firstBody.originalTransactionId).toBe(purchaseId);
    expect(firstBody.postings).toEqual([
      { amount: '500.00', currency: 'LKR', accountId: cash.id },
      { amount: '-500.00', currency: 'LKR', categoryId: food.id },
    ]);
    const audit = (await auditRowsFor(user.userId)).find(
      (row) => row.target_id === firstBody.id,
    );
    expect(audit).toMatchObject({
      action: 'ledger.transaction.refund',
      metadata: { scope: 'transactions.create', reason_code: 'LINKED_REFUND' },
    });

    const overCap = await createTransaction(
      user.client,
      refundPayload('200.00', [{ categoryId: food.id, amount: '200.00' }]),
    );
    expectError(overCap, 422, 'REFUND_EXCEEDS_REMAINING');
    // The other category's remaining amount does not make up for the per-category cap.
    const missingCategory = await createTransaction(
      user.client,
      refundPayload('1.00', [{ categoryId: shopping.id, amount: '1.00' }]),
    );
    expectError(missingCategory, 422, 'REFUND_EXCEEDS_REMAINING');

    const transportRefund = await createTransaction(
      user.client,
      refundPayload('400.00', [{ categoryId: transport.id, amount: '400.00' }]),
    );
    expect(transportRefund.status).toBe(201);
    const exactFood = await createTransaction(
      user.client,
      refundPayload('100.00', [{ categoryId: food.id, amount: '100.00' }]),
    );
    expect(exactFood.status).toBe(201);
    const centsOver = await createTransaction(
      user.client,
      refundPayload('0.01', [{ categoryId: food.id, amount: '0.01' }]),
    );
    expectError(centsOver, 422, 'REFUND_EXCEEDS_REMAINING');

    const beforePurchase = await createTransaction(
      user.client,
      refundPayload('1.00', [{ categoryId: food.id, amount: '1.00' }], {
        date: daysAgo(11),
      }),
    );
    expectError(beforePurchase, 422, 'REFUND_BEFORE_PURCHASE');

    const wrongCurrency = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(9),
      accountId: usd.id,
      amount: '1.00',
      categories: [{ categoryId: food.id, amount: '1.00' }],
      originalTransactionId: purchaseId,
    });
    expectError(wrongCurrency, 422, 'CURRENCY_MISMATCH');

    const missingOriginal = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(9),
      accountId: cash.id,
      amount: '1.00',
      categories: [{ categoryId: food.id, amount: '1.00' }],
      originalTransactionId: '00000000-0000-4000-8000-000000000000',
    });
    expectError(missingOriginal, 404, 'NOT_FOUND');

    const income = await createTransaction(user.client, {
      type: 'INCOME',
      date: daysAgo(9),
      accountId: cash.id,
      amount: '50.00',
      categories: [{ categoryId: salary.id, amount: '50.00' }],
    });
    expect(income.status).toBe(201);
    const wrongOriginalType = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(9),
      accountId: cash.id,
      amount: '1.00',
      categories: [{ categoryId: food.id, amount: '1.00' }],
      originalTransactionId: (income.body as TransactionDto).id,
    });
    expectError(wrongOriginalType, 422, 'REFUND_ORIGINAL_INVALID');

    const custom = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
    const customPurchase = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: daysAgo(5),
      accountId: cash.id,
      amount: '100.00',
      categories: [{ categoryId: custom.id, amount: '100.00' }],
    });
    expect(customPurchase.status).toBe(201);
    const customPurchaseId = (customPurchase.body as TransactionDto).id;
    await ownerQuery('UPDATE categories SET archived_at = now() WHERE id = $1::uuid', [custom.id]);
    const linkedArchived = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(4),
      accountId: cash.id,
      amount: '40.00',
      categories: [{ categoryId: custom.id, amount: '40.00' }],
      originalTransactionId: customPurchaseId,
    });
    expect(linkedArchived.status).toBe(201);
    const unlinkedArchived = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(4),
      accountId: cash.id,
      amount: '10.00',
      categories: [{ categoryId: custom.id, amount: '10.00' }],
    });
    expectError(unlinkedArchived, 409, 'CATEGORY_ARCHIVED');

    const purchase2 = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: daysAgo(5),
      accountId: cash.id,
      amount: '20.00',
      categories: [{ categoryId: food.id, amount: '20.00' }],
    });
    expect(purchase2.status).toBe(201);
    const purchase2Id = (purchase2.body as TransactionDto).id;
    const reversed = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${purchase2Id}/reverse`,
    );
    expect(reversed.status).toBe(201);
    const refundReversedPurchase = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(4),
      accountId: cash.id,
      amount: '5.00',
      categories: [{ categoryId: food.id, amount: '5.00' }],
      originalTransactionId: purchase2Id,
    });
    expectError(refundReversedPurchase, 409, 'PURCHASE_REVERSED');
  });

  it('mirrors a reversal exactly, copies FX fields, and blocks second/reversal-of-reversal', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const salary = await findBuiltinCategoryFixture(pools, user.userId, 'income_salary');
    const originalDate = daysAgo(7);
    const income = await createTransaction(user.client, {
      type: 'INCOME',
      date: originalDate,
      accountId: cash.id,
      amount: '500.00',
      categories: [{ categoryId: salary.id, amount: '500.00' }],
      payee: 'Client',
      tagIds: [],
    });
    expect(income.status).toBe(201);
    const incomeId = (income.body as TransactionDto).id;
    const reverseKey = generateIdempotencyKey();
    const reversal = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${incomeId}/reverse`,
      { key: reverseKey },
    );
    expect(reversal.status).toBe(201);
    const reversalBody = reversal.body as TransactionDto;
    expect(reversalBody).toMatchObject({
      type: 'REVERSAL',
      date: originalDate,
      originalTransactionId: incomeId,
      payee: null,
      notes: null,
      tagIds: [],
      fx: null,
      reversedById: null,
      correction: null,
    });
    expect(reversalBody.postings).toEqual([
      { amount: '-500.00', currency: 'LKR', accountId: cash.id },
      { amount: '500.00', currency: 'LKR', categoryId: salary.id },
    ]);
    const originalAfter = await user.client.get(`/api/v1/transactions/${incomeId}`);
    expect((originalAfter.body as TransactionDto).reversedById).toBe(reversalBody.id);

    const reversalTx = await transactionRow(reversalBody.id);
    expect(reversalTx).toMatchObject({
      type: 'REVERSAL',
      status: 'POSTED',
      effective_date: originalDate,
      original_transaction_id: incomeId,
    });
    const reversalPostings = await postingsFor(reversalBody.id);
    assertBalancedByCurrency(reversalPostings);
    const audits = await auditRowsFor(user.userId);
    const reverseAudit = audits.find((row) => row.target_id === reversalBody.id);
    expect(reverseAudit).toMatchObject({
      action: 'ledger.transaction.post',
      target_type: 'transaction',
      outcome: 'SUCCESS',
      metadata: { scope: 'transactions.reverse', reason_code: 'REVERSAL', result_code: 'POSTED' },
    });
    const idem = await idempotencyRowsFor(user.userId);
    expect(idem.find((row) => row.key === reverseKey)).toMatchObject({
      scope: IDEMPOTENCY_SCOPES.TRANSACTIONS_REVERSE,
      response_status: 201,
      resource_id: reversalBody.id,
      response_body: reversal.body,
    });

    const second = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${incomeId}/reverse`,
    );
    expectError(second, 409, 'ALREADY_REVERSED');
    const reverseOfReverse = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${reversalBody.id}/reverse`,
    );
    expectError(reverseOfReverse, 422, 'REVERSAL_ORIGINAL_INVALID');
  });

  it('copies FX details on a cross-currency transfer reversal and allows reversing archived categories', async () => {
    const user = await newUser();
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
    const date = daysAgo(3);
    const transfer = await createTransaction(user.client, {
      type: 'TRANSFER',
      date,
      sourceAccountId: source.id,
      destinationAccountId: destination.id,
      amountSent: '30005.00',
      amountReceived: '100.00',
      fee: '5.00',
    });
    expect(transfer.status).toBe(201);
    const transferBody = transfer.body as TransactionDto;
    const reversed = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${transferBody.id}/reverse`,
    );
    expect(reversed.status).toBe(201);
    const reversalBody = reversed.body as TransactionDto;
    expect(reversalBody.fx).toEqual(transferBody.fx);
    expect(reversalBody.date).toBe(date);
    const expected = transferBody.postings.map((posting) => ({
      ...posting,
      amount: applyMoneySign(posting.amount, -1),
    }));
    expect(reversalBody.postings).toEqual(expected);
    const reversalPostings = await postingsFor(reversalBody.id);
    assertBalancedByCurrency(reversalPostings);
    const reversalTx = await transactionRow(reversalBody.id);
    expect(reversalTx).toMatchObject({
      fx_rate: transferBody.fx?.rate,
      fx_rate_date: date,
      fx_rate_source: 'MANUAL',
    });

    const custom = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const expense = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: daysAgo(2),
      accountId: cash.id,
      amount: '25.00',
      categories: [{ categoryId: custom.id, amount: '25.00' }],
    });
    expect(expense.status).toBe(201);
    const expenseId = (expense.body as TransactionDto).id;
    await ownerQuery('UPDATE categories SET archived_at = now() WHERE id = $1::uuid', [custom.id]);
    const archivedReversal = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${expenseId}/reverse`,
    );
    expect(archivedReversal.status).toBe(201);
    expect((archivedReversal.body as TransactionDto).postings).toEqual([
      { amount: '25.00', currency: 'LKR', accountId: cash.id },
      { amount: '-25.00', currency: 'LKR', categoryId: custom.id },
    ]);
  });

  it('blocks reversing a purchase with unreversed linked refunds and restores refund caps after refund reversal', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const purchase = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: daysAgo(4),
      accountId: cash.id,
      amount: '100.00',
      categories: [{ categoryId: food.id, amount: '100.00' }],
    });
    expect(purchase.status).toBe(201);
    const purchaseId = (purchase.body as TransactionDto).id;
    const refund = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(3),
      accountId: cash.id,
      amount: '100.00',
      categories: [{ categoryId: food.id, amount: '100.00' }],
      originalTransactionId: purchaseId,
    });
    expect(refund.status).toBe(201);
    const refundId = (refund.body as TransactionDto).id;

    const blocked = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${purchaseId}/reverse`,
    );
    expectError(blocked, 409, 'LINKED_REFUNDS_EXIST');

    const refundReversal = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${refundId}/reverse`,
    );
    expect(refundReversal.status).toBe(201);
    expect((refundReversal.body as TransactionDto).originalTransactionId).toBe(refundId);

    const refundAgain = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(2),
      accountId: cash.id,
      amount: '100.00',
      categories: [{ categoryId: food.id, amount: '100.00' }],
      originalTransactionId: purchaseId,
    });
    expect(refundAgain.status).toBe(201);
    const refundAgainId = (refundAgain.body as TransactionDto).id;
    await idempotentRequest(user.client, 'POST', `/api/v1/transactions/${refundAgainId}/reverse`);

    const finallyReversed = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${purchaseId}/reverse`,
    );
    expect(finallyReversed.status).toBe(201);
    expect((finallyReversed.body as TransactionDto).originalTransactionId).toBe(purchaseId);
  });

  it('rejects reversing an opening balance transaction', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const openingId = randomUUID();
    await pools.withUserTx(user.userId, async (client) => {
      const systemLedger = await client.query<{ id: string }>(
        `INSERT INTO ledger_accounts (user_id, kind, currency, system_code)
         VALUES ($1::uuid, 'SYSTEM', 'LKR', 'OPENING_EQUITY')
         RETURNING id::text AS id`,
        [user.userId],
      );
      await client.query(
        `INSERT INTO transactions (id, user_id, type, status, effective_date)
         VALUES ($1::uuid, $2::uuid, 'OPENING_BALANCE', 'DRAFT', $3::date)`,
        [openingId, user.userId, daysAgo(1)],
      );
      await client.query(
        `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 100.00, 'LKR'),
                ($1::uuid, $2::uuid, $4::uuid, -100.00, 'LKR')`,
        [user.userId, openingId, cash.ledgerAccountId, systemLedger.rows[0]?.id],
      );
      await client.query(
        `UPDATE transactions SET status = 'POSTED' WHERE id = $1::uuid`,
        [openingId],
      );
    });
    const reversed = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${openingId}/reverse`,
    );
    expectError(reversed, 422, 'REVERSAL_ORIGINAL_INVALID');
    const corrected = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${openingId}/correct`,
      {
        body: {
          replacement: {
            type: 'INCOME',
            date: daysAgo(1),
            accountId: cash.id,
            amount: '1.00',
            categories: [
              {
                categoryId: (await findBuiltinCategoryFixture(pools, user.userId, 'income_salary')).id,
                amount: '1.00',
              },
            ],
          },
        },
      },
    );
    expectError(corrected, 422, 'CORRECTION_ORIGINAL_INVALID');
  });

  it('creates a correction with reversal and same-type replacement carrying the correction id', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const bank = await insertAccountFixture(pools, user.userId, {
      type: 'BANK',
      currency: 'LKR',
      withdrawalFee: '0',
    });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const transport = await findBuiltinCategoryFixture(pools, user.userId, 'expense_transport');
    const oldTag = await insertTagFixture(pools, user.userId);
    const newTag = await insertTagFixture(pools, user.userId);
    const originalDate = daysAgo(6);
    const original = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: originalDate,
      accountId: cash.id,
      amount: '100.00',
      categories: [{ categoryId: food.id, amount: '100.00' }],
      payee: 'Old payee',
      notes: 'old note',
      tagIds: [oldTag.id],
    });
    expect(original.status).toBe(201);
    const originalId = (original.body as TransactionDto).id;

    const key = generateIdempotencyKey();
    const replacementBody = {
      replacement: {
        type: 'EXPENSE',
        date: daysAgo(2),
        accountId: bank.id,
        amount: '150.00',
        categories: [
          { categoryId: food.id, amount: '50.00' },
          { categoryId: transport.id, amount: '100.00' },
        ],
        payee: 'New payee',
        notes: 'new note',
        tagIds: [newTag.id],
      },
    };
    const response = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${originalId}/correct`,
      { key, body: replacementBody },
    );
    expect(response.status).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    const result = response.body as CorrectionResultDto;
    expect(result.correctionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.reversal.type).toBe('REVERSAL');
    expect(result.reversal.date).toBe(originalDate);
    expect(result.reversal.originalTransactionId).toBe(originalId);
    expect(result.reversal.correction).toEqual({ id: result.correctionId, role: 'REVERSAL' });
    expect(result.reversal.postings).toEqual([
      { amount: '100.00', currency: 'LKR', accountId: cash.id },
      { amount: '-100.00', currency: 'LKR', categoryId: food.id },
    ]);
    expect(result.replacement.type).toBe('EXPENSE');
    expect(result.replacement.date).toBe(daysAgo(2));
    expect(result.replacement.originalTransactionId).toBeNull();
    expect(result.replacement.correction).toEqual({ id: result.correctionId, role: 'REPLACEMENT' });
    expect(result.replacement.payee).toBe('New payee');
    expect(result.replacement.notes).toBe('new note');
    expect(result.replacement.tagIds).toEqual([newTag.id]);
    expect(result.replacement.postings).toEqual([
      { amount: '-150.00', currency: 'LKR', accountId: bank.id },
      { amount: '50.00', currency: 'LKR', categoryId: food.id },
      { amount: '100.00', currency: 'LKR', categoryId: transport.id },
    ]);

    const correctionRows = await ownerQuery<{
      id: string;
      original_transaction_id: string;
      reversal_transaction_id: string;
      replacement_transaction_id: string;
    }>(
      `SELECT id::text AS id, original_transaction_id::text AS original_transaction_id,
              reversal_transaction_id::text AS reversal_transaction_id,
              replacement_transaction_id::text AS replacement_transaction_id
         FROM corrections WHERE id = $1::uuid`,
      [result.correctionId],
    );
    expect(correctionRows).toEqual([
      {
        id: result.correctionId,
        original_transaction_id: originalId,
        reversal_transaction_id: result.reversal.id,
        replacement_transaction_id: result.replacement.id,
      },
    ]);
    const reversalTx = await transactionRow(result.reversal.id);
    expect(reversalTx).toMatchObject({
      type: 'REVERSAL',
      status: 'POSTED',
      effective_date: originalDate,
      original_transaction_id: originalId,
      correction_id: result.correctionId,
      correction_role: 'REVERSAL',
    });
    const replacementTx = await transactionRow(result.replacement.id);
    expect(replacementTx).toMatchObject({
      type: 'EXPENSE',
      status: 'POSTED',
      effective_date: daysAgo(2),
      correction_id: result.correctionId,
      correction_role: 'REPLACEMENT',
    });
    assertBalancedByCurrency(await postingsFor(result.reversal.id));
    assertBalancedByCurrency(await postingsFor(result.replacement.id));

    const audits = await auditRowsFor(user.userId);
    const correctAudit = audits.find((row) => row.action === 'ledger.transaction.correct');
    expect(correctAudit).toMatchObject({
      actor_id: user.userId,
      action: 'ledger.transaction.correct',
      target_type: 'transaction',
      target_id: result.replacement.id,
      outcome: 'SUCCESS',
      request_id: response.headers['x-request-id'],
      metadata: { scope: 'transactions.correct', reason_code: 'CORRECTION', result_code: 'POSTED' },
    });
    const idem = await idempotencyRowsFor(user.userId);
    const row = idem.find((entry) => entry.key === key);
    expect(row).toMatchObject({
      scope: IDEMPOTENCY_SCOPES.TRANSACTIONS_CORRECT,
      response_status: 201,
      resource_id: result.correctionId,
      response_body: response.body,
    });

    const originalAfter = await user.client.get(`/api/v1/transactions/${originalId}`);
    expect((originalAfter.body as TransactionDto).reversedById).toBe(result.reversal.id);
    const reversalGet = await user.client.get(`/api/v1/transactions/${result.reversal.id}`);
    expect((reversalGet.body as TransactionDto).correction).toEqual({
      id: result.correctionId,
      role: 'REVERSAL',
    });
    const replacementGet = await user.client.get(
      `/api/v1/transactions/${result.replacement.id}`,
    );
    expect((replacementGet.body as TransactionDto).correction).toEqual({
      id: result.correctionId,
      role: 'REPLACEMENT',
    });

    const reverseAgain = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${originalId}/reverse`,
    );
    expectError(reverseAgain, 409, 'ALREADY_REVERSED');
    const correctAgain = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${originalId}/correct`,
      { body: replacementBody },
    );
    expectError(correctAgain, 409, 'ALREADY_REVERSED');
    const correctReversal = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${result.reversal.id}/correct`,
      { body: replacementBody },
    );
    expectError(correctReversal, 422, 'CORRECTION_ORIGINAL_INVALID');

    const txCount = await countForUser('transactions', user.userId);
    expect(txCount).toBe(3);
  });

  it('rolls back a correction completely on type mismatch and replacement validation failure', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const salary = await findBuiltinCategoryFixture(pools, user.userId, 'income_salary');
    const original = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: daysAgo(3),
      accountId: cash.id,
      amount: '10.00',
      categories: [{ categoryId: food.id, amount: '10.00' }],
    });
    expect(original.status).toBe(201);
    const originalId = (original.body as TransactionDto).id;

    const mismatch = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${originalId}/correct`,
      {
        body: {
          replacement: {
            type: 'INCOME',
            date: daysAgo(2),
            accountId: cash.id,
            amount: '10.00',
            categories: [{ categoryId: salary.id, amount: '10.00' }],
          },
        },
      },
    );
    expectError(mismatch, 422, 'CORRECTION_TYPE_MISMATCH');
    expect(await countForUser('corrections', user.userId)).toBe(0);
    expect(await countForUser('transactions', user.userId)).toBe(1);
    expect(await ledgerAuditRowsFor(user.userId)).toHaveLength(1);

    // The reversal is posted before the replacement is validated; a replacement failure must
    // roll back the reversal, the corrections row and the failed audit writes too.
    const failingReplacement = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${originalId}/correct`,
      {
        key: generateIdempotencyKey(),
        body: {
          replacement: {
            type: 'EXPENSE',
            date: daysAgo(2),
            accountId: cash.id,
            amount: '10.00',
            categories: [{ categoryId: food.id, amount: '9.99' }],
          },
        },
      },
    );
    expectError(failingReplacement, 422, 'VALIDATION_FAILED');
    expect(failingReplacement.body.error.fields[0].path).toBe('replacement.categories');
    expect(await countForUser('corrections', user.userId)).toBe(0);
    expect(await countForUser('transactions', user.userId)).toBe(1);
    const originalAfter = await user.client.get(`/api/v1/transactions/${originalId}`);
    expect((originalAfter.body as TransactionDto).reversedById).toBeNull();
    expect(await ledgerAuditRowsFor(user.userId)).toHaveLength(1);

    const refund = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(1),
      accountId: cash.id,
      amount: '5.00',
      categories: [{ categoryId: food.id, amount: '5.00' }],
      originalTransactionId: originalId,
    });
    expect(refund.status).toBe(201);
    const blockedCorrection = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${originalId}/correct`,
      {
        body: {
          replacement: {
            type: 'EXPENSE',
            date: daysAgo(2),
            accountId: cash.id,
            amount: '10.00',
            categories: [{ categoryId: food.id, amount: '10.00' }],
          },
        },
      },
    );
    expectError(blockedCorrection, 409, 'LINKED_REFUNDS_EXIST');
    expect(await countForUser('corrections', user.userId)).toBe(0);
    expect(await countForUser('transactions', user.userId)).toBe(2);
  });

  it('accounts for the reversed refund when validating a refund replacement in a correction', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const purchase = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: daysAgo(5),
      accountId: cash.id,
      amount: '100.00',
      categories: [{ categoryId: food.id, amount: '100.00' }],
    });
    expect(purchase.status).toBe(201);
    const purchaseId = (purchase.body as TransactionDto).id;
    const refund = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(4),
      accountId: cash.id,
      amount: '60.00',
      categories: [{ categoryId: food.id, amount: '60.00' }],
      originalTransactionId: purchaseId,
    });
    expect(refund.status).toBe(201);
    const refundId = (refund.body as TransactionDto).id;
    const corrected = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${refundId}/correct`,
      {
        body: {
          replacement: {
            type: 'REFUND',
            date: daysAgo(3),
            accountId: cash.id,
            amount: '100.00',
            categories: [{ categoryId: food.id, amount: '100.00' }],
            originalTransactionId: purchaseId,
          },
        },
      },
    );
    expect(corrected.status).toBe(201);
    const result = corrected.body as CorrectionResultDto;
    expect(result.reversal.type).toBe('REVERSAL');
    expect(result.replacement.originalTransactionId).toBe(purchaseId);
    expect(result.replacement.postings).toEqual([
      { amount: '100.00', currency: 'LKR', accountId: cash.id },
      { amount: '-100.00', currency: 'LKR', categoryId: food.id },
    ]);
    const extraRefund = await createTransaction(user.client, {
      type: 'REFUND',
      date: daysAgo(2),
      accountId: cash.id,
      amount: '0.01',
      categories: [{ categoryId: food.id, amount: '0.01' }],
      originalTransactionId: purchaseId,
    });
    expectError(extraRefund, 422, 'REFUND_EXCEEDS_REMAINING');
  });

  it('rejects invalid amounts, excess decimals, date bounds and unknown fields with mapped errors', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const jpy = await insertAccountFixture(pools, user.userId, { currency: 'JPY' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const salary = await findBuiltinCategoryFixture(pools, user.userId, 'income_salary');
    const baseExpense = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      type: 'EXPENSE',
      date: utcToday(),
      accountId: cash.id,
      amount: '10.00',
      categories: [{ categoryId: food.id, amount: '10.00' }],
      ...overrides,
    });

    const zero = await createTransaction(user.client, baseExpense({ amount: '0.00' }));
    expectError(zero, 422, 'VALIDATION_FAILED');
    expect(zero.body.error.fields[0]).toMatchObject({ path: 'amount', code: 'NOT_POSITIVE' });

    const zeroLine = await createTransaction(
      user.client,
      baseExpense({ categories: [{ categoryId: food.id, amount: '0.00' }] }),
    );
    expectError(zeroLine, 422, 'VALIDATION_FAILED');
    expect(zeroLine.body.error.fields[0]).toMatchObject({
      path: 'categories[0].amount',
      code: 'NOT_POSITIVE',
    });

    const excess = await createTransaction(user.client, baseExpense({ amount: '10.123' }));
    expectError(excess, 422, 'VALIDATION_FAILED');
    expect(excess.body.error.fields[0]).toMatchObject({
      path: 'amount',
      code: 'TOO_MANY_DECIMALS',
    });

    const jpyExcess = await createTransaction(
      user.client,
      baseExpense({
        accountId: jpy.id,
        amount: '10.5',
        categories: [{ categoryId: food.id, amount: '10.5' }],
      }),
    );
    expectError(jpyExcess, 422, 'VALIDATION_FAILED');
    expect(jpyExcess.body.error.fields[0]).toMatchObject({
      path: 'amount',
      code: 'TOO_MANY_DECIMALS',
    });

    const malformed = await createTransaction(user.client, baseExpense({ amount: '1e3' }));
    expectError(malformed, 422, 'VALIDATION_FAILED');
    expect(malformed.body.error.fields[0]).toMatchObject({
      path: 'amount',
      code: 'INVALID_FORMAT',
    });

    const numericAmount = await createTransaction(user.client, baseExpense({ amount: 10 }));
    expectError(numericAmount, 422, 'VALIDATION_FAILED');
    expect(numericAmount.body.error.fields[0]).toMatchObject({
      path: 'amount',
      code: 'INVALID_TYPE',
    });

    const sumMismatch = await createTransaction(
      user.client,
      baseExpense({ amount: '10.00', categories: [{ categoryId: food.id, amount: '9.99' }] }),
    );
    expectError(sumMismatch, 422, 'VALIDATION_FAILED');
    expect(sumMismatch.body.error.fields[0]).toMatchObject({
      path: 'categories',
      code: 'AMOUNT_MISMATCH',
    });

    const duplicateCategory = await createTransaction(
      user.client,
      baseExpense({
        categories: [
          { categoryId: food.id, amount: '5.00' },
          { categoryId: food.id, amount: '5.00' },
        ],
      }),
    );
    expectError(duplicateCategory, 422, 'VALIDATION_FAILED');
    expect(duplicateCategory.body.error.fields[0]).toMatchObject({
      path: 'categories[1].categoryId',
      code: 'DUPLICATE_CATEGORY',
    });

    const tag = await insertTagFixture(pools, user.userId);
    const duplicateTag = await createTransaction(
      user.client,
      baseExpense({ tagIds: [tag.id, tag.id] }),
    );
    expectError(duplicateTag, 422, 'VALIDATION_FAILED');
    expect(duplicateTag.body.error.fields[0]).toMatchObject({
      path: 'tagIds[1]',
      code: 'DUPLICATE_TAG',
    });

    const unknown = await createTransaction(user.client, baseExpense({ extra: true }));
    expectError(unknown, 422, 'VALIDATION_FAILED');
    expect(unknown.body.error.fields[0]).toMatchObject({
      path: 'extra',
      code: 'UNKNOWN_FIELD',
    });

    const wrongTypeField = await createTransaction(
      user.client,
      baseExpense({ sourceAccountId: cash.id }),
    );
    expectError(wrongTypeField, 422, 'VALIDATION_FAILED');
    expect(wrongTypeField.body.error.fields[0]).toMatchObject({
      path: 'sourceAccountId',
      code: 'UNKNOWN_FIELD',
    });

    const openingType = await createTransaction(
      user.client,
      baseExpense({ type: 'OPENING_BALANCE' }),
    );
    expectError(openingType, 422, 'VALIDATION_FAILED');

    const tooLong = await createTransaction(user.client, baseExpense({ payee: 'p'.repeat(121) }));
    expectError(tooLong, 422, 'VALIDATION_FAILED');
    expect(tooLong.body.error.fields[0]).toMatchObject({ path: 'payee', code: 'TOO_LONG' });

    const kindMismatch = await createTransaction(
      user.client,
      baseExpense({
        categories: [{ categoryId: salary.id, amount: '10.00' }],
      }),
    );
    expectError(kindMismatch, 422, 'CATEGORY_KIND_MISMATCH');

    const before2000 = await createTransaction(
      user.client,
      baseExpense({ date: '1999-12-31' }),
    );
    expectError(before2000, 422, 'DATE_OUT_OF_RANGE');
    expect(before2000.body.error.fields[0]).toMatchObject({ path: 'date' });

    const future = await createTransaction(
      user.client,
      baseExpense({ date: addDays(utcToday(), 1) }),
    );
    expectError(future, 422, 'DATE_OUT_OF_RANGE');

    const malformedDate = await createTransaction(
      user.client,
      baseExpense({ date: '2026-13-01' }),
    );
    expectError(malformedDate, 422, 'VALIDATION_FAILED');
    expect(malformedDate.body.error.fields[0]).toMatchObject({
      path: 'date',
      code: 'INVALID_FORMAT',
    });

    const missingKey = await user.client.post('/api/v1/transactions', baseExpense());
    expectError(missingKey, 400, 'IDEMPOTENCY_KEY_REQUIRED');
    const invalidKey = await user.client.post('/api/v1/transactions', baseExpense(), {
      idempotencyKey: 'short',
    });
    expectError(invalidKey, 400, 'INVALID_IDEMPOTENCY_KEY');
  });

  it("uses the user's stored time zone for the transaction date upper bound", async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const salary = await findBuiltinCategoryFixture(pools, user.userId, 'income_salary');
    await ownerQuery(`UPDATE users SET time_zone = 'Pacific/Kiritimati' WHERE id = $1::uuid`, [
      user.userId,
    ]);
    const kiritimatiToday = localToday('Pacific/Kiritimati');
    const payload = (date: IsoDate): Record<string, unknown> => ({
      type: 'INCOME',
      date,
      accountId: cash.id,
      amount: '1.00',
      categories: [{ categoryId: salary.id, amount: '1.00' }],
    });
    const accepted = await createTransaction(user.client, payload(kiritimatiToday));
    expect(accepted.status).toBe(201);
    const rejected = await createTransaction(
      user.client,
      payload(addDays(kiritimatiToday, 1)),
    );
    expectError(rejected, 422, 'DATE_OUT_OF_RANGE');

    // Pacific/Pago_Pago is UTC-11: if its local date is behind UTC, the UTC date is still in the
    // future for that user and must be rejected.
    const second = await newUser();
    const secondCash = await insertAccountFixture(pools, second.userId, { currency: 'LKR' });
    const secondSalary = await findBuiltinCategoryFixture(pools, second.userId, 'income_salary');
    await ownerQuery(`UPDATE users SET time_zone = 'Pacific/Pago_Pago' WHERE id = $1::uuid`, [
      second.userId,
    ]);
    const pagoToday = localToday('Pacific/Pago_Pago');
    const pagoPayload = (date: IsoDate): Record<string, unknown> => ({
      type: 'INCOME',
      date,
      accountId: secondCash.id,
      amount: '1.00',
      categories: [{ categoryId: secondSalary.id, amount: '1.00' }],
    });
    const pagoAccepted = await createTransaction(second.client, pagoPayload(pagoToday));
    expect(pagoAccepted.status).toBe(201);
    const pagoRejected = await createTransaction(
      second.client,
      pagoPayload(addDays(pagoToday, 1)),
    );
    expectError(pagoRejected, 422, 'DATE_OUT_OF_RANGE');
  });

  it('rejects archived accounts/categories/tags, tampered/missing references and transfer field misuse', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const archivedAccount = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const usd = await insertAccountFixture(pools, user.userId, { currency: 'USD' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const tag = await insertTagFixture(pools, user.userId);
    await ownerQuery(`UPDATE accounts SET status = 'ARCHIVED' WHERE id = $1::uuid`, [
      archivedAccount.id,
    ]);
    await ownerQuery(`UPDATE tags SET archived_at = now() WHERE id = $1::uuid`, [tag.id]);

    const archivedAccountAttempt = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: archivedAccount.id,
      amount: '1.00',
      categories: [{ categoryId: food.id, amount: '1.00' }],
    });
    expectError(archivedAccountAttempt, 409, 'ACCOUNT_ARCHIVED');

    const archivedTagAttempt = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: cash.id,
      amount: '1.00',
      categories: [{ categoryId: food.id, amount: '1.00' }],
      tagIds: [tag.id],
    });
    expectError(archivedTagAttempt, 409, 'TAG_ARCHIVED');

    const custom = await insertCategoryFixture(pools, user.userId, { kind: 'EXPENSE' });
    await ownerQuery('UPDATE categories SET archived_at = now() WHERE id = $1::uuid', [custom.id]);
    const archivedCategoryAttempt = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: cash.id,
      amount: '1.00',
      categories: [{ categoryId: custom.id, amount: '1.00' }],
    });
    expectError(archivedCategoryAttempt, 409, 'CATEGORY_ARCHIVED');

    const missingAccount = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: '00000000-0000-4000-8000-000000000000',
      amount: '1.00',
      categories: [{ categoryId: food.id, amount: '1.00' }],
    });
    expectError(missingAccount, 404, 'NOT_FOUND');

    const missingCategory = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: cash.id,
      amount: '1.00',
      categories: [{ categoryId: '00000000-0000-4000-8000-000000000000', amount: '1.00' }],
    });
    expectError(missingCategory, 404, 'NOT_FOUND');

    const missingTag = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: cash.id,
      amount: '1.00',
      categories: [{ categoryId: food.id, amount: '1.00' }],
      tagIds: ['00000000-0000-4000-8000-000000000000'],
    });
    expectError(missingTag, 404, 'NOT_FOUND');

    const sameAccount = await createTransaction(user.client, {
      type: 'TRANSFER',
      date: utcToday(),
      sourceAccountId: cash.id,
      destinationAccountId: cash.id,
      amount: '10.00',
    });
    expectError(sameAccount, 422, 'VALIDATION_FAILED');
    expect(sameAccount.body.error.fields[0]).toMatchObject({
      path: 'destinationAccountId',
      code: 'SAME_ACCOUNT',
    });

    const sameWithCrossFields = await createTransaction(user.client, {
      type: 'TRANSFER',
      date: utcToday(),
      sourceAccountId: cash.id,
      destinationAccountId: archivedAccount.id,
      amount: '10.00',
      amountSent: '10.00',
    });
    expectError(sameWithCrossFields, 422, 'VALIDATION_FAILED');

    const crossWithAmount = await createTransaction(user.client, {
      type: 'TRANSFER',
      date: utcToday(),
      sourceAccountId: cash.id,
      destinationAccountId: usd.id,
      amount: '10.00',
      amountSent: '10.00',
      amountReceived: '1.00',
    });
    expectError(crossWithAmount, 422, 'VALIDATION_FAILED');
    const crossFieldPaths = (crossWithAmount.body.error.fields as { path: string }[]).map(
      (field) => field.path,
    );
    expect(crossFieldPaths).toContain('amount');

    const feeTooHigh = await createTransaction(user.client, {
      type: 'TRANSFER',
      date: utcToday(),
      sourceAccountId: cash.id,
      destinationAccountId: usd.id,
      amountSent: '10.00',
      amountReceived: '1.00',
      fee: '10.00',
    });
    expectError(feeTooHigh, 422, 'VALIDATION_FAILED');
    expect(feeTooHigh.body.error.fields[0]).toMatchObject({ path: 'fee' });

    const missingCrossFields = await createTransaction(user.client, {
      type: 'TRANSFER',
      date: utcToday(),
      sourceAccountId: cash.id,
      destinationAccountId: usd.id,
    });
    expectError(missingCrossFields, 422, 'VALIDATION_FAILED');
    expect(
      (missingCrossFields.body.error.fields as { path: string }[]).map((field) => field.path),
    ).toEqual(expect.arrayContaining(['amountSent', 'amountReceived']));
  });

  it('rejects fee with excess decimals on transfers', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const bank = await insertAccountFixture(pools, user.userId, {
      type: 'BANK',
      currency: 'LKR',
      withdrawalFee: '0',
    });
    const response = await createTransaction(user.client, {
      type: 'TRANSFER',
      date: utcToday(),
      sourceAccountId: bank.id,
      destinationAccountId: cash.id,
      amount: '10.00',
      fee: '0.001',
    });
    expectError(response, 422, 'VALIDATION_FAILED');
    expect(response.body.error.fields[0]).toMatchObject({
      path: 'fee',
      code: 'TOO_MANY_DECIMALS',
    });
  });

  it('returns 404 for cross-user access and hides foreign references', async () => {
    const owner = await newUser();
    const intruder = await newUser();
    const ownerCash = await insertAccountFixture(pools, owner.userId, { currency: 'LKR' });
    const ownerFood = await findBuiltinCategoryFixture(pools, owner.userId, 'expense_food');
    const ownerTag = await insertTagFixture(pools, owner.userId);
    const expense = await createTransaction(owner.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: ownerCash.id,
      amount: '12.00',
      categories: [{ categoryId: ownerFood.id, amount: '12.00' }],
      tagIds: [ownerTag.id],
    });
    expect(expense.status).toBe(201);
    const expenseId = (expense.body as TransactionDto).id;

    const intruderCash = await insertAccountFixture(pools, intruder.userId, { currency: 'LKR' });
    const intruderFood = await findBuiltinCategoryFixture(pools, intruder.userId, 'expense_food');

    expectError(await intruder.client.get(`/api/v1/transactions/${expenseId}`), 404, 'NOT_FOUND');
    expectError(await intruder.client.get('/api/v1/transactions/not-a-uuid'), 404, 'NOT_FOUND');
    expectError(
      await idempotentRequest(intruder.client, 'POST', `/api/v1/transactions/${expenseId}/reverse`),
      404,
      'NOT_FOUND',
    );
    expectError(
      await idempotentRequest(intruder.client, 'POST', `/api/v1/transactions/${expenseId}/correct`, {
        body: {
          replacement: {
            type: 'EXPENSE',
            date: utcToday(),
            accountId: intruderCash.id,
            amount: '12.00',
            categories: [{ categoryId: intruderFood.id, amount: '12.00' }],
          },
        },
      }),
      404,
      'NOT_FOUND',
    );

    const foreignAccount = await createTransaction(intruder.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: ownerCash.id,
      amount: '1.00',
      categories: [{ categoryId: intruderFood.id, amount: '1.00' }],
    });
    expectError(foreignAccount, 404, 'NOT_FOUND');
    const foreignCategory = await createTransaction(intruder.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: intruderCash.id,
      amount: '1.00',
      categories: [{ categoryId: ownerFood.id, amount: '1.00' }],
    });
    expectError(foreignCategory, 404, 'NOT_FOUND');
    const foreignTag = await createTransaction(intruder.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: intruderCash.id,
      amount: '1.00',
      categories: [{ categoryId: intruderFood.id, amount: '1.00' }],
      tagIds: [ownerTag.id],
    });
    expectError(foreignTag, 404, 'NOT_FOUND');
    const foreignOriginal = await createTransaction(intruder.client, {
      type: 'REFUND',
      date: utcToday(),
      accountId: intruderCash.id,
      amount: '1.00',
      categories: [{ categoryId: intruderFood.id, amount: '1.00' }],
      originalTransactionId: expenseId,
    });
    expectError(foreignOriginal, 404, 'NOT_FOUND');

    // Foreign failures wrote no transactions or corrections for the intruder.
    expect(await countForUser('transactions', intruder.userId)).toBe(0);
    expect(await countForUser('corrections', intruder.userId)).toBe(0);
  });

  it('replays same-key same-body responses byte-identically and rejects different bodies with 409', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const payload = {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: cash.id,
      amount: '25.00',
      categories: [{ categoryId: food.id, amount: '25.00' }],
      payee: 'Lunch',
    };
    const key = generateIdempotencyKey();
    const first = await idempotentRequest(user.client, 'POST', '/api/v1/transactions', {
      key,
      body: payload,
    });
    expect(first.status).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    const reordered = await user.client
      .post('/api/v1/transactions', undefined, { idempotencyKey: key })
      .set('Content-Type', 'application/json')
      .send(
        `{ "payee": "Lunch", "categories": [ { "amount": "25.00", "categoryId": "${food.id}" } ],
           "amount": "25.00", "accountId": "${cash.id}", "date": "${utcToday()}", "type": "EXPENSE" }`,
      );
    expect(reordered.status).toBe(201);
    expect(reordered.headers['idempotency-replayed']).toBe('true');
    expect(reordered.headers['cache-control']).toBe('no-store');
    expect(reordered.text).toBe(first.text);
    expect(await countForUser('transactions', user.userId)).toBe(1);
    expect(await idempotencyRowsFor(user.userId)).toHaveLength(1);

    const differentBody = await idempotentRequest(user.client, 'POST', '/api/v1/transactions', {
      key,
      body: { ...payload, amount: '26.00', categories: [{ categoryId: food.id, amount: '26.00' }] },
    });
    expectError(differentBody, 409, 'IDEMPOTENCY_KEY_REUSED');
    expect(differentBody.headers['idempotency-replayed']).toBeUndefined();
    expect(await countForUser('transactions', user.userId)).toBe(1);

    // Endpoint-level replay for reverse and correct.
    const firstBody = first.body as TransactionDto;
    const reverseKey = generateIdempotencyKey();
    const reverseFirst = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${firstBody.id}/reverse`,
      { key: reverseKey },
    );
    expect(reverseFirst.status).toBe(201);
    const reverseReplay = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${firstBody.id}/reverse`,
      { key: reverseKey },
    );
    expect(reverseReplay.status).toBe(201);
    expect(reverseReplay.headers['idempotency-replayed']).toBe('true');
    expect(reverseReplay.text).toBe(reverseFirst.text);
    expect(await countForUser('transactions', user.userId)).toBe(2);

    const secondExpense = await createTransaction(user.client, {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: cash.id,
      amount: '30.00',
      categories: [{ categoryId: food.id, amount: '30.00' }],
    });
    expect(secondExpense.status).toBe(201);
    const secondId = (secondExpense.body as TransactionDto).id;
    const reverseOtherWithSameKey = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${secondId}/reverse`,
      { key: reverseKey },
    );
    expectError(reverseOtherWithSameKey, 409, 'IDEMPOTENCY_KEY_REUSED');

    const correctKey = generateIdempotencyKey();
    const replacementPayload = {
      replacement: {
        type: 'EXPENSE',
        date: utcToday(),
        accountId: cash.id,
        amount: '31.00',
        categories: [{ categoryId: food.id, amount: '31.00' }],
      },
    };
    const correctFirst = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${secondId}/correct`,
      { key: correctKey, body: replacementPayload },
    );
    expect(correctFirst.status).toBe(201);
    const correctReplay = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${secondId}/correct`,
      { key: correctKey, body: replacementPayload },
    );
    expect(correctReplay.status).toBe(201);
    expect(correctReplay.headers['idempotency-replayed']).toBe('true');
    expect(correctReplay.text).toBe(correctFirst.text);
    expect(await countForUser('corrections', user.userId)).toBe(1);
    const correctDifferent = await idempotentRequest(
      user.client,
      'POST',
      `/api/v1/transactions/${secondId}/correct`,
      {
        key: correctKey,
        body: {
          replacement: {
            ...replacementPayload.replacement,
            amount: '32.00',
            categories: [{ categoryId: food.id, amount: '32.00' }],
          },
        },
      },
    );
    expectError(correctDifferent, 409, 'IDEMPOTENCY_KEY_REUSED');
    expect(await countForUser('corrections', user.userId)).toBe(1);
  });

  it('records 4xx business failures under the idempotency key and replays the same error body', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const key = generateIdempotencyKey();
    const body = {
      type: 'EXPENSE',
      date: utcToday(),
      accountId: cash.id,
      amount: '0.00',
      categories: [{ categoryId: food.id, amount: '0.00' }],
    };
    const first = await idempotentRequest(user.client, 'POST', '/api/v1/transactions', {
      key,
      body,
    });
    expectError(first, 422, 'VALIDATION_FAILED');
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    const replay = await idempotentRequest(user.client, 'POST', '/api/v1/transactions', {
      key,
      body,
    });
    expect(replay.status).toBe(422);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.text).toBe(first.text);
    expect(replay.headers['x-request-id']).toBe(
      (first.body as { error: { requestId: string } }).error.requestId,
    );
    expect(await countForUser('transactions', user.userId)).toBe(0);
    const rows = await idempotencyRowsFor(user.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      scope: IDEMPOTENCY_SCOPES.TRANSACTIONS_CREATE,
      response_status: 422,
    });
  });

  it('rolls the posting back when the in-transaction audit insert fails', async () => {
    const user = await newUser();
    const cash = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const requestId = randomUUID();
    await expect(
      pools.withUserTx(user.userId, async (client) => {
        const validated = await validator.validateEntry(client, user.userId, {
          type: 'EXPENSE',
          date: utcToday(),
          accountId: cash.id,
          amount: '9.00',
          categories: [{ categoryId: food.id, amount: '9.00' }],
        });
        const posted = await engine.postValidatedEntry(client, user.userId, validated);
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.TRANSACTION_POST,
          actorId: user.userId,
          targetId: posted.id,
          requestId,
          metadata: { payee: 'not allow-listed' } as never,
        });
      }),
    ).rejects.toThrow(/not allow-listed/);
    expect(await countForUser('transactions', user.userId)).toBe(0);
    expect(await countForUser('postings', user.userId)).toBe(0);
    expect(await ledgerAuditRowsFor(user.userId)).toHaveLength(0);
    expect(await countForUser('ledger_accounts', user.userId)).toBe(1);
  });
  it('enforces the max tag count cap so responses stay within the 16 KB idempotency limit', async () => {
    const user = await newUser();
    const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const tagIds: string[] = [];
    for (let i = 0; i < 21; i += 1) {
      tagIds.push((await insertTagFixture(pools, user.userId)).id);
    }
    const date = daysAgo(1);
    const tooMany = await createTransaction(user.client, {
      type: 'EXPENSE',
      date,
      accountId: account.id,
      amount: '10.00',
      categories: [{ categoryId: food.id, amount: '10.00' }],
      tagIds,
    });
    expect(tooMany.status).toBe(422);
    expect((tooMany.body as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
    expect(
      (
        tooMany.body as {
          error: { fields: Array<{ path: string; code: string }> };
        }
      ).error.fields,
    ).toContainEqual(expect.objectContaining({ path: 'tagIds', code: 'TOO_MANY_ITEMS' }));

    const key = generateIdempotencyKey();
    const capped = await createTransaction(
      user.client,
      {
        type: 'EXPENSE',
        date,
        accountId: account.id,
        amount: '10.00',
        categories: [{ categoryId: food.id, amount: '10.00' }],
        tagIds: tagIds.slice(0, 20),
      },
      key,
    );
    expect(capped.status).toBe(201);
    expect((capped.body as TransactionDto).tagIds).toHaveLength(20);
    const storedSize = await ownerQuery<{ size: number }>(
      `SELECT pg_column_size(response_body)::int AS size
         FROM idempotency_keys
        WHERE user_id = $1::uuid AND key = $2`,
      [user.userId, key],
    );
    expect(storedSize[0]?.size ?? 0).toBeLessThanOrEqual(16384);
  });

});
