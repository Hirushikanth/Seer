import { jest } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { EXPORT_CSV_FILE_NAMES } from '../../src/export/export.csv.js';
import { EXPORT_LIMIT_ENV } from '../../src/export/export.config.js';
import { EXPORT_ADDRESS_SCOPE, EXPORT_USER_SCOPE } from '../../src/export/export.rate-limit.js';
import type { AccountDto } from '../../src/ledger/accounts/account.types.js';
import type { Draft } from '../../src/ledger/drafts/draft.types.js';
import type { Rate } from '../../src/ledger/rates/rates.types.js';
import type { TagDto } from '../../src/ledger/tags/tag.types.js';
import type { TransactionDto } from '../../src/ledger/transactions/transactions.types.js';
import { rateLimitScopeKeyHash } from '../../src/ratelimit/index.js';
import { createIntegrationPools, withOwnerClient } from './helpers.js';
import { createIdentityTestApp, type TestIdentityApp } from './identity-helpers.js';
import {
  findBuiltinCategoryFixture,
  generateIdempotencyKey,
  idempotentRequest,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerTestUser,
} from './ledger-helpers.js';

jest.setTimeout(180_000);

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

interface ExportJsonBody {
  exportVersion: number;
  generatedAt: string;
  user: Record<string, unknown>;
  accounts: Array<{
    id: string;
    name: string;
    type: string;
    currency: string;
    status: string;
    description: string | null;
    withdrawalFee: string | null;
    creditLimit: string | null;
    dueDay: number | null;
    openingBalance: { transactionId: string; date: string; amount: string } | null;
  }>;
  categories: Array<{
    id: string;
    name: string;
    kind: string;
    parentId: string | null;
    archivedAt: string | null;
    systemKey: string | null;
    builtIn: boolean;
  }>;
  tags: Array<{ id: string; name: string; archivedAt: string | null; used: boolean }>;
  drafts: Array<{
    id: string;
    data: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
    expiresAt: string;
  }>;
  transactions: Array<{
    id: string;
    type: string;
    effectiveDate: string;
    postedAt: string;
    payee: string | null;
    notes: string | null;
    fx: { rate: string; rateDate: string; source: string } | null;
    originalTransactionId: string | null;
    reversedById: string | null;
    correction: { id: string; role: string } | null;
    tagIds: string[];
    postings: Array<{
      id: string;
      ledgerAccountId: string;
      amount: string;
      currency: string;
      accountId: string | null;
      categoryId: string | null;
      systemCode: string | null;
    }>;
  }>;
  budgets: Array<{
    id: string;
    month: string;
    categoryId: string | null;
    limit: string;
    currency: string;
  }>;
  manualRates: Array<{
    id: string;
    base: string;
    quote: string;
    date: string;
    rate: string;
    source: string;
    fetchedAt: string;
  }>;
  ratesUsed: Array<{
    id: string;
    base: string;
    quote: string;
    date: string;
    rate: string;
    source: string;
    fetchedAt: string;
  }>;
}

interface SeededExportUser {
  user: LedgerTestUser;
  lkrAccount: AccountDto;
  usdAccount: AccountDto;
  foodCategoryId: string;
  salaryCategoryId: string;
  travelTag: TagDto;
  formulaTag: TagDto;
  draft: Draft;
  draftPayload: Record<string, unknown>;
  expenseTx: TransactionDto;
  incomeTx: TransactionDto;
  transferTx: TransactionDto;
  budgetId: string;
  manualRate: Rate;
  globalRates: Array<{ id: string; base: string; quote: string; date: string; rate: string }>;
  excludedGlobalRateIds: string[];
  otherUserId: string;
  otherManualRateId: string;
  otherAccountId: string;
  otherTagId: string;
}

interface ParsedZipEntry {
  readonly name: string;
  readonly data: Buffer;
}

function readStoredZip(buffer: Buffer): ParsedZipEntry[] {
  const eocdOffset = buffer.length - 22;
  if (eocdOffset < 0 || buffer.readUInt32LE(eocdOffset) !== 0x06054b50) {
    throw new Error('missing EOCD record');
  }
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (centralOffset + centralSize !== eocdOffset) throw new Error('central directory bounds');
  const entries: ParsedZipEntry[] = [];
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error('bad central signature');
    const method = buffer.readUInt16LE(cursor + 10);
    if (method !== 0) throw new Error('unexpected compression method');
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    if (compressedSize !== uncompressedSize) throw new Error('stored size mismatch');
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('ascii');
    cursor += 46 + nameLength + extraLength + commentLength;
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('bad local signature');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    entries.push({ name, data: Buffer.from(buffer.subarray(dataStart, dataStart + compressedSize)) });
  }
  return entries;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let index = 0;
  let inQuotes = false;
  while (index < text.length) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
        } else {
          inQuotes = false;
          index += 1;
        }
      } else {
        field += char ?? '';
        index += 1;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      index += 1;
    } else if (char === ',') {
      row.push(field);
      field = '';
      index += 1;
    } else if (char === '\r' && text[index + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      index += 2;
    } else {
      field += char ?? '';
      index += 1;
    }
  }
  if (inQuotes) throw new Error('unterminated quote');
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function parseCsvFile(
  entries: readonly ParsedZipEntry[],
  name: string,
): { header: string[]; rows: Array<Record<string, string>> } {
  const entry = entries.find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`missing zip entry ${name}`);
  const parsed = parseCsv(entry.data.toString('utf8'));
  const header = parsed[0] ?? [];
  const rows = parsed.slice(1).map((cells) => {
    const record: Record<string, string> = {};
    header.forEach((column, columnIndex) => {
      record[column] = cells[columnIndex] ?? '';
    });
    return record;
  });
  return { header, rows };
}

