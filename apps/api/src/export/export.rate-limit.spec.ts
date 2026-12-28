import { HOUR_MS } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import type { AppConfig } from '../config/index.js';
import type { SharedDatabase } from '../db/index.js';
import { rateLimitScopeKeyHash } from '../ratelimit/index.js';
import { FakeRateLimitStore } from '../../test/unit/rate-limit-store-fake.js';
import {
  DEFAULT_EXPORT_ADDRESS_LIMIT,
  DEFAULT_EXPORT_USER_LIMIT,
  EXPORT_LIMIT_ENV,
  loadExportLimitConfig,
} from './export.config.js';
import {
  EXPORT_ADDRESS_SCOPE,
  EXPORT_USER_SCOPE,
  ExportRateLimitService,
} from './export.rate-limit.js';

const HMAC_KEY = 'unit-test-export-rate-limit-hmac-key-32-bytes';
const T0 = Date.UTC(2026, 0, 1, 10, 0, 0);
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const ADDRESS = '203.0.113.7';

function fakeConfig(): AppConfig {
  return {
    get: () => ({ rateLimitHmacKey: HMAC_KEY }),
  } as unknown as AppConfig;
}

function makeService(store: FakeRateLimitStore, clock: () => number): ExportRateLimitService {
  return new ExportRateLimitService(
    store as unknown as SharedDatabase,
    fakeConfig(),
    clock,
  );
}

async function catchRateLimited(promise: Promise<unknown>): Promise<SeerError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SeerError) return error;
    throw error;
  }
  throw new Error('expected SeerError');
}

describe('export limit config', () => {
  it('defaults to the contract values: 3 per user and 10 per address per hour', () => {
    expect(loadExportLimitConfig({})).toEqual({
      userLimit: DEFAULT_EXPORT_USER_LIMIT,
      addressLimit: DEFAULT_EXPORT_ADDRESS_LIMIT,
    });
    expect(DEFAULT_EXPORT_USER_LIMIT).toBe(3);
    expect(DEFAULT_EXPORT_ADDRESS_LIMIT).toBe(10);
  });

  it('reads env overrides and rejects invalid values', () => {
    expect(
      loadExportLimitConfig({
        [EXPORT_LIMIT_ENV.USER_LIMIT]: '1',
        [EXPORT_LIMIT_ENV.ADDRESS_LIMIT]: '2',
      }),
    ).toEqual({ userLimit: 1, addressLimit: 2 });
    expect(() => loadExportLimitConfig({ [EXPORT_LIMIT_ENV.USER_LIMIT]: '0' })).toThrow();
    expect(() => loadExportLimitConfig({ [EXPORT_LIMIT_ENV.ADDRESS_LIMIT]: 'x' })).toThrow();
  });
});

