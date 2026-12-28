import {
  DatabaseConfigError,
  ROLE_DATABASE_URL_ENV,
  RUNTIME_ROLES,
  assertRuntimeRole,
  buildDatabaseConfig,
  isRuntimeRole,
  loadDatabaseConfig,
  type RuntimeRole,
} from './database-config.js';

function fullEnv(): Record<RuntimeRole, string> {
  return {
    app_auth: 'postgresql://seer_app_auth:pw@127.0.0.1:5432/seer',
    app_user: 'postgresql://seer_app_user:pw@127.0.0.1:5432/seer',
    lifecycle_worker: 'postgresql://seer_lifecycle_worker:pw@127.0.0.1:5432/seer',
    eraser: 'postgresql://seer_eraser:pw@127.0.0.1:5432/seer',
    audit_maintenance: 'postgresql://seer_audit_maintenance:pw@127.0.0.1:5432/seer',
  };
}

function toEnv(urls: Record<RuntimeRole, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const role of RUNTIME_ROLES) {
    env[ROLE_DATABASE_URL_ENV[role]] = urls[role];
  }
  return env;
}

describe('database configuration', () => {
  it('maps each runtime role to its documented environment variable', () => {
    expect(ROLE_DATABASE_URL_ENV).toEqual({
      app_auth: 'APP_AUTH_DATABASE_URL',
      app_user: 'APP_USER_DATABASE_URL',
      lifecycle_worker: 'LIFECYCLE_WORKER_DATABASE_URL',
      eraser: 'ERASER_DATABASE_URL',
      audit_maintenance: 'AUDIT_MAINTENANCE_DATABASE_URL',
    });
  });

  it('loads all five role URLs', () => {
    const urls = fullEnv();
    const config = loadDatabaseConfig(toEnv(urls));
    expect(config.roleUrls).toEqual(urls);
  });

  it('reports every missing role variable together', () => {
    try {
      loadDatabaseConfig({});
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(DatabaseConfigError);
      const issues = (error as DatabaseConfigError).issues;
      expect(issues).toHaveLength(5);
      for (const envName of Object.values(ROLE_DATABASE_URL_ENV)) {
        expect(issues.join('\n')).toContain(`${envName} is required`);
      }
    }
  });

  it('validates URLs without echoing credentials', () => {
    const env = toEnv(fullEnv());
    env[ROLE_DATABASE_URL_ENV.app_auth] = 'mysql://user:SUPER_SECRET_PW@host/db';
    env[ROLE_DATABASE_URL_ENV.app_user] = 'not a url SUPER_SECRET_PW';
    try {
      loadDatabaseConfig(env);
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(DatabaseConfigError);
      const message = (error as Error).message;
      expect(message).not.toContain('SUPER_SECRET_PW');
      expect(message).not.toContain('mysql://');
      const issues = (error as DatabaseConfigError).issues;
      expect(issues).toHaveLength(2);
      expect(issues[0]).toContain('APP_AUTH_DATABASE_URL');
      expect(issues[1]).toContain('APP_USER_DATABASE_URL');
    }
  });

  it('builds configs from explicit role URLs (used by integration tests)', () => {
    const urls = fullEnv();
    const config = buildDatabaseConfig(urls, { maxPoolSize: 1 });
    expect(config.roleUrls).toEqual(urls);
    expect(config.maxPoolSize).toBe(1);
    const incomplete = { ...urls, eraser: '' };
    expect(() => buildDatabaseConfig(incomplete)).toThrow(DatabaseConfigError);
  });

  it('guards runtime role names', () => {
    expect(isRuntimeRole('app_auth')).toBe(true);
    expect(isRuntimeRole('postgres')).toBe(false);
    expect(assertRuntimeRole('app_user')).toBe('app_user');
    expect(() => assertRuntimeRole('app_admin')).toThrow(/Unsupported runtime database role/);
    expect(() => assertRuntimeRole('app_auth; DROP TABLE users')).toThrow();
  });
});