function forbiddenKey(key: string): boolean {
  return /password|passwd|hash|token|secret|csrf|recovery|credential|salt|session/i.test(key);
}

function collectKeys(value: unknown, keys: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
    return;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      keys.add(key);
      collectKeys(child, keys);
    }
  }
}

function requestIdOf(response: request.Response): string {
  return String(response.headers['x-request-id'] ?? '');
}

async function ownerQuery<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return withOwnerClient(async (client) => {
    const result = await client.query<Record<string, unknown>>(sql, params);
    return result.rows as unknown as T[];
  });
}

async function resetAuthRateLimits(): Promise<void> {
  await withOwnerClient(async (client) => {
    await client.query('DELETE FROM auth_rate_limits');
  });
}

async function ownerInsertGlobalRate(
  base: string,
  quote: string,
  date: string,
  rate: string,
  source: string,
): Promise<string> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
       VALUES (NULL, $1::char(3), $2::char(3), $3::date, $4::numeric, $5)
       RETURNING id::text AS id`,
      [base, quote, date, rate, source],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new Error('global rate insert failed');
    return id;
  });
}

async function auditRowsForRequest(requestId: string): Promise<AuditRow[]> {
  return ownerQuery<AuditRow>(
    `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
            outcome, request_id::text AS request_id, address_hash, metadata
       FROM audit_events WHERE request_id = $1::uuid ORDER BY id`,
    [requestId],
  );
}

describe('data export endpoint (PostgreSQL 16)', () => {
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

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  async function seedExportUser(): Promise<SeededExportUser> {
    const user = await signupLedgerUser({ server, config });
    const settings = await user.client.patch('/api/v1/settings', {
      reportingCurrency: 'LKR',
      timeZone: 'Asia/Colombo',
      preferences: { theme: 'dark', dateFormat: 'YYYY-MM-DD' },
    });
    expect(settings.status).toBe(200);

    const food = await findBuiltinCategoryFixture(pools, user.userId, 'expense_food');
    const salary = await findBuiltinCategoryFixture(pools, user.userId, 'income_salary');

    const lkrRes = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'Cash Wallet',
        type: 'CASH',
        currency: 'LKR',
        description: 'Primary cash',
        openingBalance: { date: '2025-01-01', amount: '1250.50' },
      },
    });
    expect(lkrRes.status).toBe(201);
    const lkrAccount = lkrRes.body as AccountDto;

    const usdRes = await idempotentRequest(user.client, 'POST', '/api/v1/accounts', {
      body: {
        name: 'USD Bank',
        type: 'BANK',
        currency: 'USD',
        withdrawalFee: '2.00',
        openingBalance: { date: '2025-01-05', amount: '100.00' },
      },
    });
    expect(usdRes.status).toBe(201);
    const usdAccount = usdRes.body as AccountDto;

    const travelRes = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
      body: { name: 'Travel' },
    });
    expect(travelRes.status).toBe(201);
    const travelTag = travelRes.body as TagDto;
    const formulaRes = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
      body: { name: '=Tag' },
    });
    expect(formulaRes.status).toBe(201);
    const formulaTag = formulaRes.body as TagDto;

    const draftPayload: Record<string, unknown> = {
      type: 'EXPENSE',
      date: '2025-03-01',
      accountId: lkrAccount.id,
      amount: '12.50',
      payee: 'Draft Payee',
      notes: 'draft note',
    };
    const draftRes = await idempotentRequest(user.client, 'POST', '/api/v1/transaction-drafts', {
      body: draftPayload,
    });
    expect(draftRes.status).toBe(201);
    const draft = draftRes.body as Draft;

    const expenseRes = await idempotentRequest(user.client, 'POST', '/api/v1/transactions', {
      body: {
        type: 'EXPENSE',
        date: '2025-02-10',
        accountId: lkrAccount.id,
        amount: '25.50',
        categories: [{ categoryId: food.id, amount: '25.50' }],
        payee: '=SUM(A1)',
        notes: '+cmd|calc',
        tagIds: [travelTag.id, formulaTag.id],
      },
    });
    expect(expenseRes.status).toBe(201);
    const expenseTx = expenseRes.body as TransactionDto;

    const incomeRes = await idempotentRequest(user.client, 'POST', '/api/v1/transactions', {
      body: {
        type: 'INCOME',
        date: '2025-02-15',
        accountId: usdAccount.id,
        amount: '300.00',
        categories: [{ categoryId: salary.id, amount: '300.00' }],
        payee: 'Employer',
        notes: 'salary',
      },
    });
    expect(incomeRes.status).toBe(201);
    const incomeTx = incomeRes.body as TransactionDto;

    const transferRes = await idempotentRequest(user.client, 'POST', '/api/v1/transactions', {
      body: {
        type: 'TRANSFER',
        date: '2025-02-20',
        sourceAccountId: lkrAccount.id,
        destinationAccountId: usdAccount.id,
        amountSent: '30500.00',
        amountReceived: '100.00',
        fee: '0',
      },
    });
    expect(transferRes.status).toBe(201);
    const transferTx = transferRes.body as TransactionDto;

    const budgetRes = await idempotentRequest(user.client, 'POST', '/api/v1/budgets', {
      body: { month: '2025-02-01', categoryId: food.id, limit: '500.00', currency: 'LKR' },
    });
    expect(budgetRes.status).toBe(201);
    const budgetId = (budgetRes.body as { id: string }).id;

    const manualRateRes = await idempotentRequest(user.client, 'POST', '/api/v1/rates/manual', {
      body: { base: 'USD', quote: 'LKR', date: '2025-02-01', rate: '305.5' },
    });
    expect(manualRateRes.status).toBe(201);
    const manualRate = manualRateRes.body as Rate;

    const usdLkr1 = await ownerInsertGlobalRate('USD', 'LKR', '2025-01-01', '300.1234', 'FRANKFURTER');
    const lkrUsd1 = await ownerInsertGlobalRate('LKR', 'USD', '2025-01-01', '0.003333', 'FRANKFURTER');
    const usdLkr2 = await ownerInsertGlobalRate('USD', 'LKR', '2025-02-01', '301.0000', 'OTHER');
    const excludedEurUsd = await ownerInsertGlobalRate('EUR', 'USD', '2025-01-01', '1.1000', 'FRANKFURTER');
    const excludedUsdGbp = await ownerInsertGlobalRate('USD', 'GBP', '2025-01-01', '0.8', 'FRANKFURTER');

    // A second user with their own rows to prove cross-tenant isolation in the export.
    const other = await signupLedgerUser({ server, config });
    const otherAccountId = await pools.withUserTx(other.userId, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO accounts (user_id, name, type, currency)
         VALUES ($1::uuid, 'Intruder Account', 'CASH', 'EUR')
         RETURNING id::text AS id`,
        [other.userId],
      );
      const id = inserted.rows[0]?.id;
      if (!id) throw new Error('other account insert failed');
      return id;
    });
    const otherTagId = await pools.withUserTx(other.userId, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO tags (user_id, name) VALUES ($1::uuid, 'IntruderTag') RETURNING id::text AS id`,
        [other.userId],
      );
      const id = inserted.rows[0]?.id;
      if (!id) throw new Error('other tag insert failed');
      return id;
    });
    const otherManualRateId = await withOwnerClient(async (client) => {
      const result = await client.query<{ id: string }>(
        `INSERT INTO exchange_rates (user_id, base, quote, rate_date, rate, source)
         VALUES ($1::uuid, 'EUR', 'USD', '2025-01-01', '1.2', 'MANUAL')
         RETURNING id::text AS id`,
        [other.userId],
      );
      const id = result.rows[0]?.id;
      if (!id) throw new Error('other manual rate insert failed');
      return id;
    });

    return {
      user,
      lkrAccount,
      usdAccount,
      foodCategoryId: food.id,
      salaryCategoryId: salary.id,
      travelTag,
      formulaTag,
      draft,
      draftPayload,
      expenseTx,
      incomeTx,
      transferTx,
      budgetId,
      manualRate,
      globalRates: [
        { id: lkrUsd1, base: 'LKR', quote: 'USD', date: '2025-01-01', rate: '0.003333' },
        { id: usdLkr1, base: 'USD', quote: 'LKR', date: '2025-01-01', rate: '300.1234' },
        { id: usdLkr2, base: 'USD', quote: 'LKR', date: '2025-02-01', rate: '301.0000' },
      ],
      excludedGlobalRateIds: [excludedEurUsd, excludedUsdGbp],
      otherUserId: other.userId,
      otherManualRateId,
      otherAccountId,
      otherTagId,
    };
  }

  it('returns one UTF-8 JSON document of owned data plus rates used, with an audit row', async () => {
    const seeded = await seedExportUser();
    const { user } = seeded;
    const response = await user.client.post('/api/v1/profile/export', { format: 'json' });
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-disposition']).toMatch(
      /^attachment; filename="seer-export-\d{8}T\d{6}Z\.json"$/,
    );
    const requestId = requestIdOf(response);
    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const body = response.body as ExportJsonBody;
    expect(Object.keys(body).sort()).toEqual([
      'accounts',
      'budgets',
      'categories',
      'drafts',
      'exportVersion',
      'generatedAt',
      'manualRates',
      'ratesUsed',
      'tags',
      'transactions',
      'user',
    ]);
    expect(body.exportVersion).toBe(1);
    expect(new Date(body.generatedAt).toISOString()).toBe(body.generatedAt);

    // User profile/settings fields safe to expose; no credential material anywhere.
    expect(body.user).toEqual({
      id: user.userId,
      username: user.username,
      reportingCurrency: 'LKR',
      timeZone: 'Asia/Colombo',
      preferences: { theme: 'dark', dateFormat: 'YYYY-MM-DD' },
      adultAttestedAt: expect.any(String),
      termsVersion: config.termsVersion,
      privacyNoticeVersion: config.privacyNoticeVersion,
      createdAt: expect.any(String),
      deletionRequestedAt: null,
      deletionEffectiveAt: null,
    });
    const keys = new Set<string>();
    collectKeys(body, keys);
    for (const key of keys) expect(forbiddenKey(key)).toBe(false);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('$argon2');
    expect(serialized).not.toContain(user.password);
    expect(serialized).not.toMatch(/password_hash|token_hash|csrf_token_hash|code_hash/);

    // Accounts with opening-balance info; exact decimal strings.
    expect(body.accounts).toHaveLength(2);
    const cash = body.accounts.find((account) => account.id === seeded.lkrAccount.id);
    const bank = body.accounts.find((account) => account.id === seeded.usdAccount.id);
    expect(cash).toMatchObject({
      id: seeded.lkrAccount.id,
      name: 'Cash Wallet',
      type: 'CASH',
      currency: 'LKR',
      status: 'ACTIVE',
      description: 'Primary cash',
      withdrawalFee: null,
      creditLimit: null,
      dueDay: null,
    });
    expect(bank).toMatchObject({
      id: seeded.usdAccount.id,
      name: 'USD Bank',
      type: 'BANK',
      currency: 'USD',
      status: 'ACTIVE',
      withdrawalFee: '2.00',
      creditLimit: null,
      dueDay: null,
    });
    const openingRows = await ownerQuery<{ id: string; amount: string }>(
      `SELECT t.id::text AS id, p.amount::text AS amount
         FROM transactions t
         JOIN postings p ON p.transaction_id = t.id AND p.user_id = t.user_id
         JOIN ledger_accounts l ON l.id = p.ledger_account_id AND l.user_id = p.user_id
        WHERE t.user_id = $1::uuid AND t.type = 'OPENING_BALANCE'
          AND t.effective_date = '2025-01-01' AND l.account_id = $2::uuid`,
      [user.userId, seeded.lkrAccount.id],
    );
    expect(openingRows).toHaveLength(1);
    expect(cash?.openingBalance).toEqual({
      transactionId: openingRows[0]?.id,
      date: '2025-01-01',
      amount: '1250.50',
    });
    expect(bank?.openingBalance).toMatchObject({
      date: '2025-01-05',
      amount: '100.00',
      transactionId: expect.any(String),
    });

    // Categories include the 15 seeded built-ins.
    expect(body.categories).toHaveLength(15);
    expect(body.categories.find((category) => category.id === seeded.foodCategoryId)).toEqual({
      id: seeded.foodCategoryId,
      name: 'Food',
      kind: 'EXPENSE',
      parentId: null,
      archivedAt: null,
      systemKey: 'expense_food',
      builtIn: true,
    });

    // Tags (including the dangerous-looking free-text name).
    expect(body.tags.map((tag) => tag.name).sort()).toEqual(['=Tag', 'Travel']);
    expect(body.tags.every((tag) => tag.used && tag.archivedAt === null)).toBe(true);

    // Draft with NUL-free data and expiry = updatedAt + 90 days.
    expect(body.drafts).toHaveLength(1);
    expect(body.drafts[0]).toMatchObject({
      id: seeded.draft.id,
      data: seeded.draftPayload,
      createdAt: seeded.draft.createdAt,
      updatedAt: seeded.draft.updatedAt,
      expiresAt: seeded.draft.expiresAt,
    });
    expect(new Date(body.drafts[0]?.expiresAt ?? '').getTime()).toBe(
      new Date(seeded.draft.updatedAt).getTime() + 90 * 24 * 60 * 60 * 1000,
    );

    // Posted transactions with postings: 2 opening balances + expense + income + transfer.
    expect(body.transactions).toHaveLength(5);
    const expense = body.transactions.find((tx) => tx.id === seeded.expenseTx.id);
    expect(expense).toMatchObject({
      id: seeded.expenseTx.id,
      type: 'EXPENSE',
      effectiveDate: '2025-02-10',
      postedAt: seeded.expenseTx.postedAt,
      payee: '=SUM(A1)',
      notes: '+cmd|calc',
      fx: null,
      originalTransactionId: null,
      reversedById: null,
      correction: null,
    });
    expect([...(expense?.tagIds ?? [])].sort()).toEqual(
      [seeded.travelTag.id, seeded.formulaTag.id].sort(),
    );
    expect((expense?.postings ?? []).map((posting) => posting.amount).sort()).toEqual([
      '-25.50',
      '25.50',
    ]);
    expect((expense?.postings ?? []).every((posting) => posting.currency === 'LKR')).toBe(true);
    expect(expense?.postings.find((posting) => posting.accountId === seeded.lkrAccount.id)).toMatchObject({
      amount: '-25.50',
      currency: 'LKR',
      accountId: seeded.lkrAccount.id,
      categoryId: null,
      systemCode: null,
    });
    expect(
      expense?.postings.find((posting) => posting.categoryId === seeded.foodCategoryId),
    ).toMatchObject({
      amount: '25.50',
      currency: 'LKR',
      accountId: null,
      categoryId: seeded.foodCategoryId,
      systemCode: null,
    });

    const income = body.transactions.find((tx) => tx.id === seeded.incomeTx.id);
    expect(income).toMatchObject({
      type: 'INCOME',
      effectiveDate: '2025-02-15',
      postedAt: seeded.incomeTx.postedAt,
      payee: 'Employer',
      notes: 'salary',
    });
    expect((income?.postings ?? []).map((posting) => posting.amount).sort()).toEqual([
      '-300.00',
      '300.00',
    ]);
    expect((income?.postings ?? []).every((posting) => posting.currency === 'USD')).toBe(true);

    const transfer = body.transactions.find((tx) => tx.id === seeded.transferTx.id);
    expect(transfer?.type).toBe('TRANSFER');
    expect(transfer?.effectiveDate).toBe('2025-02-20');
    expect(transfer?.fx).toEqual(seeded.transferTx.fx);
    expect(transfer?.postings).toHaveLength(seeded.transferTx.postings.length);
    for (const responsePosting of seeded.transferTx.postings) {
      expect(
        transfer?.postings.find(
          (posting) =>
            posting.amount === responsePosting.amount &&
            posting.currency === responsePosting.currency &&
            posting.accountId === (responsePosting.accountId ?? null) &&
            posting.categoryId === (responsePosting.categoryId ?? null) &&
            posting.systemCode === (responsePosting.system ?? null),
        ),
      ).toBeDefined();
    }
    expect((transfer?.postings ?? []).some((posting) => posting.systemCode === 'FX_CLEARING')).toBe(
      true,
    );

    // Opening balance transaction exports with its two postings in exact decimal strings.
    const openingTx = body.transactions.find(
      (tx) => tx.id === cash?.openingBalance?.transactionId,
    );
    expect(openingTx).toMatchObject({ type: 'OPENING_BALANCE', effectiveDate: '2025-01-01' });
    expect((openingTx?.postings ?? []).map((posting) => posting.amount).sort()).toEqual([
      '-1250.50',
      '1250.50',
    ]);
    expect(
      (openingTx?.postings ?? []).some(
        (posting) =>
          posting.systemCode === 'OPENING_EQUITY' && posting.amount === '-1250.50',
      ),
    ).toBe(true);

    // Budgets.
    expect(body.budgets).toEqual([
      {
        id: seeded.budgetId,
        month: '2025-02-01',
        categoryId: seeded.foodCategoryId,
        limit: '500.00',
        currency: 'LKR',
      },
    ]);

    // The user's manual rates only (never another user's).
    expect(body.manualRates).toHaveLength(1);
    expect(body.manualRates[0]).toEqual({
      id: seeded.manualRate.id,
      base: 'USD',
      quote: 'LKR',
      date: '2025-02-01',
      rate: '305.5',
      source: 'MANUAL',
      fetchedAt: expect.any(String),
    });
    expect(body.manualRates.some((rate) => rate.id === seeded.otherManualRateId)).toBe(false);

    // Fetched rows used: all global rows whose pair currencies both appear in the user's data
    // (LKR and USD here), deterministic order, excluding EUR/GBP pairs.
    expect(body.ratesUsed.map((rate) => rate.id)).toEqual(
      seeded.globalRates.map((rate) => rate.id),
    );
    expect(
      body.ratesUsed.map((rate) => ({
        base: rate.base,
        quote: rate.quote,
        date: rate.date,
        rate: rate.rate,
        source: rate.source,
      })),
    ).toEqual([
      { base: 'LKR', quote: 'USD', date: '2025-01-01', rate: '0.003333', source: 'FRANKFURTER' },
      { base: 'USD', quote: 'LKR', date: '2025-01-01', rate: '300.1234', source: 'FRANKFURTER' },
      { base: 'USD', quote: 'LKR', date: '2025-02-01', rate: '301.0000', source: 'OTHER' },
    ]);
    for (const excluded of seeded.excludedGlobalRateIds) {
      expect(body.ratesUsed.some((rate) => rate.id === excluded)).toBe(false);
    }

    // Cross-tenant isolation: nothing from the other user appears.
    const bodyText = JSON.stringify(body);
    expect(bodyText).not.toContain(seeded.otherUserId);
    expect(bodyText).not.toContain(seeded.otherAccountId);
    expect(bodyText).not.toContain(seeded.otherTagId);
    expect(body.manualRates.some((rate) => rate.id === seeded.otherManualRateId)).toBe(false);
    expect(body.ratesUsed.some((rate) => rate.id === seeded.otherManualRateId)).toBe(false);
    expect(bodyText).not.toContain('Intruder');

    // privacy.export audit row with actor user, only allow-listed metadata.
    const audits = await auditRowsForRequest(requestId);
    expect(audits).toHaveLength(1);
    const audit = audits[0];
    expect(audit).toMatchObject({
      actor_id: user.userId,
      action: 'privacy.export',
      target_type: 'user',
      target_id: user.userId,
      outcome: 'SUCCESS',
      request_id: requestId,
      metadata: { scope: 'profile.export.json' },
    });
    expect(audit?.address_hash).toBeInstanceOf(Buffer);
    expect(audit?.address_hash?.length).toBe(32);

    // Both rate-limit buckets were consumed with HMAC-hashed keys.
    const limiterRows = await ownerQuery<{ scope: string; count: number; key_hash: Buffer }>(
      `SELECT scope, count, key_hash FROM auth_rate_limits
        WHERE scope = ANY($1::text[]) ORDER BY scope`,
      [[EXPORT_USER_SCOPE, EXPORT_ADDRESS_SCOPE]],
    );
    expect(limiterRows).toHaveLength(2);
    const userRow = limiterRows.find((row) => row.scope === EXPORT_USER_SCOPE);
    const addressRow = limiterRows.find((row) => row.scope === EXPORT_ADDRESS_SCOPE);
    expect(userRow?.count).toBe(1);
    expect(addressRow?.count).toBe(1);
    expect(userRow?.key_hash).toHaveLength(32);
    expect(addressRow?.key_hash).toHaveLength(32);
    expect(
      userRow?.key_hash.equals(
        rateLimitScopeKeyHash(config.rateLimitHmacKey, EXPORT_USER_SCOPE, user.userId),
      ),
    ).toBe(true);
    expect(userRow?.key_hash.equals(Buffer.from(user.userId, 'utf8'))).toBe(false);
    expect(addressRow?.key_hash.equals(Buffer.from('127.0.0.1', 'utf8'))).toBe(false);
  });

  it('returns a ZIP attachment of neutralized CSVs that unzip and parse cleanly', async () => {
    const seeded = await seedExportUser();
    const { user } = seeded;
    const response = await user.client
      .post('/api/v1/profile/export', { format: 'csv' })
      .buffer(true)
      .parse((rawResponse, callback) => {
        const chunks: Buffer[] = [];
        rawResponse.on('data', (chunk: Buffer) => chunks.push(chunk));
        rawResponse.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/zip');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-disposition']).toMatch(
      /^attachment; filename="seer-export-\d{8}T\d{6}Z\.zip"$/,
    );
    const requestId = requestIdOf(response);
    const zipBody = response.body as unknown;
    expect(Buffer.isBuffer(zipBody)).toBe(true);
    const zipBuffer = zipBody as Buffer;

    // Real-tool check when unzip is available on the host.
    const directory = mkdtempSync(join(tmpdir(), 'seer-export-it-'));
    try {
      const zipPath = join(directory, 'export.zip');
      writeFileSync(zipPath, zipBuffer);
      if (existsSync('/usr/bin/unzip')) {
        const testResult = spawnSync('/usr/bin/unzip', ['-t', zipPath], { encoding: 'utf8' });
        expect(testResult.status).toBe(0);
        expect(testResult.stdout).toMatch(/No errors detected/);
        const listResult = spawnSync('/usr/bin/unzip', ['-l', zipPath], { encoding: 'utf8' });
        expect(listResult.status).toBe(0);
        for (const name of EXPORT_CSV_FILE_NAMES) {
          expect(listResult.stdout).toContain(name);
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }

    const entries = readStoredZip(zipBuffer);
    expect(entries.map((entry) => entry.name)).toEqual([...EXPORT_CSV_FILE_NAMES]);
    for (const entry of entries) {
      const parsed = parseCsv(entry.data.toString('utf8'));
      const header = parsed[0] ?? [];
      expect(header.length).toBeGreaterThan(0);
      for (const row of parsed) expect(row).toHaveLength(header.length);
    }

    const accounts = parseCsvFile(entries, 'accounts.csv');
    expect(accounts.rows).toHaveLength(2);
    const cashRow = accounts.rows.find((row) => row['id'] === seeded.lkrAccount.id);
    const bankRow = accounts.rows.find((row) => row['id'] === seeded.usdAccount.id);
    expect(cashRow?.['name']).toBe('Cash Wallet');
    expect(cashRow?.['openingBalanceDate']).toBe('2025-01-01');
    expect(cashRow?.['openingBalanceAmount']).toBe('1250.50');
    expect(bankRow?.['withdrawalFee']).toBe('2.00');
    expect(bankRow?.['openingBalanceAmount']).toBe('100.00');

    const tags = parseCsvFile(entries, 'tags.csv');
    expect(tags.rows.map((row) => row['name']).sort()).toEqual(["'=Tag", 'Travel']);
    expect(tags.rows.every((row) => row['used'] === 'true')).toBe(true);

    const transactions = parseCsvFile(entries, 'transactions.csv');
    expect(transactions.rows).toHaveLength(5);
    const expenseRow = transactions.rows.find((row) => row['id'] === seeded.expenseTx.id);
    expect(expenseRow?.['payee']).toBe("'=SUM(A1)");
    expect(expenseRow?.['notes']).toBe("'+cmd|calc");
    expect(expenseRow?.['fxRate']).toBe('');
    expect(expenseRow?.['tagIds']).toBe(
      [seeded.travelTag.id, seeded.formulaTag.id].sort().join(';'),
    );
    const transferRow = transactions.rows.find((row) => row['id'] === seeded.transferTx.id);
    expect(transferRow?.['fxRate']).toBe(seeded.transferTx.fx?.rate);
    expect(transferRow?.['fxRateDate']).toBe('2025-02-20');
    expect(transferRow?.['fxSource']).toBe('MANUAL');

    const postings = parseCsvFile(entries, 'postings.csv');
    const expensePostings = postings.rows.filter(
      (row) => row['transactionId'] === seeded.expenseTx.id,
    );
    expect(expensePostings.map((row) => row['amount']).sort()).toEqual(['-25.50', '25.50']);
    expect(expensePostings.every((row) => row['currency'] === 'LKR')).toBe(true);

    const drafts = parseCsvFile(entries, 'drafts.csv');
    expect(drafts.rows).toHaveLength(1);
    expect(drafts.rows[0]?.['id']).toBe(seeded.draft.id);
    expect(JSON.parse(drafts.rows[0]?.['data'] ?? '{}')).toEqual(seeded.draftPayload);
    expect(drafts.rows[0]?.['expiresAt']).toBe(seeded.draft.expiresAt);

    const budgets = parseCsvFile(entries, 'budgets.csv');
    expect(budgets.rows).toEqual([
      {
        id: seeded.budgetId,
        month: '2025-02-01',
        categoryId: seeded.foodCategoryId,
        limit: '500.00',
        currency: 'LKR',
      },
    ]);

    const manualRates = parseCsvFile(entries, 'manual-rates.csv');
    expect(manualRates.rows).toHaveLength(1);
    expect(manualRates.rows[0]).toMatchObject({
      id: seeded.manualRate.id,
      base: 'USD',
      quote: 'LKR',
      date: '2025-02-01',
      rate: '305.5',
      source: 'MANUAL',
    });

    const ratesUsed = parseCsvFile(entries, 'rates-used.csv');
    expect(ratesUsed.rows.map((row) => row['id'])).toEqual(
      seeded.globalRates.map((rate) => rate.id),
    );
    expect(ratesUsed.rows.map((row) => row['rate'])).toEqual([
      '0.003333',
      '300.1234',
      '301.0000',
    ]);

    const settings = parseCsvFile(entries, 'settings.csv');
    const settingsMap = new Map(settings.rows.map((row) => [row['field'], row['value']]));
    expect(settingsMap.get('username')).toBe(user.username);
    expect(settingsMap.get('reportingCurrency')).toBe('LKR');
    expect(settingsMap.get('timeZone')).toBe('Asia/Colombo');
    expect(JSON.parse(settingsMap.get('preferences') ?? '{}')).toEqual({
      theme: 'dark',
      dateFormat: 'YYYY-MM-DD',
    });
    expect(settingsMap.get('deletionRequestedAt')).toBe('');

    const categories = parseCsvFile(entries, 'categories.csv');
    expect(categories.rows).toHaveLength(15);
    expect(categories.rows.find((row) => row['id'] === seeded.foodCategoryId)).toMatchObject({
      id: seeded.foodCategoryId,
      name: 'Food',
      kind: 'EXPENSE',
      systemKey: 'expense_food',
      builtIn: 'true',
    });

    const audits = await auditRowsForRequest(requestId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_id: user.userId,
      action: 'privacy.export',
      target_type: 'user',
      target_id: user.userId,
      outcome: 'SUCCESS',
      metadata: { scope: 'profile.export.csv' },
    });
  });

  it('requires a session, CSRF and Origin, validates format, and ignores Idempotency-Key', async () => {
    const unauthenticated = await request(server)
      .post('/api/v1/profile/export')
      .set('Origin', config.appOrigin)
      .send({ format: 'json' });
    expect(unauthenticated.status).toBe(401);
    expect((unauthenticated.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');

    const user = await signupLedgerUser({ server, config });
    const noCsrf = await user.client.post(
      '/api/v1/profile/export',
      { format: 'json' },
      { omitCsrf: true },
    );
    expect(noCsrf.status).toBe(403);
    expect((noCsrf.body as { error: { code: string } }).error.code).toBe('CSRF_INVALID');

    const noOrigin = await user.client.post(
      '/api/v1/profile/export',
      { format: 'json' },
      { omitOrigin: true },
    );
    expect(noOrigin.status).toBe(403);
    expect((noOrigin.body as { error: { code: string } }).error.code).toBe('ORIGIN_REJECTED');

    const invalidBodies: Array<{ body: unknown; path: string; code: string }> = [
      { body: {}, path: 'format', code: 'REQUIRED' },
      { body: { format: 'xml' }, path: 'format', code: 'INVALID_ENUM' },
      { body: { format: 'json', extra: true }, path: 'extra', code: 'UNKNOWN_FIELD' },
    ];
    for (const testCase of invalidBodies) {
      await resetAuthRateLimits();
      const response = await user.client.post('/api/v1/profile/export', testCase.body);
      expect(response.status).toBe(422);
      const error = (response.body as {
        error: { code: string; requestId: string; fields: Array<{ path: string; code: string }> };
      }).error;
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.requestId).toBe(response.headers['x-request-id']);
      expect(error.fields).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: testCase.path, code: testCase.code })]),
      );
    }
    const auditRows = await ownerQuery<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit_events
        WHERE actor_id = $1::uuid AND action = 'privacy.export'`,
      [user.userId],
    );
    expect(auditRows[0]?.count).toBe(0);

    // Export needs no Idempotency-Key; a supplied header is ignored and no key row is stored.
    await resetAuthRateLimits();
    const idempotencyBefore = await ownerQuery<{ count: number }>(
      'SELECT count(*)::int AS count FROM idempotency_keys WHERE user_id = $1::uuid',
      [user.userId],
    );
    const withKey = await user.client.post(
      '/api/v1/profile/export',
      { format: 'json' },
      { idempotencyKey: generateIdempotencyKey() },
    );
    expect(withKey.status).toBe(200);
    expect(withKey.headers['idempotency-replayed']).toBeUndefined();
    const idempotencyAfter = await ownerQuery<{ count: number }>(
      'SELECT count(*)::int AS count FROM idempotency_keys WHERE user_id = $1::uuid',
      [user.userId],
    );
    expect(idempotencyAfter[0]?.count).toBe(idempotencyBefore[0]?.count);
  });

  it('limits exports to 3 per user per hour with Retry-After and no increment when blocked', async () => {
    const user = await signupLedgerUser({ server, config });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const ok = await user.client.post('/api/v1/profile/export', { format: 'json' });
      expect(ok.status).toBe(200);
      expect(ok.headers['cache-control']).toBe('no-store');
    }
    const blocked = await user.client.post('/api/v1/profile/export', { format: 'json' });
    expect(blocked.status).toBe(429);
    expect((blocked.body as { error: { code: string; requestId: string } }).error.code).toBe(
      'RATE_LIMITED',
    );
    expect((blocked.body as { error: { requestId: string } }).error.requestId).toBe(
      blocked.headers['x-request-id'],
    );
    const retryAfter = String(blocked.headers['retry-after'] ?? '');
    expect(retryAfter).toMatch(/^[0-9]+$/);
    expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
    expect(Number(retryAfter)).toBeLessThanOrEqual(3600);
    const again = await user.client.post('/api/v1/profile/export', { format: 'json' });
    expect(again.status).toBe(429);

    const rows = await ownerQuery<{ scope: string; count: number; key_hash: Buffer }>(
      `SELECT scope, count, key_hash FROM auth_rate_limits
        WHERE scope = ANY($1::text[]) ORDER BY scope`,
      [[EXPORT_USER_SCOPE, EXPORT_ADDRESS_SCOPE]],
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.count === 3)).toBe(true);
    const userRow = rows.find((row) => row.scope === EXPORT_USER_SCOPE);
    expect(
      userRow?.key_hash.equals(
        rateLimitScopeKeyHash(config.rateLimitHmacKey, EXPORT_USER_SCOPE, user.userId),
      ),
    ).toBe(true);
    const auditCount = await ownerQuery<{ count: number }>(
      `SELECT count(*)::int AS count FROM audit_events
        WHERE actor_id = $1::uuid AND action = 'privacy.export'`,
      [user.userId],
    );
    expect(auditCount[0]?.count).toBe(3);
  });

  it('limits exports to 10 per network address per hour across users', async () => {
    const users = [
      await signupLedgerUser({ server, config }),
      await signupLedgerUser({ server, config }),
      await signupLedgerUser({ server, config }),
      await signupLedgerUser({ server, config }),
    ];
    const first = users[0];
    const second = users[1];
    const third = users[2];
    const fourth = users[3];
    if (!first || !second || !third || !fourth) throw new Error('signup failed');
    for (const user of [first, second, third]) {
      for (let i = 0; i < 3; i += 1) {
        const ok = await user.client.post('/api/v1/profile/export', { format: 'json' });
        expect(ok.status).toBe(200);
      }
    }
    const tenth = await fourth.client.post('/api/v1/profile/export', { format: 'json' });
    expect(tenth.status).toBe(200);
    // 11th request from the same address is blocked by the address bucket even though this user
    // has only used 1 of their 3 per-user exports.
    const blocked = await fourth.client.post('/api/v1/profile/export', { format: 'json' });
    expect(blocked.status).toBe(429);
    expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(String(blocked.headers['retry-after'] ?? '')).toMatch(/^[0-9]+$/);

    const rows = await ownerQuery<{ scope: string; count: number }>(
      `SELECT scope, count FROM auth_rate_limits
        WHERE scope = ANY($1::text[]) ORDER BY scope`,
      [[EXPORT_USER_SCOPE, EXPORT_ADDRESS_SCOPE]],
    );
    const addressRow = rows.find((row) => row.scope === EXPORT_ADDRESS_SCOPE);
    expect(addressRow?.count).toBe(10);
    const userRows = await ownerQuery<{ count: number }>(
      `SELECT count FROM auth_rate_limits WHERE scope = $1::text`,
      [EXPORT_USER_SCOPE],
    );
    expect(userRows.map((row) => row.count).sort()).toEqual([1, 3, 3, 3]);
  });

  it('honours env-configured small limits', async () => {
    process.env[EXPORT_LIMIT_ENV.USER_LIMIT] = '5';
    process.env[EXPORT_LIMIT_ENV.ADDRESS_LIMIT] = '2';
    const smallApp = await createIdentityTestApp();
    try {
      await resetLedgerTestState();
      const user = await signupLedgerUser({ server: smallApp.server, config: smallApp.config });
      const first = await user.client.post('/api/v1/profile/export', { format: 'json' });
      expect(first.status).toBe(200);
      const second = await user.client.post('/api/v1/profile/export', { format: 'json' });
      expect(second.status).toBe(200);
      const blocked = await user.client.post('/api/v1/profile/export', { format: 'json' });
      expect(blocked.status).toBe(429);
      expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
      const rows = await ownerQuery<{ scope: string; count: number }>(
        `SELECT scope, count FROM auth_rate_limits
          WHERE scope = ANY($1::text[]) ORDER BY scope`,
        [[EXPORT_USER_SCOPE, EXPORT_ADDRESS_SCOPE]],
      );
      expect(rows.find((row) => row.scope === EXPORT_ADDRESS_SCOPE)?.count).toBe(2);
      expect(rows.find((row) => row.scope === EXPORT_USER_SCOPE)?.count).toBe(2);
    } finally {
      await smallApp.close();
      delete process.env[EXPORT_LIMIT_ENV.USER_LIMIT];
      delete process.env[EXPORT_LIMIT_ENV.ADDRESS_LIMIT];
    }
  });
});
