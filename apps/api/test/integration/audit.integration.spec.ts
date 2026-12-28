import { randomUUID } from 'node:crypto';
import type { QueryResult, QueryResultRow } from 'pg';
import { deriveKeyedHash } from '../../src/common/hmac.js';
import {
  AUDIT_METADATA_KEYS,
  AuditWriter,
  IDENTITY_AUDIT_EVENT_TYPES,
  SEEDED_AUDIT_EVENT_TYPES,
  type AuditEventInput,
  type AuditTransactionRunner,
} from '../../src/audit/index.js';
import type { DatabasePools, QueryExecutor } from '../../src/db/index.js';
import {
  createIntegrationPools,
  createTestUser,
  insertTestUser,
  uniqueSuffix,
  withOwnerClient,
} from './helpers.js';

const AUDIT_HMAC_KEY = 'integration-test-audit-hash-key-32-bytes-plus';
const ADDRESS_HASH = deriveKeyedHash(AUDIT_HMAC_KEY, 'audit-address', '203.0.113.9');

describe('audit writer (PostgreSQL 16)', () => {
  let pools: DatabasePools;
  let writer: AuditWriter;

  beforeAll(() => {
    pools = createIntegrationPools({ maxPoolSize: 4 });
    writer = new AuditWriter(pools);
  });

  afterAll(async () => {
    await pools.end();
  });

  it('matches the seeded audit_event_types and audit_metadata_keys exactly', async () => {
    const result = await withOwnerClient(async (client) => {
      const types = await client.query<{ action: string; target_type: string }>(
        'SELECT action, target_type FROM audit_event_types ORDER BY action',
      );
      const metadataKeys = await client.query<{ key: string }>(
        'SELECT key FROM audit_metadata_keys ORDER BY key',
      );
      return { types: types.rows, metadataKeys: metadataKeys.rows.map((row) => row.key) };
    });

    const dbPairs = Object.fromEntries(result.types.map((row) => [row.action, row.target_type]));
    expect(result.types).toHaveLength(50);
    expect(dbPairs).toEqual(SEEDED_AUDIT_EVENT_TYPES);
    expect([...result.metadataKeys].sort()).toEqual([...AUDIT_METADATA_KEYS].sort());
  });

  it('withinTx commits the audit row together with the change', async () => {
    const requestId = randomUUID();
    const username = `AuditCommit_${uniqueSuffix()}`;
    let userId = '';

    await pools.withAuthTx(async (client) => {
      userId = await insertTestUser(client, username);
      await writer.withinTx(client, {
        action: 'auth.signup',
        targetType: 'user',
        actorId: userId,
        targetId: userId,
        outcome: 'SUCCESS',
        requestId,
        addressHash: ADDRESS_HASH,
        metadata: { scope: 'signup', privacy_notice_version: 'v1' },
      });
    });

    const stored = await withOwnerClient(async (client) => {
      const users = await client.query<{ id: string }>(
        'SELECT id::text AS id FROM users WHERE username = $1',
        [username],
      );
      const audit = await client.query<{
        actor_id: string | null;
        action: string;
        target_type: string;
        target_id: string | null;
        outcome: string;
        request_id: string;
        address_hash: Buffer | null;
        metadata: Record<string, unknown>;
      }>(
        `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
                outcome, request_id::text AS request_id, address_hash, metadata
           FROM audit_events WHERE request_id = $1`,
        [requestId],
      );
      return { users: users.rows, audit: audit.rows };
    });

    expect(stored.users).toEqual([{ id: userId }]);
    expect(stored.audit).toHaveLength(1);
    expect(stored.audit[0]).toMatchObject({
      actor_id: userId,
      action: 'auth.signup',
      target_type: 'user',
      target_id: userId,
      outcome: 'SUCCESS',
      request_id: requestId,
      metadata: { scope: 'signup', privacy_notice_version: 'v1' },
    });
    expect(stored.audit[0]?.address_hash?.equals(ADDRESS_HASH)).toBe(true);
  });

  it('withinTx rolls the change back when the audit insert fails', async () => {
    const requestId = randomUUID();
    const username = `AuditRollback_${uniqueSuffix()}`;

    await expect(
      pools.withAuthTx(async (client) => {
        await insertTestUser(client, username);
        const wrapped: QueryExecutor = {
          query: async <R extends QueryResultRow>(
            text: string,
            values?: unknown[],
          ): Promise<QueryResult<R>> => {
            if (text.includes('INSERT INTO audit_events')) {
              throw new Error('forced audit failure');
            }
            return client.query<R>(text, values);
          },
        };
        await writer.withinTx(wrapped, {
          action: 'auth.signup',
          targetType: 'user',
          outcome: 'SUCCESS',
          requestId,
        });
      }),
    ).rejects.toThrow('forced audit failure');

    const stored = await withOwnerClient(async (client) => {
      const users = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM users WHERE username = $1',
        [username],
      );
      const audit = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM audit_events WHERE request_id = $1',
        [requestId],
      );
      return { users: users.rows[0]?.count, audit: audit.rows[0]?.count };
    });
    expect(stored).toEqual({ users: 0, audit: 0 });
  });

  it('withinTx rejects disallowed metadata and rolls the change back', async () => {
    const requestId = randomUUID();
    const username = `AuditMetadata_${uniqueSuffix()}`;

    await expect(
      pools.withAuthTx(async (client) => {
        await insertTestUser(client, username);
        await writer.withinTx(client, {
          action: 'auth.signup',
          targetType: 'user',
          outcome: 'SUCCESS',
          requestId,
          metadata: { username: 'alice' } as unknown as AuditEventInput['metadata'],
        });
      }),
    ).rejects.toThrow(/not allow-listed/);

    const stored = await withOwnerClient(async (client) => {
      const users = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM users WHERE username = $1',
        [username],
      );
      const audit = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM audit_events WHERE request_id = $1',
        [requestId],
      );
      return { users: users.rows[0]?.count, audit: audit.rows[0]?.count };
    });
    expect(stored).toEqual({ users: 0, audit: 0 });
  });

  it('bestEffort writes in its own app_auth transaction and swallows forced failures', async () => {
    const requestId = randomUUID();
    await writer.bestEffort({
      action: 'auth.signin.failure',
      targetType: 'user',
      actorId: null,
      outcome: 'FAILURE',
      requestId,
      addressHash: ADDRESS_HASH,
      metadata: { reason_code: 'INVALID_CREDENTIALS' },
    });

    const stored = await withOwnerClient(async (client) => {
      const audit = await client.query<{
        actor_id: string | null;
        outcome: string;
        metadata: Record<string, unknown>;
      }>(
        'SELECT actor_id::text AS actor_id, outcome, metadata FROM audit_events WHERE request_id = $1',
        [requestId],
      );
      return audit.rows;
    });
    expect(stored).toEqual([
      { actor_id: null, outcome: 'FAILURE', metadata: { reason_code: 'INVALID_CREDENTIALS' } },
    ]);

    // Forced database failure is swallowed and does not throw.
    const failingRunner: AuditTransactionRunner = {
      withAuthTx: () => Promise.reject(new Error('forced database failure')),
    };
    await expect(
      new AuditWriter(failingRunner).bestEffort({
        action: 'auth.signin.failure',
        targetType: 'user',
        outcome: 'FAILURE',
        requestId: randomUUID(),
        addressHash: ADDRESS_HASH,
      }),
    ).resolves.toBeUndefined();

    // Invalid event is swallowed and writes nothing.
    const invalidRequestId = randomUUID();
    await expect(
      writer.bestEffort({
        action: 'auth.recovery_code.failure',
        targetType: 'user',
        outcome: 'FAILURE',
        requestId: invalidRequestId,
        metadata: { result_code: 'x'.repeat(101) },
      }),
    ).resolves.toBeUndefined();
    const invalidRows = await withOwnerClient(async (client) => {
      const audit = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM audit_events WHERE request_id = $1',
        [invalidRequestId],
      );
      return audit.rows[0]?.count;
    });
    expect(invalidRows).toBe(0);
  });

  it('database triggers enforce the allow-list and registered event types', async () => {
    // Disallowed metadata key -> SE120 from guard_audit.
    await expect(
      pools.withAuthTx((client) =>
        client.query(
          `INSERT INTO audit_events (action, target_type, outcome, request_id, metadata)
           VALUES ('auth.signin.failure', 'user', 'FAILURE', $1, '{"username":"alice"}'::jsonb)`,
          [randomUUID()],
        ),
      ),
    ).rejects.toMatchObject({ code: 'SE120' });

    // Unregistered (action, target_type) pair -> composite FK violation 23503.
    await expect(
      pools.withAuthTx((client) =>
        client.query(
          `INSERT INTO audit_events (action, target_type, outcome, request_id, metadata)
           VALUES ('auth.signup', 'session', 'SUCCESS', $1, '{}'::jsonb)`,
          [randomUUID()],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503' });

    // Every identity constant is accepted by the seeded foreign key.
    for (const value of Object.values(IDENTITY_AUDIT_EVENT_TYPES)) {
      const requestId = randomUUID();
      await pools.withAuthTx((client) =>
        client.query(
          `INSERT INTO audit_events (action, target_type, outcome, request_id, metadata)
           VALUES ($1, $2, 'SUCCESS', $3, '{}'::jsonb)`,
          [value.action, value.targetType, requestId],
        ),
      );
    }
  });

  it('lets app_user insert only audit rows whose actor is its own app.user_id and never read them', async () => {
    const userA = await createTestUser(pools, 'it_audit');
    const userB = await createTestUser(pools, 'it_audit');
    const allowedRequestId = randomUUID();

    await pools.withUserTx(userA.id, async (client) => {
      await client.query(
        `INSERT INTO audit_events (actor_id, action, target_type, outcome, request_id, metadata)
         VALUES ($1, 'auth.signin.success', 'session', 'SUCCESS', $2, '{}'::jsonb)`,
        [userA.id, allowedRequestId],
      );
    });

    const stored = await withOwnerClient(async (client) => {
      const audit = await client.query<{ actor_id: string | null }>(
        'SELECT actor_id::text AS actor_id FROM audit_events WHERE request_id = $1',
        [allowedRequestId],
      );
      return audit.rows;
    });
    expect(stored).toEqual([{ actor_id: userA.id }]);

    // Foreign actor under app_user is rejected by the audit INSERT RLS policy.
    await expect(
      pools.withUserTx(userB.id, (client) =>
        client.query(
          `INSERT INTO audit_events (actor_id, action, target_type, outcome, request_id, metadata)
           VALUES ($1, 'auth.signin.success', 'session', 'SUCCESS', $2, '{}'::jsonb)`,
          [userA.id, randomUUID()],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // app_user cannot read audit history.
    await expect(
      pools.withUserTx(userA.id, (client) => client.query('SELECT 1 FROM audit_events LIMIT 1')),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
