import { randomBytes, randomUUID } from 'node:crypto';
import {
  LEDGER_AUDIT_EVENT_TYPES,
  writeLedgerAudit,
} from '../../src/audit/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { createIntegrationPools, withOwnerClient } from './helpers.js';
import { createIdentityTestApp, type TestIdentityApp } from './identity-helpers.js';
import {
  findBuiltinCategoryFixture,
  generateIdempotencyKey,
  insertAccountFixture,
  insertCategoryFixture,
  insertTagFixture,
  resetLedgerTestState,
  signupLedgerUser,
} from './ledger-helpers.js';

describe('ledger kernel helpers (PostgreSQL 16)', () => {
  let app: TestIdentityApp;
  let pools: DatabasePools;

  beforeAll(async () => {
    app = await createIdentityTestApp();
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  it('creates an authenticated client through the real signup path and valid idempotency keys', async () => {
    const ledgerUser = await signupLedgerUser(app);
    const view = await ledgerUser.client.get('/api/v1/session');
    expect(view.status).toBe(200);
    expect(view.body.user.id).toBe(ledgerUser.userId);

    for (let i = 0; i < 5; i += 1) {
      const key = generateIdempotencyKey();
      expect(key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    }
  });

  it('inserts owner-prefixed account, category and tag fixtures under app_user RLS', async () => {
    const ledgerUser = await signupLedgerUser(app);
    const a1 = await insertAccountFixture(pools, ledgerUser.userId);
    const a2 = await insertAccountFixture(pools, ledgerUser.userId, {
      type: 'BANK',
      currency: 'USD',
    });
    const a3 = await insertAccountFixture(pools, ledgerUser.userId, {
      type: 'CARD',
      creditLimit: '5000.00',
      dueDay: 15,
    });
    const category = await insertCategoryFixture(pools, ledgerUser.userId);
    const tag = await insertTagFixture(pools, ledgerUser.userId);
    const builtin = await findBuiltinCategoryFixture(
      pools,
      ledgerUser.userId,
      'expense_bank_charges',
    );

    expect(a1.name).toMatch(/^Acct_/);
    expect(a2.name).toMatch(/^Acct_/);
    expect(a1.name).not.toBe(a2.name);
    expect(a1.type).toBe('CASH');
    expect(a2.type).toBe('BANK');
    expect(a3.type).toBe('CARD');
    expect(a1.status).toBe('ACTIVE');
    expect(a1.ledgerAccountId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(category.name).toMatch(/^Cat_/);
    expect(category.kind).toBe('EXPENSE');
    expect(tag.name).toMatch(/^Tag_/);
    expect(builtin.systemKey).toBe('expense_bank_charges');

    const counts = await withOwnerClient(async (client) => {
      const accounts = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM accounts WHERE user_id = $1',
        [ledgerUser.userId],
      );
      const ledgers = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM ledger_accounts WHERE user_id = $1 AND kind = $2',
        [ledgerUser.userId, 'ACCOUNT'],
      );
      return { accounts: accounts.rows[0]?.count, ledgers: ledgers.rows[0]?.count };
    });
    expect(counts).toEqual({ accounts: 3, ledgers: 3 });
  });

  it('resets auth counters and idempotency keys between tests', async () => {
    const ledgerUser = await signupLedgerUser(app);
    await withOwnerClient(async (client) => {
      await client.query(
        `INSERT INTO idempotency_keys
           (user_id, scope, key, request_hash, response_status, response_body)
         VALUES ($1, 'accounts.create', $2, $3, 201, '{"ok":true}'::jsonb)`,
        [ledgerUser.userId, generateIdempotencyKey(), randomBytes(32)],
      );
      const before = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM idempotency_keys WHERE user_id = $1',
        [ledgerUser.userId],
      );
      expect(before.rows[0]?.count).toBe(1);
    });

    await resetLedgerTestState();

    const after = await withOwnerClient(async (client) => {
      const idem = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM idempotency_keys WHERE user_id = $1',
        [ledgerUser.userId],
      );
      const limits = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM auth_rate_limits',
      );
      return { idem: idem.rows[0]?.count, limits: limits.rows[0]?.count };
    });
    expect(after).toEqual({ idem: 0, limits: 0 });
  });

  it('writes ledger audit rows in the business transaction and rolls back invalid audit input', async () => {
    const ledgerUser = await signupLedgerUser(app);
    const account = await insertAccountFixture(pools, ledgerUser.userId);
    const requestId = randomUUID();
    const actorHash = randomBytes(32);

    await pools.withUserTx(ledgerUser.userId, async (client) => {
      await writeLedgerAudit(client, {
        event: LEDGER_AUDIT_EVENT_TYPES.ACCOUNT_CREATE,
        actorId: ledgerUser.userId,
        targetId: account.id,
        requestId,
        addressHash: actorHash,
        metadata: { scope: 'accounts.create', result_code: 'SUCCESS' },
      });
    });

    const stored = await withOwnerClient(async (client) => {
      const result = await client.query<{
        actor_id: string;
        action: string;
        target_type: string;
        target_id: string;
        outcome: string;
        request_id: string;
        address_hash: Buffer;
        metadata: Record<string, unknown>;
      }>(
        `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
                outcome, request_id::text AS request_id, address_hash, metadata
           FROM audit_events WHERE request_id = $1`,
        [requestId],
      );
      return result.rows;
    });
    expect(stored).toEqual([
      {
        actor_id: ledgerUser.userId,
        action: 'ledger.account.create',
        target_type: 'account',
        target_id: account.id,
        outcome: 'SUCCESS',
        request_id: requestId,
        address_hash: actorHash,
        metadata: { scope: 'accounts.create', result_code: 'SUCCESS' },
      },
    ]);

    // An audit failure (disallowed metadata key) rolls back the enclosing business write.
    const tagName = `Tag_rollback_${randomBytes(4).toString('hex')}`;
    await expect(
      pools.withUserTx(ledgerUser.userId, async (client) => {
        await client.query('INSERT INTO tags (user_id, name) VALUES ($1, $2)', [
          ledgerUser.userId,
          tagName,
        ]);
        await writeLedgerAudit(client, {
          event: LEDGER_AUDIT_EVENT_TYPES.TAG_CREATE,
          actorId: ledgerUser.userId,
          targetId: randomUUID(),
          requestId: randomUUID(),
          metadata: { payee: 'not allowed' } as never,
        });
      }),
    ).rejects.toThrow(/not allow-listed/);
    const tagCount = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM tags WHERE user_id = $1 AND name = $2',
        [ledgerUser.userId, tagName],
      );
      return result.rows[0]?.count ?? 0;
    });
    expect(tagCount).toBe(0);
  });

  it('accepts every typed ledger audit event through the composite foreign key', async () => {
    const ledgerUser = await signupLedgerUser(app);
    await pools.withUserTx(ledgerUser.userId, async (client) => {
      for (const event of Object.values(LEDGER_AUDIT_EVENT_TYPES)) {
        await writeLedgerAudit(client, {
          event,
          actorId: ledgerUser.userId,
          targetId: randomUUID(),
          requestId: randomUUID(),
          metadata: { scope: 'ledger-test' },
        });
      }
    });
    const count = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM audit_events
          WHERE actor_id = $1 AND action LIKE ANY (ARRAY['ledger.%', 'budget.%', 'rate.%'])`,
        [ledgerUser.userId],
      );
      return result.rows[0]?.count ?? 0;
    });
    expect(count).toBe(Object.keys(LEDGER_AUDIT_EVENT_TYPES).length);
  });
});
