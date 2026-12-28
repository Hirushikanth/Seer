import { buildDatabaseConfig, DatabasePools } from '../../src/db/index.js';
import { testRoleUrls } from './helpers.js';
import { prepareDatabaseEnv } from './identity-helpers.js';

interface PoolInternals {
  options: {
    max: number;
    statement_timeout: number;
    lock_timeout: number;
    idle_in_transaction_session_timeout: number;
  };
}

function poolOptions(pools: DatabasePools, role: 'app_auth' | 'app_user' | 'lifecycle_worker'): PoolInternals['options'] {
  return (pools.pool(role) as unknown as PoolInternals).options;
}

describe('database pools, sizing and timeouts (PostgreSQL 16)', () => {
  beforeAll(() => {
    prepareDatabaseEnv();
  });

  it('applies section 9.2 per-role pool sizes and connection timeouts at connection level', async () => {
    const pools = new DatabasePools(buildDatabaseConfig(testRoleUrls()));
    try {
      expect(poolOptions(pools, 'app_user').max).toBe(10);
      expect(poolOptions(pools, 'app_auth').max).toBe(4);
      expect(poolOptions(pools, 'lifecycle_worker').max).toBe(2);

      // Connection-level startup settings are present even on a raw pooled connection.
      const raw = await pools.pool('app_auth').connect();
      try {
        const statement = await raw.query<{ statement_timeout: string }>('SHOW statement_timeout');
        const lock = await raw.query<{ lock_timeout: string }>('SHOW lock_timeout');
        const idle = await raw.query<{ idle_in_transaction_session_timeout: string }>(
          'SHOW idle_in_transaction_session_timeout',
        );
        expect(statement.rows[0]?.statement_timeout).toBe('5s');
        expect(lock.rows[0]?.lock_timeout).toBe('1s');
        expect(idle.rows[0]?.idle_in_transaction_session_timeout).toBe('10s');
      } finally {
        raw.release();
      }

      // Transaction-local reapplication survives DISCARD ALL between transactions.
      for (let i = 0; i < 2; i += 1) {
        const values = await pools.withRoleTx('app_auth', async (client) => {
          const statement = await client.query<{ statement_timeout: string }>(
            'SHOW statement_timeout',
          );
          const lock = await client.query<{ lock_timeout: string }>('SHOW lock_timeout');
          const idle = await client.query<{
            idle_in_transaction_session_timeout: string;
          }>('SHOW idle_in_transaction_session_timeout');
          return {
            statement: statement.rows[0]?.statement_timeout,
            lock: lock.rows[0]?.lock_timeout,
            idle: idle.rows[0]?.idle_in_transaction_session_timeout,
          };
        });
        expect(values).toEqual({ statement: '5s', lock: '1s', idle: '10s' });
      }
    } finally {
      await pools.end();
    }
  });

  it('honors a small configured statement timeout and fails cleanly with SQLSTATE 57014', async () => {
    const pools = new DatabasePools(
      buildDatabaseConfig(testRoleUrls(), {
        maxPoolSize: 1,
        statementTimeoutMs: 50,
        lockTimeoutMs: 100,
        idleInTransactionSessionTimeoutMs: 200,
      }),
    );
    try {
      const values = await pools.withRoleTx('app_auth', async (client) => {
        const statement = await client.query<{ statement_timeout: string }>(
          'SHOW statement_timeout',
        );
        const lock = await client.query<{ lock_timeout: string }>('SHOW lock_timeout');
        const idle = await client.query<{ idle_in_transaction_session_timeout: string }>(
          'SHOW idle_in_transaction_session_timeout',
        );
        return {
          statement: statement.rows[0]?.statement_timeout,
          lock: lock.rows[0]?.lock_timeout,
          idle: idle.rows[0]?.idle_in_transaction_session_timeout,
        };
      });
      expect(values).toEqual({ statement: '50ms', lock: '100ms', idle: '200ms' });

      await expect(
        pools.withRoleTx('app_auth', async (client) => {
          await client.query('SELECT pg_sleep(0.25)');
        }),
      ).rejects.toMatchObject({ code: '57014' });

      // The failed transaction rolled back and the connection remains usable.
      const after = await pools.withRoleTx('app_auth', async (client) => {
        const result = await client.query<{ one: number }>('SELECT 1 AS one');
        return result.rows[0]?.one;
      });
      expect(after).toBe(1);
    } finally {
      await pools.end();
    }
  });

  it('shares one fromEnv() holder across holders and closes only after the last release', async () => {
    const first = DatabasePools.fromEnv();
    const second = DatabasePools.fromEnv();
    expect(first).toBe(second);
    try {
      const one = await first.withRoleTx('app_auth', async (client) => {
        const result = await client.query<{ one: number }>('SELECT 1 AS one');
        return result.rows[0]?.one;
      });
      expect(one).toBe(1);

      await first.end();
      // Releasing one holder must not close the shared pools for the remaining holder.
      const two = await second.withRoleTx('app_auth', async (client) => {
        const result = await client.query<{ two: number }>('SELECT 2 AS two');
        return result.rows[0]?.two;
      });
      expect(two).toBe(2);
      await second.end();

      const third = DatabasePools.fromEnv();
      expect(third).not.toBe(first);
      await third.end();
    } catch (error) {
      await first.end().catch(() => undefined);
      await second.end().catch(() => undefined);
      throw error;
    }
  });
});
