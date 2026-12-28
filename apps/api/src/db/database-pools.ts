import { Logger } from '@nestjs/common';
import pg from 'pg';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import {
  DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
  DEFAULT_LOCK_TIMEOUT_MS,
  DEFAULT_STATEMENT_TIMEOUT_MS,
  assertRuntimeRole,
  buildDatabaseConfig,
  loadDatabaseConfig,
  resolveRoleMaxPoolSize,
  type DatabaseConfig,
  type RuntimeRole,
} from './database-config.js';

// Minimal query surface shared by PoolClient and test/audit query wrappers.
export interface QueryExecutor {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

// Narrow dependency used by services that only need an app_auth transaction. DatabasePools
// satisfies it; unit tests can supply an in-memory implementation.
export interface AuthTxRunner {
  withAuthTx<T>(fn: (client: QueryExecutor) => Promise<T>): Promise<T>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DATABASE_POOLS = Symbol('SEER_DATABASE_POOLS');

// One lazily-created pg Pool per runtime login role. Every operation runs inside a transaction
// that sets the role with SET LOCAL ROLE and, for app_user, the tenant context with the
// parameterized SELECT set_config('app.user_id', $1, true). Nothing survives the transaction;
// DISCARD ALL runs before the connection returns to the pool
// (docs/planning/03-System-Architecture.md section 4; docs/planning/08-Security-and-Testing-Strategy.md
// section 4). Role names come from a closed literal whitelist: no string interpolation reaches SQL.
//
// Pools are lazily created per role with the architecture section 9.2 defaults (app_user max 10,
// app_auth max 4, worker roles max 2) and connect-time statement/lock/idle-in-transaction
// timeouts. The timeouts are also applied transaction-locally so DISCARD ALL cannot weaken them.
export class DatabasePools {
  private readonly logger = new Logger(DatabasePools.name);
  private readonly pools = new Map<RuntimeRole, pg.Pool>();
  private static shared: { readonly pools: DatabasePools; refs: number } | undefined;

  constructor(
    private readonly config: DatabaseConfig,
    private readonly refCounted: boolean = false,
  ) {}

  // Returns the process-wide shared pool holder. Every caller receives the same DatabasePools
  // instance (one underlying pg Pool per role) and holds one reference; the last end() closes the
  // pools. This lets legacy callers that construct DatabasePools.fromEnv() lazily (including the
  // read-only M1 DatabaseConnection) share the same pools as the DI-provided DatabaseModule.
  static fromEnv(env: Readonly<Record<string, string | undefined>> = process.env): DatabasePools {
    if (DatabasePools.shared !== undefined) {
      DatabasePools.shared.refs += 1;
      return DatabasePools.shared.pools;
    }
    const pools = new DatabasePools(loadDatabaseConfig(env), true);
    DatabasePools.shared = { pools, refs: 1 };
    return pools;
  }

  static fromRoleUrls(
    roleUrls: Readonly<Record<RuntimeRole, string>>,
    options: Omit<DatabaseConfig, 'roleUrls'> = {},
  ): DatabasePools {
    return new DatabasePools(buildDatabaseConfig(roleUrls, options));
  }

  pool(role: RuntimeRole): pg.Pool {
    const actualRole = assertRuntimeRole(role);
    const existing = this.pools.get(actualRole);
    if (existing) return existing;
    const connectionString = this.config.roleUrls[actualRole];
    if (connectionString === undefined || connectionString === '') {
      throw new Error(`No database URL configured for runtime role ${actualRole}`);
    }
    const statementTimeoutMs = this.config.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
    const lockTimeoutMs = this.config.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    const idleInTransactionTimeoutMs =
      this.config.idleInTransactionSessionTimeoutMs ??
      DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS;
    const pool = new pg.Pool({
      connectionString,
      max: resolveRoleMaxPoolSize(this.config, actualRole),
      connectionTimeoutMillis: this.config.connectionTimeoutMs ?? 5_000,
      idleTimeoutMillis: this.config.idleTimeoutMs ?? 30_000,
      statement_timeout: statementTimeoutMs,
      lock_timeout: lockTimeoutMs,
      idle_in_transaction_session_timeout: idleInTransactionTimeoutMs,
    });
    pool.on('error', (error: Error) => {
      // Log only the error class name: connection errors must not leak credentials or queries.
      this.logger.warn(`Idle client error in ${actualRole} pool (${error.name})`);
    });
    this.pools.set(actualRole, pool);
    return pool;
  }

