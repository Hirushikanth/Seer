import { createIntegrationPools, createTestUser } from './helpers.js';
import { DatabasePools, type RuntimeRole } from '../../src/db/index.js';

describe('role-scoped database access and RLS', () => {
  let pools: DatabasePools;

  beforeAll(() => {
    // A single connection per pool proves that SET LOCAL context never leaks between callers.
    pools = createIntegrationPools({ maxPoolSize: 1 });
  });

  afterAll(async () => {
    await pools.end();
  });

  it('runs withAuthTx as app_auth and withUserTx as app_user with app.user_id set locally', async () => {
    const userA = await createTestUser(pools, 'it_role');

    const authContext = await pools.withAuthTx(async (client) => {
      const result = await client.query<{ current_user: string; app_user_id: string | null }>(
        "SELECT current_user, NULLIF(current_setting('app.user_id', true), '') AS app_user_id",
      );
      return result.rows[0];
    });
    expect(authContext).toEqual({ current_user: 'app_auth', app_user_id: null });

    const userContext = await pools.withUserTx(userA.id, async (client) => {
      const result = await client.query<{ current_user: string; app_user_id: string | null }>(
        "SELECT current_user, current_setting('app.user_id', true) AS app_user_id",
      );
      return result.rows[0];
    });
    expect(userContext).toEqual({ current_user: 'app_user', app_user_id: userA.id });
  });

  it('shows each app_user only its own users and categories rows', async () => {
    const userA = await createTestUser(pools, 'it_rls');
    const userB = await createTestUser(pools, 'it_rls');

    // Signup seeds 15 built-in categories through the app_auth-only SECURITY DEFINER function.
    // app_auth itself has no SELECT grant on categories, so the count is read back as app_user.
    await pools.withAuthTx(async (client) => {
      await client.query('SELECT seed_builtin_categories($1)', [userA.id]);
    });

    const visibleToA = await pools.withUserTx(userA.id, async (client) => {
      const users = await client.query<{ id: string; username: string }>(
        'SELECT id::text AS id, username FROM users',
      );
      const categories = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM categories',
      );
      return { users: users.rows, categoryCount: categories.rows[0]?.count };
    });
    expect(visibleToA.users).toEqual([{ id: userA.id, username: userA.username }]);
    expect(visibleToA.categoryCount).toBe(15);

    const visibleToB = await pools.withUserTx(userB.id, async (client) => {
      const users = await client.query<{ id: string }>('SELECT id::text AS id FROM users');
      const categories = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM categories',
      );
      return { userIds: users.rows.map((row) => row.id), categoryCount: categories.rows[0]?.count };
    });
    expect(visibleToB).toEqual({ userIds: [userB.id], categoryCount: 0 });
  });

  it('never leaks app.user_id or role context across pooled calls, including after a rollback', async () => {
    const userA = await createTestUser(pools, 'it_ctx');
    const userB = await createTestUser(pools, 'it_ctx');

    await expect(
      pools.withUserTx(userA.id, async (client) => {
        const seen = await client.query<{ id: string }>('SELECT id::text AS id FROM users');
        expect(seen.rows.map((row) => row.id)).toEqual([userA.id]);
        throw new Error('forced rollback');
      }),
    ).rejects.toThrow('forced rollback');

    // Same single connection: user B sees only itself, so the previous context did not survive.
    const seenByB = await pools.withUserTx(userB.id, async (client) => {
      const rows = await client.query<{ id: string }>('SELECT id::text AS id FROM users');
      return rows.rows.map((row) => row.id);
    });
    expect(seenByB).toEqual([userB.id]);

    // app_user without app.user_id sees zero tenant rows (RLS safe default after reset).
    const withoutContext = await pools.withRoleTx('app_user', async (client) => {
      const rows = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM users');
      const setting = await client.query<{ app_user_id: string | null }>(
        "SELECT NULLIF(current_setting('app.user_id', true), '') AS app_user_id",
      );
      return { count: rows.rows[0]?.count, setting: setting.rows[0]?.app_user_id };
    });
    expect(withoutContext).toEqual({ count: 0, setting: null });

    // app_auth (BYPASSRLS) also starts with no app.user_id after the pooled connection was discarded/reset.
    const afterAuth = await pools.withAuthTx(async (client) => {
      const setting = await client.query<{ app_user_id: string | null }>(
        "SELECT NULLIF(current_setting('app.user_id', true), '') AS app_user_id",
      );
      return setting.rows[0]?.app_user_id;
    });
    expect(afterAuth).toBeNull();
  });

  it('denies SET ROLE escalation to a foreign role and rejects unknown roles before SQL', async () => {
    await expect(
      pools.withAuthTx((client) => client.query('SET LOCAL ROLE app_user')),
    ).rejects.toMatchObject({ code: '42501' });

    const user = await createTestUser(pools, 'it_esc');
    await expect(
      pools.withUserTx(user.id, (client) => client.query('SET LOCAL ROLE eraser')),
    ).rejects.toMatchObject({ code: '42501' });

    await expect(
      pools.withRoleTx('superuser' as RuntimeRole, async () => undefined),
    ).rejects.toThrow(/Unsupported runtime database role/);
    await expect(pools.withUserTx('not-a-uuid', async () => undefined)).rejects.toThrow(/UUID/);
  });

  it('enforces the role boundaries on financial and auth-only tables', async () => {
    // app_auth has no grant on accounts (financial table).
    await expect(
      pools.withAuthTx((client) => client.query('SELECT 1 FROM accounts LIMIT 1')),
    ).rejects.toMatchObject({ code: '42501' });

    const user = await createTestUser(pools, 'it_grants');

    // app_user cannot read rate-limit tables, audit history or recovery-code attempts.
    for (const table of [
      'auth_rate_limits',
      'sign_in_attempt_buckets',
      'recovery_code_attempts',
      'audit_events',
    ]) {
      await expect(
        pools.withUserTx(user.id, (client) => client.query(`SELECT 1 FROM ${table} LIMIT 1`)),
      ).rejects.toMatchObject({ code: '42501' });
    }

    // The generic role transaction works for the other runtime roles too.
    const worker = await pools.withRoleTx('lifecycle_worker', async (client) => {
      const result = await client.query<{ current_user: string }>('SELECT current_user');
      return result.rows[0]?.current_user;
    });
    expect(worker).toBe('lifecycle_worker');

    const eraser = await pools.withRoleTx('eraser', async (client) => {
      const result = await client.query<{ current_user: string }>('SELECT current_user');
      return result.rows[0]?.current_user;
    });
    expect(eraser).toBe('eraser');

    const maintenance = await pools.withRoleTx('audit_maintenance', async (client) => {
      const result = await client.query<{ current_user: string }>('SELECT current_user');
      return result.rows[0]?.current_user;
    });
    expect(maintenance).toBe('audit_maintenance');
  });
});
