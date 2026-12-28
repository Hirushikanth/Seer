import { randomUUID } from 'node:crypto';
import type { QueryExecutor } from '../db/database-pools.js';
import {
  AUDIT_METADATA_KEYS,
  AuditWriter,
  IDENTITY_AUDIT_EVENT_TYPES,
  SEEDED_AUDIT_EVENT_TYPES,
  isSeededAuditEventType,
  validateAuditMetadata,
  type AuditMetadata,
  type AuditTransactionRunner,
} from './index.js';

type RecordedQuery = { text: string; values: unknown[] | undefined };

function createFakeClient(): { client: QueryExecutor; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  const client: QueryExecutor = {
    query: <R>(text: string, values?: unknown[]): Promise<{ rows: R[]; command: string; rowCount: number; oid: number; fields: [] }> => {
      queries.push({ text, values });
      return Promise.resolve({ rows: [] as R[], command: 'INSERT', rowCount: 1, oid: 0, fields: [] });
    },
  };
  return { client, queries };
}

describe('audit registry', () => {
  it('mirrors the 50 seeded audit_event_types pairs', () => {
    expect(Object.keys(SEEDED_AUDIT_EVENT_TYPES)).toHaveLength(50);
    expect(Object.keys(SEEDED_AUDIT_EVENT_TYPES).every((action) => action.length <= 64)).toBe(true);
    expect([...new Set(Object.values(SEEDED_AUDIT_EVENT_TYPES))].sort()).toEqual([
      'account',
      'budget',
      'category',
      'device_reset_request',
      'erasure_job',
      'exchange_rate',
      'job_run',
      'privacy_request',
      'session',
      'tag',
      'transaction',
      'transaction_draft',
      'trusted_device',
      'user',
    ]);
    expect(isSeededAuditEventType('auth.signup', 'user')).toBe(true);
    expect(isSeededAuditEventType('auth.signup', 'session')).toBe(false);
    expect(isSeededAuditEventType('not.registered', 'user')).toBe(false);
  });

  it('exports the 18 identity-related keys as named constants', () => {
    expect(Object.keys(IDENTITY_AUDIT_EVENT_TYPES)).toHaveLength(18);
    for (const [name, value] of Object.entries(IDENTITY_AUDIT_EVENT_TYPES)) {
      expect(name).toMatch(/^AUTH_/);
      expect(SEEDED_AUDIT_EVENT_TYPES[value.action]).toBe(value.targetType);
    }
    expect(IDENTITY_AUDIT_EVENT_TYPES.AUTH_SIGNUP).toEqual({
      action: 'auth.signup',
      targetType: 'user',
    });
    expect(IDENTITY_AUDIT_EVENT_TYPES.AUTH_SIGNIN_SUCCESS).toEqual({
      action: 'auth.signin.success',
      targetType: 'session',
    });
    expect(IDENTITY_AUDIT_EVENT_TYPES.AUTH_RECOVERY_CODE_FAILURE).toEqual({
      action: 'auth.recovery_code.failure',
      targetType: 'user',
    });
  });

  it('allows exactly the 7 seeded audit_metadata_keys', () => {
    expect(AUDIT_METADATA_KEYS).toEqual([
      'reason_code',
      'scope',
      'result_code',
      'rate_limit_scope',
      'privacy_notice_version',
      'method',
      'count',
    ]);
  });
});

describe('audit metadata validation', () => {
  it('accepts scalar values for allow-listed keys', () => {
    expect(() =>
      validateAuditMetadata({
        reason_code: 'DELAY',
        scope: 'auth.signin',
        result_code: 'RATE_LIMITED',
        rate_limit_scope: 'signin.address.minute',
        privacy_notice_version: 'v1',
        method: 'POST',
        count: 3,
      }),
    ).not.toThrow();
    expect(() => validateAuditMetadata({ count: 0, reason_code: 'x'.repeat(100) })).not.toThrow();
    expect(() => validateAuditMetadata({ count: null })).not.toThrow();
    expect(() => validateAuditMetadata({ reason_code: true })).not.toThrow();
    expect(() => validateAuditMetadata(undefined)).not.toThrow();
  });

  it('rejects unknown keys, nested values, long strings and non-finite numbers', () => {
    expect(() =>
      validateAuditMetadata({ username: 'alice' } as unknown as AuditMetadata),
    ).toThrow(/not allow-listed/);
    expect(() =>
      validateAuditMetadata({ scope: { nested: true } } as unknown as AuditMetadata),
    ).toThrow();
    expect(() => validateAuditMetadata({ reason_code: 'x'.repeat(101) })).toThrow(/100/);
    expect(() => validateAuditMetadata({ count: Number.NaN })).toThrow();
    expect(() => validateAuditMetadata({ count: Number.POSITIVE_INFINITY })).toThrow();
  });

  it('never echoes the rejected metadata value in the error message', () => {
    try {
      validateAuditMetadata({ reason_code: `SECRET_${'x'.repeat(120)}` });
      throw new Error('expected rejection');
    } catch (error) {
      expect((error as Error).message).not.toContain('SECRET_');
    }
  });
});

