import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import request from 'supertest';
import type { ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { rateLimitScopeKeyHash } from '../../src/ratelimit/index.js';
import {
  USAGE_LIMIT_ENV,
  USAGE_READ_SCOPE,
  USAGE_WRITE_SCOPE,
  type UsageLimitConfig,
} from '../../src/usagelimits/index.js';
import { createIntegrationPools, uniqueSuffix, withOwnerClient } from './helpers.js';
import {
  createIdentityTestApp,
  type TestIdentityApp,
} from './identity-helpers.js';
import {
  generateIdempotencyKey,
  idempotentRequest,
  insertAccountFixture,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerTestUser,
} from './ledger-helpers.js';

function setUsageEnv(values: Partial<Record<string, string>>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function clearUsageEnv(): Promise<void> {
  for (const key of Object.values(USAGE_LIMIT_ENV)) delete process.env[key];
}

function expectRateLimited(response: {
  status: number;
  body: unknown;
  headers: Record<string, unknown>;
}): void {
  expect(response.status).toBe(429);
  expect((response.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
  const retryAfter = String(response.headers['retry-after'] ?? '');
  expect(retryAfter).toMatch(/^[0-9]+$/);
  expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
  expect(Number(retryAfter)).toBeLessThanOrEqual(60);
}

describe('per-user authenticated usage limits and meta currencies (PostgreSQL 16)', () => {
  const readLimit = 3;
  const writeLimit = 2;
  let app: INestApplication;
  let server: Server;
  let config: ApiConfig;
  let pools: DatabasePools;

  beforeAll(async () => {
    setUsageEnv({
      [USAGE_LIMIT_ENV.READ_LIMIT]: String(readLimit),
      [USAGE_LIMIT_ENV.WRITE_LIMIT]: String(writeLimit),
      [USAGE_LIMIT_ENV.BURST_ALLOWANCE]: '0',
    });
    const testApp: TestIdentityApp = await createIdentityTestApp();
    app = testApp.app;
    server = testApp.server;
    config = testApp.config;
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
    await clearUsageEnv();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  async function signup(): Promise<LedgerTestUser> {
    return signupLedgerUser({ server, config });
  }

  async function usageCounter(
    scope: string,
    userId: string,
  ): Promise<{ count: number | null; keyHash: Buffer | null }> {
    const keyHash = rateLimitScopeKeyHash(config.rateLimitHmacKey, scope, userId);
    return withOwnerClient(async (client) => {
      const result = await client.query<{ count: number; key_hash: Buffer }>(
        `SELECT count, key_hash FROM auth_rate_limits
          WHERE scope = $1 AND key_hash = $2
          ORDER BY window_start DESC LIMIT 1`,
        [scope, keyHash],
      );
      const row = result.rows[0];
      return { count: row?.count ?? null, keyHash: row?.key_hash ?? null };
    });
  }

  it('serves GET /meta/currencies publicly with the ten seeded currencies', async () => {
    const res = await request(server).get('/api/v1/meta/currencies');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(res.body).toEqual({
      items: [
        { code: 'LKR', decimalPlaces: 2 },
        { code: 'USD', decimalPlaces: 2 },
        { code: 'EUR', decimalPlaces: 2 },
        { code: 'GBP', decimalPlaces: 2 },
        { code: 'INR', decimalPlaces: 2 },
        { code: 'AUD', decimalPlaces: 2 },
        { code: 'JPY', decimalPlaces: 0 },
        { code: 'SGD', decimalPlaces: 2 },
        { code: 'AED', decimalPlaces: 2 },
        { code: 'CAD', decimalPlaces: 2 },
      ],
    });
  });

  it('limits authenticated GET reads per user per minute and does not count blocked requests', async () => {
    const user = await signup();
    for (let i = 0; i < readLimit; i += 1) {
      const res = await user.client.get('/api/v1/accounts');
      expect(res.status).toBe(200);
    }
    const blocked = await user.client.get('/api/v1/accounts');
    expectRateLimited(blocked);
    expect((blocked.body as { error: { requestId: string } }).error.requestId).toBe(
      blocked.headers['x-request-id'],
    );
    const counter = await usageCounter(USAGE_READ_SCOPE, user.userId);
    expect(counter.count).toBe(readLimit);
    expect(counter.keyHash?.length).toBe(32);
    expect(counter.keyHash?.equals(Buffer.from(user.userId, 'utf8'))).toBe(false);

    const blockedAgain = await user.client.get('/api/v1/accounts');
    expectRateLimited(blockedAgain);
    const counterAfter = await usageCounter(USAGE_READ_SCOPE, user.userId);
    expect(counterAfter.count).toBe(readLimit);
  });

  it('limits authenticated financial writes per user per minute', async () => {
    const user = await signup();
    const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
    const statuses: number[] = [];
    for (let i = 0; i < writeLimit; i += 1) {
      const res = await idempotentRequest(user.client, 'PATCH', `/api/v1/accounts/${account.id}`, {
        key: generateIdempotencyKey(),
        body: { name: `Wallet ${String(i)}` },
      });
      expect(res.status).toBe(200);
      statuses.push(res.status);
    }
    const blocked = await idempotentRequest(user.client, 'PATCH', `/api/v1/accounts/${account.id}`, {
      key: generateIdempotencyKey(),
      body: { name: 'Blocked' },
    });
    expectRateLimited(blocked);
    expect(statuses).toEqual([200, 200]);
    const counter = await usageCounter(USAGE_WRITE_SCOPE, user.userId);
    expect(counter.count).toBe(writeLimit);
    // The blocked request did not increment the counter or change the row.
    const blockedAgain = await idempotentRequest(
      user.client,
      'PATCH',
      `/api/v1/accounts/${account.id}`,
      { key: generateIdempotencyKey(), body: { name: 'Blocked again' } },
    );
    expectRateLimited(blockedAgain);
    expect((await usageCounter(USAGE_WRITE_SCOPE, user.userId)).count).toBe(writeLimit);
    const stored = await withOwnerClient(async (client) => {
      const res = await client.query<{ name: string }>(
        'SELECT name FROM accounts WHERE id = $1::uuid',
        [account.id],
      );
      return res.rows[0]?.name;
    });
    expect(stored).toBe(`Wallet ${String(writeLimit - 1)}`);
  });

  it('counts authenticated M1 reads as reads and excludes non-financial M1 writes', async () => {
    const user = await signup();
    // GET /session is an authenticated read and consumes the read budget.
    for (let i = 0; i < readLimit; i += 1) {
      const route = i % 2 === 0 ? '/api/v1/session' : '/api/v1/sessions';
      const res = await user.client.get(route);
      expect(res.status).toBe(200);
    }
    expectRateLimited(await user.client.get('/api/v1/accounts'));
    expect((await usageCounter(USAGE_READ_SCOPE, user.userId)).count).toBe(readLimit);

    // Logout is a non-financial M1 write and does not touch the write counter.
    const logout = await user.client.delete('/api/v1/session');
    expect(logout.status).toBe(204);
    expect((await usageCounter(USAGE_WRITE_SCOPE, user.userId)).count).toBeNull();
  });

  it('counts GET /settings as a read and does not count PATCH /settings as a financial write', async () => {
    const user = await signup();
    for (let i = 0; i < readLimit; i += 1) {
      const res = await user.client.get('/api/v1/settings');
      expect(res.status).toBe(200);
    }
    expectRateLimited(await user.client.get('/api/v1/settings'));
    expect((await usageCounter(USAGE_READ_SCOPE, user.userId)).count).toBe(readLimit);

    const patch = await user.client.patch('/api/v1/settings', {
      preferences: { theme: 'light' },
    });
    expect(patch.status).toBe(200);
    expect((await usageCounter(USAGE_WRITE_SCOPE, user.userId)).count).toBeNull();
  });

  it('does not consume usage counters on idempotent replays', async () => {
    const user = await signup();
    const key = generateIdempotencyKey();
    const body = { name: `Replay_${uniqueSuffix()}` };
    const first = await idempotentRequest(user.client, 'POST', '/api/v1/tags', { key, body });
    expect(first.status).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();

    for (let i = 0; i < 4; i += 1) {
      const replay = await idempotentRequest(user.client, 'POST', '/api/v1/tags', { key, body });
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotency-replayed']).toBe('true');
      expect(replay.body).toEqual(first.body);
    }
    expect((await usageCounter(USAGE_WRITE_SCOPE, user.userId)).count).toBe(1);

    const second = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
      key: generateIdempotencyKey(),
      body: { name: `Replay2_${uniqueSuffix()}` },
    });
    expect(second.status).toBe(201);
    expect((await usageCounter(USAGE_WRITE_SCOPE, user.userId)).count).toBe(2);

    const blocked = await idempotentRequest(user.client, 'POST', '/api/v1/tags', {
      key: generateIdempotencyKey(),
      body: { name: `Blocked_${uniqueSuffix()}` },
    });
    expectRateLimited(blocked);
    expect((await usageCounter(USAGE_WRITE_SCOPE, user.userId)).count).toBe(2);
  });

  it('exercises burst allowance > 0 for reads and financial writes', async () => {
    setUsageEnv({
      [USAGE_LIMIT_ENV.READ_LIMIT]: '2',
      [USAGE_LIMIT_ENV.WRITE_LIMIT]: '1',
      [USAGE_LIMIT_ENV.BURST_ALLOWANCE]: '1',
    });
    const burstApp = await createIdentityTestApp();
    try {
      const user = await signupLedgerUser({ server: burstApp.server, config: burstApp.config });
      for (let i = 0; i < 3; i += 1) {
        const res = await user.client.get('/api/v1/session');
        expect(res.status).toBe(200);
      }
      expectRateLimited(await user.client.get('/api/v1/accounts'));
      expect((await usageCounter(USAGE_READ_SCOPE, user.userId)).count).toBe(3);

      const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });
      for (let i = 0; i < 2; i += 1) {
        const res = await idempotentRequest(user.client, 'PATCH', `/api/v1/accounts/${account.id}`, {
          key: generateIdempotencyKey(),
          body: { name: `Burst ${String(i)}` },
        });
        expect(res.status).toBe(200);
      }
      expectRateLimited(
        await idempotentRequest(user.client, 'PATCH', `/api/v1/accounts/${account.id}`, {
          key: generateIdempotencyKey(),
          body: { name: 'Burst blocked' },
        }),
      );
      expect((await usageCounter(USAGE_WRITE_SCOPE, user.userId)).count).toBe(2);
    } finally {
      await burstApp.close();
      setUsageEnv({
        [USAGE_LIMIT_ENV.READ_LIMIT]: String(readLimit),
        [USAGE_LIMIT_ENV.WRITE_LIMIT]: String(writeLimit),
        [USAGE_LIMIT_ENV.BURST_ALLOWANCE]: '0',
      });
    }
  });

  it('uses the contract defaults when environment overrides are absent', async () => {
    await clearUsageEnv();
    const { loadUsageLimitConfig } = await import('../../src/usagelimits/index.js');
    const defaults: UsageLimitConfig = loadUsageLimitConfig({});
    expect(defaults).toEqual({ readLimit: 300, writeLimit: 60, burstAllowance: 10 });
  });
});
