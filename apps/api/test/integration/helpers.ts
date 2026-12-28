import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { DatabasePools, buildDatabaseConfig, type RuntimeRole } from '../../src/db/index.js';

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is required; run integration tests through apps/api/test/integration/run.sh`,
    );
  }
  return value;
}

export function testRoleUrls(): Record<RuntimeRole, string> {
  return {
    app_user: requireEnv('SEER_TEST_DB_APP_USER_URL'),
    app_auth: requireEnv('SEER_TEST_DB_APP_AUTH_URL'),
    lifecycle_worker: requireEnv('SEER_TEST_DB_LIFECYCLE_WORKER_URL'),
    eraser: requireEnv('SEER_TEST_DB_ERASER_URL'),
    audit_maintenance: requireEnv('SEER_TEST_DB_AUDIT_MAINTENANCE_URL'),
  };
}

export function createIntegrationPools(options: { maxPoolSize?: number | undefined } = {}): DatabasePools {
  return new DatabasePools(
    buildDatabaseConfig(testRoleUrls(), { maxPoolSize: options.maxPoolSize ?? 4 }),
  );
}

// Owner connection is used only for assertions and cleanup in tests; runtime code never uses it.
export async function withOwnerClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: requireEnv('SEER_TEST_DB_OWNER_URL') });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export function uniqueSuffix(): string {
  return randomBytes(4).toString('hex');
}

export async function createTestUser(
  pools: DatabasePools,
  prefix: string,
): Promise<{ id: string; username: string }> {
  const username = `${prefix}_${uniqueSuffix()}`;
  const id = await pools.withAuthTx(async (client) => {
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO users (username, password_hash, reporting_currency, adult_attested_at,
         terms_version, privacy_notice_version)
       VALUES ($1, $2, 'LKR', now(), 'v1', 'v1')
       RETURNING id::text AS id`,
      [username, 'integration-test-not-a-real-hash'],
    );
    const userId = inserted.rows[0]?.id;
    if (!userId) throw new Error('failed to insert user');
    return userId;
  });
  return { id, username };
}

export async function insertTestUser(
  client: pg.PoolClient,
  username: string,
): Promise<string> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO users (username, password_hash, reporting_currency, adult_attested_at,
       terms_version, privacy_notice_version)
     VALUES ($1, $2, 'LKR', now(), 'v1', 'v1')
     RETURNING id::text AS id`,
    [username, 'integration-test-not-a-real-hash'],
  );
  const id = inserted.rows[0]?.id;
  if (!id) throw new Error('failed to insert user');
  return id;
}
