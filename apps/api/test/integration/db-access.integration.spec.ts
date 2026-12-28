import { randomBytes } from 'node:crypto';
import pg from 'pg';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is required; run integration tests through apps/api/test/integration/run.sh`,
    );
  }
  return value;
}

describe('database access pattern and RLS', () => {
  it('lets seer_app_auth assume app_auth and denies assuming app_user', async () => {
    const client = new pg.Client({ connectionString: requireEnv('SEER_TEST_DB_APP_AUTH_URL') });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE app_auth');
      const result = await client.query('SELECT 1 AS one');
      expect(result.rows[0]?.one).toBe(1);
      await client.query('COMMIT');

      await client.query('BEGIN');
      await expect(client.query('SET LOCAL ROLE app_user')).rejects.toMatchObject({ code: '42501' });
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
  });

  it('creates two users under app_auth and shows only the app.user_id row to app_user', async () => {
    const suffix = randomBytes(4).toString('hex');
    const usernames = [`it_auth_${suffix}`, `it_user_${suffix}`];
    const authClient = new pg.Client({ connectionString: requireEnv('SEER_TEST_DB_APP_AUTH_URL') });
    await authClient.connect();

    let userOneId: string;
    try {
      await authClient.query('BEGIN');
      await authClient.query('SET LOCAL ROLE app_auth');
      const ids: string[] = [];
      for (const username of usernames) {
        const inserted = await authClient.query<{ id: string }>(
          `INSERT INTO users (username, password_hash, reporting_currency, adult_attested_at,
             terms_version, privacy_notice_version)
           VALUES ($1, $2, 'LKR', now(), 'v1', 'v1')
           RETURNING id::text AS id`,
          [username, 'smoke-test-not-a-real-hash'],
        );
        const id = inserted.rows[0]?.id;
        if (!id) throw new Error(`failed to insert user ${username}`);
        ids.push(id);
      }
      await authClient.query('COMMIT');
      userOneId = ids[0] as string;
    } catch (error) {
      await authClient.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      await authClient.end();
    }

    const userClient = new pg.Client({ connectionString: requireEnv('SEER_TEST_DB_APP_USER_URL') });
    await userClient.connect();
    try {
      await userClient.query('BEGIN');
      await userClient.query('SET LOCAL ROLE app_user');
      await userClient.query("SELECT set_config('app.user_id', $1, true)", [userOneId]);
      const visible = await userClient.query<{ id: string; username: string }>(
        'SELECT id::text AS id, username FROM users ORDER BY username',
      );
      expect(visible.rows).toEqual([{ id: userOneId, username: usernames[0] }]);
      await userClient.query('COMMIT');
    } finally {
      await userClient.end();
    }
  });
});
