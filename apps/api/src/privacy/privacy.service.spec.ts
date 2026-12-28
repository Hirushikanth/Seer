import type { QueryResult, QueryResultRow } from 'pg';
import { randomUUID } from 'node:crypto';
import type { QueryExecutor, SharedDatabase } from '../db/index.js';
import type { AppConfig } from '../config/index.js';
import { HOUR_MS } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import { RATE_LIMIT_RULES, rateLimitAddressHash, rateLimitScopeKeyHash } from '../ratelimit/index.js';
import {
  FakeRateLimitStore,
  isRateLimitSql,
} from '../../test/unit/rate-limit-store-fake.js';
import {
  DEFAULT_PRIVACY_CONTACT_LIMIT,
  PRIVACY_LIMIT_ENV,
  loadPrivacyLimitConfig,
} from './privacy.config.js';
import { PrivacyService } from './privacy.service.js';

const HMAC_KEY = 'unit-test-privacy-rate-limit-hmac-key-32-bytes';
const T0 = Date.UTC(2026, 0, 1, 10, 0, 0);
const ADDRESS = '203.0.113.50';

function fakeConfig(): AppConfig {
  return {
    get: () => ({ rateLimitHmacKey: HMAC_KEY }),
  } as unknown as AppConfig;
}

interface RecordedQuery {
  readonly text: string;
  readonly values: unknown[];
}

function resultOf<R extends QueryResultRow>(rows: R[]): QueryResult<R> {
  return { rows, command: 'INSERT', rowCount: rows.length, oid: 0, fields: [] };
}

function makeHarness(clock: () => number = () => T0) {
  const store = new FakeRateLimitStore();
  const recorded: RecordedQuery[] = [];
  const client: QueryExecutor = {
    query: async <R extends QueryResultRow = QueryResultRow>(
      text: string,
      values: unknown[] = [],
    ): Promise<QueryResult<R>> => {
      if (isRateLimitSql(text)) return store.query<R>(text, values);
      recorded.push({ text, values });
      return resultOf([] as R[]);
    },
  };
  const db = {
    withAuthTx: async <T>(fn: (inner: QueryExecutor) => Promise<T>): Promise<T> => fn(client),
  } as unknown as SharedDatabase;
  const service = new PrivacyService(db, fakeConfig(), clock);
  return { store, recorded, service };
}

function privacyInserts(recorded: readonly RecordedQuery[]): RecordedQuery[] {
  return recorded.filter((query) => query.text.includes('INSERT INTO privacy_requests'));
}

function auditInserts(recorded: readonly RecordedQuery[]): RecordedQuery[] {
  return recorded.filter((query) => query.text.includes('INSERT INTO audit_events'));
}

function meta() {
  return { requestId: randomUUID(), address: ADDRESS };
}

async function catchSeerError(promise: Promise<unknown>): Promise<SeerError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SeerError) return error;
    throw error;
  }
  throw new Error('expected SeerError');
}

describe('privacy contact limit config', () => {
  it('defaults to 5 per address per hour and honours env overrides', () => {
    expect(DEFAULT_PRIVACY_CONTACT_LIMIT).toBe(5);
    expect(RATE_LIMIT_RULES.PRIVACY_CONTACT_ADDRESS_HOUR).toMatchObject({
      scope: 'privacy.contact.address.hour',
      limit: 5,
      windowMs: HOUR_MS,
    });
    expect(loadPrivacyLimitConfig({})).toEqual({ addressLimit: 5 });
    expect(loadPrivacyLimitConfig({ [PRIVACY_LIMIT_ENV.ADDRESS_LIMIT]: '2' })).toEqual({
      addressLimit: 2,
    });
    expect(() => loadPrivacyLimitConfig({ [PRIVACY_LIMIT_ENV.ADDRESS_LIMIT]: '0' })).toThrow();
    expect(() => loadPrivacyLimitConfig({ [PRIVACY_LIMIT_ENV.ADDRESS_LIMIT]: 'abc' })).toThrow();
  });
});

