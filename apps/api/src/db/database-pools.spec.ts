import {
  DATABASE_POOL_ENV,
  DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
  DEFAULT_LOCK_TIMEOUT_MS,
  DEFAULT_ROLE_MAX_POOL_SIZES,
  DEFAULT_STATEMENT_TIMEOUT_MS,
  DatabaseConfigError,
  ROLE_DATABASE_URL_ENV,
  RUNTIME_ROLES,
  buildDatabaseConfig,
  loadDatabaseConfig,
  resolveRoleMaxPoolSize,
  type RuntimeRole,
} from './index.js';
import { DatabasePools } from './database-pools.js';

function roleEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const role of RUNTIME_ROLES) {
    env[ROLE_DATABASE_URL_ENV[role]] = `postgresql://seer_${role}:pw@127.0.0.1:5432/seer`;
  }
  return env;
}

describe('database pool configuration (architecture section 9.2)', () => {
  it('uses the section 9.2 defaults when env overrides are absent', () => {
    const config = loadDatabaseConfig(roleEnv());
    expect(config.poolMaxSizes).toEqual({
      app_auth: 4,
      app_user: 10,
      lifecycle_worker: 2,
      eraser: 2,
      audit_maintenance: 2,
    });
    expect(config.statementTimeoutMs).toBe(DEFAULT_STATEMENT_TIMEOUT_MS);
    expect(config.lockTimeoutMs).toBe(DEFAULT_LOCK_TIMEOUT_MS);
    expect(config.idleInTransactionSessionTimeoutMs).toBe(
      DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
    );
    expect(DEFAULT_ROLE_MAX_POOL_SIZES).toEqual({
      app_auth: 4,
      app_user: 10,
      lifecycle_worker: 2,
      eraser: 2,
      audit_maintenance: 2,
    });
  });

  it('reads env overrides for pool sizes and timeouts', () => {
    const config = loadDatabaseConfig({
      ...roleEnv(),
      [DATABASE_POOL_ENV.APP_AUTH_MAX_POOL_SIZE]: '3',
      [DATABASE_POOL_ENV.APP_USER_MAX_POOL_SIZE]: '7',
      [DATABASE_POOL_ENV.WORKER_MAX_POOL_SIZE]: '1',
      [DATABASE_POOL_ENV.STATEMENT_TIMEOUT_MS]: '250',
      [DATABASE_POOL_ENV.LOCK_TIMEOUT_MS]: '50',
      [DATABASE_POOL_ENV.IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS]: '900',
    });
    expect(config.poolMaxSizes).toEqual({
      app_auth: 3,
      app_user: 7,
      lifecycle_worker: 1,
      eraser: 1,
      audit_maintenance: 1,
    });
    expect(config.statementTimeoutMs).toBe(250);
    expect(config.lockTimeoutMs).toBe(50);
    expect(config.idleInTransactionSessionTimeoutMs).toBe(900);
  });

  it('rejects malformed pool/timeout env values without echoing them', () => {
    try {
      loadDatabaseConfig({
        ...roleEnv(),
        [DATABASE_POOL_ENV.APP_USER_MAX_POOL_SIZE]: '0',
        [DATABASE_POOL_ENV.STATEMENT_TIMEOUT_MS]: '-5',
        [DATABASE_POOL_ENV.LOCK_TIMEOUT_MS]: 'soon',
      });
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(DatabaseConfigError);
      const message = (error as DatabaseConfigError).message;
      expect(message).toContain(DATABASE_POOL_ENV.APP_USER_MAX_POOL_SIZE);
      expect(message).toContain(DATABASE_POOL_ENV.STATEMENT_TIMEOUT_MS);
      expect(message).toContain(DATABASE_POOL_ENV.LOCK_TIMEOUT_MS);
    }
  });

  it('resolves per-role pool sizes and honors the explicit maxPoolSize test override', () => {
    const urls = {} as Record<RuntimeRole, string>;
    for (const role of RUNTIME_ROLES) {
      urls[role] = `postgresql://seer_${role}:pw@127.0.0.1:5432/seer`;
    }
    const config = buildDatabaseConfig(urls, {
      poolMaxSizes: { app_user: 12 },
      statementTimeoutMs: 100,
    });
    expect(resolveRoleMaxPoolSize(config, 'app_user')).toBe(12);
    expect(resolveRoleMaxPoolSize(config, 'app_auth')).toBe(4);
    const overridden = buildDatabaseConfig(urls, { maxPoolSize: 4 });
    expect(resolveRoleMaxPoolSize(overridden, 'app_user')).toBe(4);
  });

  it('shares one DatabasePools holder from fromEnv() until the last holder ends it', async () => {
    const env = roleEnv();
    const first = DatabasePools.fromEnv(env);
    const second = DatabasePools.fromEnv(env);
    expect(second).toBe(first);
    await first.end();
    // The second reference still owns the shared holder; releasing it closes the shared entry.
    await second.end();
    const third = DatabasePools.fromEnv(env);
    expect(third).not.toBe(first);
    await third.end();
  });
});