describe('ExportRateLimitService', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of Object.values(EXPORT_LIMIT_ENV)) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of Object.values(EXPORT_LIMIT_ENV)) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('uses distinct user and address scopes and hashes both keys with HMAC(scope, subject)', async () => {
    expect(EXPORT_USER_SCOPE).toBe('profile.export.user.hour');
    expect(EXPORT_ADDRESS_SCOPE).toBe('profile.export.address.hour');
    expect(EXPORT_USER_SCOPE).not.toBe(EXPORT_ADDRESS_SCOPE);

    let now = T0;
    const store = new FakeRateLimitStore();
    const service = makeService(store, () => now);
    await service.consume(USER_A, ADDRESS);

    const userRows = store.rowsForScope(EXPORT_USER_SCOPE);
    const addressRows = store.rowsForScope(EXPORT_ADDRESS_SCOPE);
    expect(userRows).toHaveLength(1);
    expect(addressRows).toHaveLength(1);
    expect(userRows[0]?.count).toBe(1);
    expect(addressRows[0]?.count).toBe(1);
    expect(userRows[0]?.keyHash).toHaveLength(32);
    expect(addressRows[0]?.keyHash).toHaveLength(32);
    expect(userRows[0]?.keyHash.equals(rateLimitScopeKeyHash(HMAC_KEY, EXPORT_USER_SCOPE, USER_A))).toBe(
      true,
    );
    expect(
      addressRows[0]?.keyHash.equals(rateLimitScopeKeyHash(HMAC_KEY, EXPORT_ADDRESS_SCOPE, ADDRESS)),
    ).toBe(true);
    expect(userRows[0]?.keyHash.equals(Buffer.from(USER_A, 'utf8'))).toBe(false);
    expect(addressRows[0]?.keyHash.equals(Buffer.from(ADDRESS, 'utf8'))).toBe(false);
    expect(userRows[0]?.windowStartMs).toBe(T0);
    expect(addressRows[0]?.windowStartMs).toBe(T0);
    now += 1;
    expect(now).toBe(T0 + 1);
  });

  it('enforces 3 per user per hour, returns remaining-window Retry-After and never increments blocked requests', async () => {
    let now = T0;
    const store = new FakeRateLimitStore();
    const service = makeService(store, () => now);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await expect(service.consume(USER_A, ADDRESS)).resolves.toBeUndefined();
    }
    const blocked = await catchRateLimited(service.consume(USER_A, ADDRESS));
    expect(blocked.status).toBe(429);
    expect(blocked.code).toBe('RATE_LIMITED');
    expect(blocked.retryAfterSeconds).toBe(3600);

    // Blocked requests never increment either bucket.
    expect(store.rowsForScope(EXPORT_USER_SCOPE)[0]?.count).toBe(3);
    expect(store.rowsForScope(EXPORT_ADDRESS_SCOPE)[0]?.count).toBe(3);

    // Retry-After is the remaining window in whole seconds (rounded up).
    now = T0 + 10 * 60 * 1000;
    const later = await catchRateLimited(service.consume(USER_A, ADDRESS));
    expect(later.retryAfterSeconds).toBe(3000);
    expect(store.rowsForScope(EXPORT_USER_SCOPE)[0]?.count).toBe(3);
    expect(store.rowsForScope(EXPORT_ADDRESS_SCOPE)[0]?.count).toBe(3);

    now = T0 + HOUR_MS - 1500;
    const atEdge = await catchRateLimited(service.consume(USER_A, ADDRESS));
    expect(atEdge.retryAfterSeconds).toBe(2);
  });

  it('enforces 10 per address across users and does not increment the blocked user bucket', async () => {
    const now = T0;
    const store = new FakeRateLimitStore();
    const service = makeService(store, () => now);
    const users = Array.from({ length: 11 }, (_, index) => `user-${String(index)}`);
    for (let index = 0; index < 10; index += 1) {
      await expect(service.consume(users[index] ?? '', ADDRESS)).resolves.toBeUndefined();
    }
    expect(store.rowsForScope(EXPORT_ADDRESS_SCOPE)[0]?.count).toBe(10);
    expect(store.rowsForScope(EXPORT_USER_SCOPE)).toHaveLength(10);

    const eleventhUser = users[10] ?? '';
    const blocked = await catchRateLimited(service.consume(eleventhUser, ADDRESS));
    expect(blocked.status).toBe(429);
    expect(blocked.code).toBe('RATE_LIMITED');
    expect(blocked.retryAfterSeconds).toBe(3600);
    expect(store.rowsForScope(EXPORT_ADDRESS_SCOPE)[0]?.count).toBe(10);
    // The user bucket row was created by the check but not incremented because the address
    // bucket denied the request.
    const eleventhRows = store
      .rowsForScope(EXPORT_USER_SCOPE)
      .filter((row) => row.keyHash.equals(rateLimitScopeKeyHash(HMAC_KEY, EXPORT_USER_SCOPE, eleventhUser)));
    expect(eleventhRows).toHaveLength(1);
    expect(eleventhRows[0]?.count).toBe(0);

    // A different address is unaffected by the exhausted address bucket for this user.
    await expect(service.consume(eleventhUser, '198.51.100.9')).resolves.toBeUndefined();
  });

  it('honours env-configured small limits', async () => {
    process.env[EXPORT_LIMIT_ENV.USER_LIMIT] = '1';
    process.env[EXPORT_LIMIT_ENV.ADDRESS_LIMIT] = '2';
    const now = T0;
    const store = new FakeRateLimitStore();
    const service = makeService(store, () => now);
    await expect(service.consume(USER_A, ADDRESS)).resolves.toBeUndefined();
    const userBlocked = await catchRateLimited(service.consume(USER_A, ADDRESS));
    expect(userBlocked.status).toBe(429);
    expect(store.rowsForScope(EXPORT_USER_SCOPE)[0]?.count).toBe(1);
    expect(store.rowsForScope(EXPORT_ADDRESS_SCOPE)[0]?.count).toBe(1);

    await expect(service.consume(USER_B, ADDRESS)).resolves.toBeUndefined();
    expect(store.rowsForScope(EXPORT_ADDRESS_SCOPE)[0]?.count).toBe(2);
    const addressBlocked = await catchRateLimited(service.consume(USER_B, ADDRESS));
    expect(addressBlocked.status).toBe(429);
    expect(store.rowsForScope(EXPORT_ADDRESS_SCOPE)[0]?.count).toBe(2);
  });
});