describe('PrivacyService', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of Object.values(PRIVACY_LIMIT_ENV)) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of Object.values(PRIVACY_LIMIT_ENV)) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('inserts one immutable row and writes the null-actor privacy.request.submit audit within app_auth', async () => {
    const { recorded, service } = makeHarness();
    const response = await service.submit(
      { contact: 'person@example.com', message: 'Please remove my data.' },
      meta(),
    );
    expect(response).toEqual({ accepted: true });

    const inserts = privacyInserts(recorded);
    const audits = auditInserts(recorded);
    expect(inserts).toHaveLength(1);
    expect(audits).toHaveLength(1);
    const insertValues = inserts[0]?.values ?? [];
    const auditValues = audits[0]?.values ?? [];
    const rowId = insertValues[0] as string;
    expect(rowId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(insertValues[1]).toBe('person@example.com');
    expect(insertValues[2]).toBe('Please remove my data.');

    // Audit: NULL actor, action/target pair, target_id = privacy_requests.id.
    expect(auditValues[0]).toBeNull();
    expect(auditValues[1]).toBe('privacy.request.submit');
    expect(auditValues[2]).toBe('privacy_request');
    expect(auditValues[3]).toBe(rowId);
    expect(auditValues[4]).toBe('SUCCESS');
    expect(String(auditValues[5])).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    const addressHash = auditValues[6];
    expect(Buffer.isBuffer(addressHash)).toBe(true);
    expect((addressHash as Buffer).length).toBe(32);
    expect((addressHash as Buffer).equals(rateLimitAddressHash(HMAC_KEY, ADDRESS))).toBe(true);
    expect((addressHash as Buffer).toString('utf8')).not.toContain(ADDRESS);
    expect(auditValues[7]).toBe('{}');

    // Only the privacy_requests insert and audit insert ran outside the rate-limit store.
    for (const query of recorded) {
      expect(query.text).toMatch(/^\s*INSERT INTO (privacy_requests|audit_events)\b/);
      expect(query.text).not.toMatch(/\b(SELECT|UPDATE|DELETE)\b/i);
      expect(query.text).not.toMatch(/\b(users|sessions|trusted_devices|recovery_codes)\b/i);
    }
  });

  it('enforces 5 per address per hour with hashed scope key, Retry-After, and no increment when blocked', async () => {
    let now = T0;
    const { store, recorded, service } = makeHarness(() => now);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(
        service.submit({ contact: `c${String(attempt)}@example.com`, message: `msg ${String(attempt)}` }, meta()),
      ).resolves.toEqual({ accepted: true });
    }
    expect(privacyInserts(recorded)).toHaveLength(5);
    expect(auditInserts(recorded)).toHaveLength(5);

    const rows = store.rowsForScope('privacy.contact.address.hour');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.count).toBe(5);
    expect(rows[0]?.blockedUntilMs).toBeNull();
    expect(rows[0]?.keyHash.equals(
      rateLimitScopeKeyHash(HMAC_KEY, 'privacy.contact.address.hour', ADDRESS),
    )).toBe(true);
    expect(rows[0]?.keyHash.equals(Buffer.from(ADDRESS, 'utf8'))).toBe(false);
    expect(store.rows).toHaveLength(1);

    const blocked = await catchSeerError(
      service.submit({ contact: 'sixth@example.com', message: 'sixth' }, meta()),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.code).toBe('RATE_LIMITED');
    expect(blocked.retryAfterSeconds).toBe(3600);
    expect(privacyInserts(recorded)).toHaveLength(5);
    expect(auditInserts(recorded)).toHaveLength(5);
    expect(rows[0]?.count).toBe(5);

    // Even an invalid body is rate-limited while the bucket is exhausted, and the counter stays.
    now = T0 + 10 * 60 * 1000;
    const stillBlocked = await catchSeerError(service.submit({}, meta()));
    expect(stillBlocked.status).toBe(429);
    expect(stillBlocked.retryAfterSeconds).toBe(3000);
    expect(rows[0]?.count).toBe(5);
    expect(privacyInserts(recorded)).toHaveLength(5);
  });

  it('checks the rate limit before validation and never writes rows for invalid bodies', async () => {
    const { store, recorded, service } = makeHarness();
    const error = await catchSeerError(service.submit({}, meta()));
    expect(error.status).toBe(422);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.fields).toEqual([
      expect.objectContaining({ path: 'contact', code: 'REQUIRED' }),
      expect.objectContaining({ path: 'message', code: 'REQUIRED' }),
    ]);
    expect(recorded).toHaveLength(0);
    expect(store.rowsForScope('privacy.contact.address.hour')[0]?.count).toBe(1);
  });

  it('honours env-configured small limits', async () => {
    process.env[PRIVACY_LIMIT_ENV.ADDRESS_LIMIT] = '1';
    const { recorded, service } = makeHarness();
    await expect(
      service.submit({ contact: 'a@example.com', message: 'first' }, meta()),
    ).resolves.toEqual({ accepted: true });
    const blocked = await catchSeerError(
      service.submit({ contact: 'b@example.com', message: 'second' }, meta()),
    );
    expect(blocked.status).toBe(429);
    expect(privacyInserts(recorded)).toHaveLength(1);
    expect(auditInserts(recorded)).toHaveLength(1);
  });
});