describe('AuditWriter', () => {
  const requestId = randomUUID();
  const actorId = randomUUID();
  const targetId = randomUUID();
  const addressHash = Buffer.alloc(32, 7);

  it('inserts on the caller transaction with parameterized SQL and JSON metadata', async () => {
    const { client, queries } = createFakeClient();
    const runner: AuditTransactionRunner = {
      withAuthTx: <T>(fn: (c: QueryExecutor) => Promise<T>): Promise<T> => {
        throw new Error(`unexpected own transaction: ${String(fn)}`);
      },
    };
    const writer = new AuditWriter(runner);

    await writer.withinTx(client, {
      action: 'auth.signin.success',
      targetType: 'session',
      actorId,
      targetId,
      outcome: 'SUCCESS',
      requestId,
      addressHash,
      metadata: { reason_code: 'PASSWORD', count: 1 },
    });

    expect(queries).toHaveLength(1);
    const [query] = queries;
    expect(query?.text).toContain('INSERT INTO audit_events');
    expect(query?.text).toContain('$8::jsonb');
    expect(query?.values).toEqual([
      actorId,
      'auth.signin.success',
      'session',
      targetId,
      'SUCCESS',
      requestId,
      addressHash,
      JSON.stringify({ reason_code: 'PASSWORD', count: 1 }),
    ]);
  });

  it('defaults optional fields to null and metadata to an empty object', async () => {
    const { client, queries } = createFakeClient();
    const writer = new AuditWriter({
      withAuthTx: () => Promise.reject(new Error('unused')),
    });
    await writer.withinTx(client, {
      action: 'auth.signin.failure',
      targetType: 'user',
      outcome: 'FAILURE',
      requestId,
    });
    expect(queries[0]?.values).toEqual([
      null,
      'auth.signin.failure',
      'user',
      null,
      'FAILURE',
      requestId,
      null,
      '{}',
    ]);
  });

  it('rejects unregistered event types, bad ids, bad hashes and disallowed metadata before querying', async () => {
    const { client, queries } = createFakeClient();
    const writer = new AuditWriter({
      withAuthTx: () => Promise.reject(new Error('unused')),
    });
    const base = {
      action: 'auth.signin.failure' as const,
      targetType: 'user' as const,
      outcome: 'FAILURE' as const,
      requestId,
    };

    await expect(
      writer.withinTx(client, {
        ...base,
        action: 'auth.unregistered' as 'auth.signup',
      }),
    ).rejects.toThrow(/Unregistered/);
    await expect(
      writer.withinTx(client, { ...base, targetType: 'session' }),
    ).rejects.toThrow(/does not match/);
    await expect(writer.withinTx(client, { ...base, requestId: 'not-a-uuid' })).rejects.toThrow();
    await expect(writer.withinTx(client, { ...base, actorId: 'alice' })).rejects.toThrow();
    await expect(
      writer.withinTx(client, {
        ...base,
        addressHash: Buffer.from('203.0.113.5'),
      }),
    ).rejects.toThrow(/32-byte/);
    await expect(
      writer.withinTx(client, {
        ...base,
        metadata: { username: 'alice' } as unknown as AuditMetadata,
      }),
    ).rejects.toThrow(/not allow-listed/);
    expect(queries).toHaveLength(0);
  });

  it('bestEffort writes in its own transaction and swallows every failure', async () => {
    const { client, queries } = createFakeClient();
    const ownTxWriter = new AuditWriter({
      withAuthTx: <T>(fn: (c: QueryExecutor) => Promise<T>): Promise<T> => fn(client),
    });
    await ownTxWriter.bestEffort({
      action: 'auth.signin.delayed',
      targetType: 'user',
      outcome: 'DENIED',
      requestId,
      addressHash,
      metadata: { reason_code: 'RATE_LIMITED' },
    });
    expect(queries).toHaveLength(1);

    // A failing transaction is swallowed.
    const failingWriter = new AuditWriter({
      withAuthTx: () => Promise.reject(new Error('database unavailable')),
    });
    await expect(
      failingWriter.bestEffort({
        action: 'auth.signin.failure',
        targetType: 'user',
        outcome: 'FAILURE',
        requestId,
      }),
    ).resolves.toBeUndefined();

    // An invalid event is also swallowed and never changes the caller's behaviour.
    await expect(
      ownTxWriter.bestEffort({
        action: 'auth.signin.failure',
        targetType: 'user',
        outcome: 'FAILURE',
        requestId: 'bad-id',
      }),
    ).resolves.toBeUndefined();
    expect(queries).toHaveLength(1);
  });
});