  // Generic role-scoped transaction: BEGIN; SET LOCAL ROLE <whitelisted literal>; fn; COMMIT,
  // with ROLLBACK on any failure. app_user without app.user_id sees no RLS rows, which is the safe
  // default; use withUserTx to set the verified session user id.
  async withRoleTx<T>(role: RuntimeRole, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.runTransaction(assertRuntimeRole(role), undefined, fn);
  }

  // Public / security transaction under the BYPASSRLS app_auth role
  // (docs/planning/07-API-Contract.md section 3 "Role boundaries").
  async withAuthTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.runTransaction('app_auth', undefined, fn);
  }

  // Authenticated financial transaction under app_user with the tenant context set transaction-
  // locally from the verified session user ID. The user ID never comes from request JSON.
  async withUserTx<T>(userId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!UUID_PATTERN.test(userId)) {
      throw new Error('withUserTx requires a valid UUID user id');
    }
    return this.runTransaction('app_user', async (client) => {
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    }, fn);
  }

  private async applyTransactionTimeouts(client: PoolClient): Promise<void> {
    const statementTimeoutMs = this.config.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS;
    const lockTimeoutMs = this.config.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    const idleInTransactionTimeoutMs =
      this.config.idleInTransactionSessionTimeoutMs ??
      DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS;
    await client.query(
      `SELECT set_config('statement_timeout', $1, true),
              set_config('lock_timeout', $2, true),
              set_config('idle_in_transaction_session_timeout', $3, true)`,
      [
        String(statementTimeoutMs),
        String(lockTimeoutMs),
        String(idleInTransactionTimeoutMs),
      ],
    );
  }

  private async runTransaction<T>(
    role: RuntimeRole,
    setup: ((client: PoolClient) => Promise<void>) | undefined,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool(role).connect();
    let destroyConnection = false;
    try {
      await client.query('BEGIN');
      await this.applyTransactionTimeouts(client);
      await this.setLocalRole(client, role);
      if (setup) await setup(client);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        destroyConnection = true;
      }
      throw error;
    } finally {
      if (!destroyConnection) {
        try {
          // Reset any residual session state before the connection is reused by another caller.
          await client.query('DISCARD ALL');
        } catch {
          destroyConnection = true;
        }
      }
      client.release(destroyConnection);
    }
  }

  // Literal SET LOCAL ROLE statements from a closed whitelist (never string-built; see
  // semgrep/prisma-security.yml seer-sql-unsafe-role-concatenation). SET LOCAL ends the role
  // assumption at transaction end, so pooled connections never retain a role.
  private async setLocalRole(client: PoolClient, role: RuntimeRole): Promise<void> {
    switch (role) {
      case 'app_auth':
        await client.query('SET LOCAL ROLE app_auth');
        return;
      case 'app_user':
        await client.query('SET LOCAL ROLE app_user');
        return;
      case 'lifecycle_worker':
        await client.query('SET LOCAL ROLE lifecycle_worker');
        return;
      case 'eraser':
        await client.query('SET LOCAL ROLE eraser');
        return;
      case 'audit_maintenance':
        await client.query('SET LOCAL ROLE audit_maintenance');
        return;
    }
  }

  // Closes every pool that was created. For shared fromEnv() holders this releases one reference;
  // the pools close when the last holder releases. Safe to call more than once.
  async end(): Promise<void> {
    if (this.refCounted) {
      const shared = DatabasePools.shared;
      if (shared === undefined || shared.pools !== this) return;
      shared.refs -= 1;
      if (shared.refs > 0) return;
      DatabasePools.shared = undefined;
    }
    const pools = [...this.pools.values()];
    this.pools.clear();
    await Promise.all(pools.map((pool) => pool.end()));
  }
}
