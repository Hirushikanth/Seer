import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import type { ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { withOwnerClient, uniqueSuffix } from './helpers.js';
import {
  resetIdentityTestState,
  signupUser,
  type SignedUpUser,
  type TestIdentityApp,
} from './identity-helpers.js';

// Shared fixtures for Phase 2 ledger integration lanes. Reuses M1's real signup path
// (signupUser / Argon2 + session cookie + CSRF token) and owner-only cleanup style.

export type LedgerHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface LedgerRequestOptions {
  readonly body?: unknown;
  // Set the Idempotency-Key header only when a string is provided.
  readonly idempotencyKey?: string | null;
  readonly headers?: Readonly<Record<string, string>>;
  readonly omitAuth?: boolean;
  readonly omitCsrf?: boolean;
  readonly omitOrigin?: boolean;
}

export interface LedgerClient {
  readonly server: Server;
  readonly config: ApiConfig;
  readonly user: SignedUpUser;
  readonly userId: string;
  request(method: LedgerHttpMethod, path: string, options?: LedgerRequestOptions): request.Test;
  get(path: string, options?: LedgerRequestOptions): request.Test;
  post(path: string, body?: unknown, options?: LedgerRequestOptions): request.Test;
  put(path: string, body?: unknown, options?: LedgerRequestOptions): request.Test;
  patch(path: string, body?: unknown, options?: LedgerRequestOptions): request.Test;
  delete(path: string, options?: LedgerRequestOptions): request.Test;
}

export function generateIdempotencyKey(): string {
  // 24 random bytes -> 32 base64url chars, inside ^[A-Za-z0-9_-]{16,128}$.
  return randomBytes(24).toString('base64url');
}

function buildRequest(
  client: Omit<LedgerClient, 'request' | 'get' | 'post' | 'put' | 'patch' | 'delete'>,
  method: LedgerHttpMethod,
  path: string,
  options: LedgerRequestOptions = {},
): request.Test {
  const factory = request(client.server);
  let test: request.Test;
  switch (method) {
    case 'GET':
      test = factory.get(path);
      break;
    case 'POST':
      test = factory.post(path);
      break;
    case 'PUT':
      test = factory.put(path);
      break;
    case 'PATCH':
      test = factory.patch(path);
      break;
    case 'DELETE':
      test = factory.delete(path);
      break;
  }
  if (options.omitOrigin !== true) test = test.set('Origin', client.config.appOrigin);
  if (options.omitAuth !== true) test = test.set('Cookie', client.user.cookie);
  if (options.omitCsrf !== true && method !== 'GET') {
    test = test.set('X-CSRF-Token', client.user.csrf);
  }
  if (options.idempotencyKey !== undefined && options.idempotencyKey !== null) {
    test = test.set('Idempotency-Key', options.idempotencyKey);
  }
  if (options.headers !== undefined) {
    for (const [name, value] of Object.entries(options.headers)) {
      test = test.set(name, value);
    }
  }
  if (options.body !== undefined) {
    test = test.send(options.body as string | object);
  }
  return test;
}

export function createLedgerClient(
  server: Server,
  config: ApiConfig,
  user: SignedUpUser,
): LedgerClient {
  const base = { server, config, user, userId: user.userId };
  return {
    ...base,
    request: (method, path, options = {}) => buildRequest(base, method, path, options),
    get: (path, options = {}) => buildRequest(base, 'GET', path, options),
    post: (path, body, options = {}) =>
      buildRequest(base, 'POST', path, {
        ...options,
        ...(body === undefined ? {} : { body }),
      }),
    put: (path, body, options = {}) =>
      buildRequest(base, 'PUT', path, {
        ...options,
        ...(body === undefined ? {} : { body }),
      }),
    patch: (path, body, options = {}) =>
      buildRequest(base, 'PATCH', path, {
        ...options,
        ...(body === undefined ? {} : { body }),
      }),
    delete: (path, options = {}) => buildRequest(base, 'DELETE', path, options),
  };
}

export interface IdempotentRequestOptions {
  readonly body?: unknown;
  // Defaults to a generated valid key; pass an explicit key to test reuse.
  readonly key?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

// Convenience helper for starred endpoints: generates a valid key when one is not supplied and
// sends an authenticated, CSRF-protected, same-origin request.
export function idempotentRequest(
  client: LedgerClient,
  method: LedgerHttpMethod,
  path: string,
  options: IdempotentRequestOptions = {},
): request.Test {
  const key = options.key ?? generateIdempotencyKey();
  const requestOptions: LedgerRequestOptions = {
    idempotencyKey: key,
    ...(options.body === undefined ? {} : { body: options.body }),
    ...(options.headers === undefined ? {} : { headers: options.headers }),
  };
  return client.request(method, path, requestOptions);
}

export interface LedgerTestUser {
  readonly user: SignedUpUser;
  readonly client: LedgerClient;
  readonly userId: string;
  readonly username: string;
  readonly password: string;
  readonly cookie: string;
  readonly csrf: string;
}

export async function signupLedgerUser(
  app: Pick<TestIdentityApp, 'server' | 'config'>,
  overrides: Record<string, unknown> = {},
): Promise<LedgerTestUser> {
  const user = await signupUser(app.server, app.config, overrides);
  return {
    user,
    client: createLedgerClient(app.server, app.config, user),
    userId: user.userId,
    username: user.username,
    password: user.password,
    cookie: user.cookie,
    csrf: user.csrf,
  };
}

// Consistent with resetIdentityTestState(): clears M1 auth counters, all idempotency rows and all
// exchange_rates rows so each test starts with clean shared state. The integration suites share
// one disposable database and run sequentially in one worker, so global fetched rates
// (user_id IS NULL) and manual rates inserted by fixtures would otherwise survive into later
// tests/suites. Tests use unique usernames/fixture names per run.
export async function resetLedgerTestState(): Promise<void> {
  await resetIdentityTestState();
  await withOwnerClient(async (client) => {
    await client.query('DELETE FROM idempotency_keys');
    await client.query('DELETE FROM exchange_rates');
  });
}

export interface AccountFixture {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly type: 'CASH' | 'BANK' | 'EWALLET' | 'CARD';
  readonly currency: string;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly ledgerAccountId: string;
}

export interface AccountFixtureInput {
  readonly name?: string;
  readonly type?: AccountFixture['type'];
  readonly currency?: string;
  readonly description?: string | null;
  readonly withdrawalFee?: string | null;
  readonly creditLimit?: string | null;
  readonly dueDay?: number | null;
}

export async function insertAccountFixture(
  pools: DatabasePools,
  userId: string,
  overrides: AccountFixtureInput = {},
): Promise<AccountFixture> {
  const type = overrides.type ?? 'CASH';
  const name = overrides.name ?? `Acct_${uniqueSuffix()}`;
  const currency = overrides.currency ?? 'LKR';
  const description = overrides.description ?? null;
  const withdrawalFee =
    type === 'BANK' ? (overrides.withdrawalFee ?? '0') : (overrides.withdrawalFee ?? null);
  const creditLimit =
    type === 'CARD' ? (overrides.creditLimit ?? null) : (overrides.creditLimit ?? null);
  const dueDay = type === 'CARD' ? (overrides.dueDay ?? null) : (overrides.dueDay ?? null);
  return pools.withUserTx(userId, async (client) => {
    const inserted = await client.query<{
      id: string;
      name: string;
      type: AccountFixture['type'];
      currency: string;
      status: AccountFixture['status'];
    }>(
      `INSERT INTO accounts
         (user_id, name, type, currency, description, withdrawal_fee, credit_limit, due_day)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id::text AS id, name, type, currency, status`,
      [userId, name, type, currency, description, withdrawalFee, creditLimit, dueDay],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('failed to insert account fixture');
    const ledger = await client.query<{ id: string }>(
      `SELECT id::text AS id FROM ledger_accounts
        WHERE user_id = $1 AND account_id = $2`,
      [userId, row.id],
    );
    const ledgerAccountId = ledger.rows[0]?.id;
    if (!ledgerAccountId) throw new Error('account ledger account was not created');
    return {
      id: row.id,
      userId,
      name: row.name,
      type: row.type,
      currency: row.currency,
      status: row.status,
      ledgerAccountId,
    };
  });
}

export interface CategoryFixture {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly kind: 'INCOME' | 'EXPENSE';
  readonly parentId: string | null;
  readonly systemKey: string | null;
}

export interface CategoryFixtureInput {
  readonly name?: string;
  readonly kind?: CategoryFixture['kind'];
  readonly parentId?: string | null;
  readonly systemKey?: string | null;
}

export async function insertCategoryFixture(
  pools: DatabasePools,
  userId: string,
  overrides: CategoryFixtureInput = {},
): Promise<CategoryFixture> {
  const name = overrides.name ?? `Cat_${uniqueSuffix()}`;
  const kind = overrides.kind ?? 'EXPENSE';
  const parentId = overrides.parentId ?? null;
  const systemKey = overrides.systemKey ?? null;
  return pools.withUserTx(userId, async (client) => {
    const inserted = await client.query<{
      id: string;
      name: string;
      kind: CategoryFixture['kind'];
      parent_id: string | null;
      system_key: string | null;
    }>(
      `INSERT INTO categories (user_id, name, kind, parent_id, system_key)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id::text AS id, name, kind, parent_id::text AS parent_id, system_key`,
      [userId, name, kind, parentId, systemKey],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('failed to insert category fixture');
    return {
      id: row.id,
      userId,
      name: row.name,
      kind: row.kind,
      parentId: row.parent_id,
      systemKey: row.system_key,
    };
  });
}

export interface TagFixture {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
}

export interface TagFixtureInput {
  readonly name?: string;
}

export async function insertTagFixture(
  pools: DatabasePools,
  userId: string,
  overrides: TagFixtureInput = {},
): Promise<TagFixture> {
  const name = overrides.name ?? `Tag_${uniqueSuffix()}`;
  return pools.withUserTx(userId, async (client) => {
    const inserted = await client.query<{ id: string; name: string }>(
      `INSERT INTO tags (user_id, name) VALUES ($1, $2)
       RETURNING id::text AS id, name`,
      [userId, name],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('failed to insert tag fixture');
    return { id: row.id, userId, name: row.name };
  });
}

// Looks up one of the 15 built-in categories seeded at signup (for example
// 'expense_bank_charges'), which ledger fixtures often need.
export async function findBuiltinCategoryFixture(
  pools: DatabasePools,
  userId: string,
  systemKey: string,
): Promise<CategoryFixture> {
  return pools.withUserTx(userId, async (client) => {
    const result = await client.query<{
      id: string;
      name: string;
      kind: CategoryFixture['kind'];
      parent_id: string | null;
      system_key: string | null;
    }>(
      `SELECT id::text AS id, name, kind, parent_id::text AS parent_id, system_key
         FROM categories WHERE user_id = $1 AND system_key = $2`,
      [userId, systemKey],
    );
    const row = result.rows[0];
    if (!row) throw new Error(`built-in category fixture not found: ${systemKey}`);
    return {
      id: row.id,
      userId,
      name: row.name,
      kind: row.kind,
      parentId: row.parent_id,
      systemKey: row.system_key,
    };
  });
}
