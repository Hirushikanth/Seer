import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { createIntegrationPools, withOwnerClient } from './helpers.js';
import { createIdentityTestApp, type TestIdentityApp } from './identity-helpers.js';
import {
  generateIdempotencyKey,
  insertAccountFixture,
  resetLedgerTestState,
  signupLedgerUser,
  type LedgerTestUser,
} from './ledger-helpers.js';

interface UserRowSnapshot {
  id: string;
  username: string;
  password_hash: string;
  reporting_currency: string;
  time_zone: string;
  preferences: Record<string, unknown>;
  adult_attested_at: Date;
  terms_version: string;
  privacy_notice_version: string;
  created_at: Date;
  deletion_requested_at: Date | null;
  deletion_effective_at: Date | null;
}

interface UserBody {
  id: string;
  username: string;
  reportingCurrency: string;
  timeZone: string;
  preferences: Record<string, unknown>;
  createdAt: string;
}

async function userRowSnapshot(userId: string): Promise<UserRowSnapshot> {
  return withOwnerClient(async (client) => {
    const result = await client.query<UserRowSnapshot>(
      `SELECT id::text AS id, username, password_hash,
              reporting_currency::text AS reporting_currency, time_zone, preferences,
              adult_attested_at, terms_version, privacy_notice_version, created_at,
              deletion_requested_at, deletion_effective_at
         FROM users WHERE id = $1::uuid`,
      [userId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('user row missing');
    return row;
  });
}

async function auditCountForUser(userId: string): Promise<number> {
  return withOwnerClient(async (client) => {
    const result = await client.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM audit_events WHERE actor_id = $1::uuid',
      [userId],
    );
    return result.rows[0]?.count ?? 0;
  });
}

describe('settings API (PostgreSQL 16)', () => {
  let app: INestApplication;
  let server: Server;
  let config: ApiConfig;
  let pools: DatabasePools;

  beforeAll(async () => {
    const testApp: TestIdentityApp = await createIdentityTestApp();
    app = testApp.app;
    server = testApp.server;
    config = testApp.config;
    pools = createIntegrationPools({ maxPoolSize: 4 });
  });

  afterAll(async () => {
    await app.close();
    await pools.end();
  });

  beforeEach(async () => {
    await resetLedgerTestState();
  });

  async function signup(): Promise<LedgerTestUser> {
    return signupLedgerUser({ server, config });
  }

  it('returns the User DTO from GET /settings and requires authentication', async () => {
    const user = await signup();
    const unauthenticated = await user.client.get('/api/v1/settings', { omitAuth: true });
    expect(unauthenticated.status).toBe(401);
    expect((unauthenticated.body as { error: { code: string } }).error.code).toBe(
      'UNAUTHENTICATED',
    );

    const response = await user.client.get('/api/v1/settings');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const body = response.body as UserBody;
    expect(Object.keys(body).sort()).toEqual([
      'createdAt',
      'id',
      'preferences',
      'reportingCurrency',
      'timeZone',
      'username',
    ]);
    expect(body).toEqual({
      id: user.userId,
      username: user.username,
      reportingCurrency: 'LKR',
      timeZone: 'UTC',
      preferences: {},
      createdAt: expect.any(String),
    });
    const row = await userRowSnapshot(user.userId);
    expect(body.createdAt).toBe(row.created_at.toISOString());
  });

  it('updates settings, merges preferences by field, and reflects changes in GET', async () => {
    const user = await signup();
    const account = await insertAccountFixture(pools, user.userId, { currency: 'LKR' });

    const first = await user.client.patch('/api/v1/settings', {
      reportingCurrency: 'USD',
      timeZone: 'Asia/Colombo',
      preferences: {
        dateFormat: 'DD/MM/YYYY',
        numberFormat: '1.234,56',
        theme: 'dark',
      },
    });
    expect(first.status).toBe(200);
    const afterFirst = first.body as UserBody;
    expect(afterFirst).toMatchObject({
      id: user.userId,
      username: user.username,
      reportingCurrency: 'USD',
      timeZone: 'Asia/Colombo',
      preferences: {
        dateFormat: 'DD/MM/YYYY',
        numberFormat: '1.234,56',
        theme: 'dark',
      },
    });
    let row = await userRowSnapshot(user.userId);
    expect(row.reporting_currency).toBe('USD');
    expect(row.time_zone).toBe('Asia/Colombo');
    expect(row.preferences).toEqual({
      dateFormat: 'DD/MM/YYYY',
      numberFormat: '1.234,56',
      theme: 'dark',
    });

    // Partial preferences merge: absent fields stay unchanged.
    const partial = await user.client.patch('/api/v1/settings', {
      preferences: { theme: 'light', dateFormat: 'MM/DD/YYYY' },
    });
    expect(partial.status).toBe(200);
    expect((partial.body as UserBody).preferences).toEqual({
      dateFormat: 'MM/DD/YYYY',
      numberFormat: '1.234,56',
      theme: 'light',
    });

    const setDefault = await user.client.patch('/api/v1/settings', {
      preferences: { defaultAccountId: account.id },
    });
    expect(setDefault.status).toBe(200);
    expect((setDefault.body as UserBody).preferences).toEqual({
      dateFormat: 'MM/DD/YYYY',
      numberFormat: '1.234,56',
      theme: 'light',
      defaultAccountId: account.id,
    });

    const clearDefault = await user.client.patch('/api/v1/settings', {
      preferences: { defaultAccountId: null },
    });
    expect(clearDefault.status).toBe(200);
    expect((clearDefault.body as UserBody).preferences).toEqual({
      dateFormat: 'MM/DD/YYYY',
      numberFormat: '1.234,56',
      theme: 'light',
      defaultAccountId: null,
    });

    // Preferences-only empty object keeps the merged value (no-op update).
    const emptyPrefs = await user.client.patch('/api/v1/settings', { preferences: {} });
    expect(emptyPrefs.status).toBe(200);
    expect((emptyPrefs.body as UserBody).preferences).toEqual({
      dateFormat: 'MM/DD/YYYY',
      numberFormat: '1.234,56',
      theme: 'light',
      defaultAccountId: null,
    });

    row = await userRowSnapshot(user.userId);
    expect(row.preferences).toEqual({
      dateFormat: 'MM/DD/YYYY',
      numberFormat: '1.234,56',
      theme: 'light',
      defaultAccountId: null,
    });
    expect(row.reporting_currency).toBe('USD');
    expect(row.time_zone).toBe('Asia/Colombo');

    const read = await user.client.get('/api/v1/settings');
    expect(read.status).toBe(200);
    expect(read.body).toEqual({
      id: user.userId,
      username: user.username,
      reportingCurrency: 'USD',
      timeZone: 'Asia/Colombo',
      preferences: {
        dateFormat: 'MM/DD/YYYY',
        numberFormat: '1.234,56',
        theme: 'light',
        defaultAccountId: null,
      },
      createdAt: row.created_at.toISOString(),
    });
  });

  it('rejects empty bodies, unknown fields, invalid enums/zones/currencies with 422 and no change', async () => {
    const user = await signup();
    const before = await userRowSnapshot(user.userId);

    const empty = await user.client.patch('/api/v1/settings', {});
    expect(empty.status).toBe(422);
    expect((empty.body as { error: { code: string; fields: Array<{ path: string; code: string }> } }).error.code).toBe(
      'VALIDATION_FAILED',
    );
    expect(
      (empty.body as { error: { fields: Array<{ path: string; code: string }> } }).error.fields,
    ).toContainEqual(expect.objectContaining({ path: 'body', code: 'MIN_PROPERTIES' }));

    const unknownTop = await user.client.patch('/api/v1/settings', { theme: 'dark' });
    expect(unknownTop.status).toBe(422);
    expect(
      (unknownTop.body as { error: { fields: Array<{ path: string; code: string }> } }).error.fields,
    ).toContainEqual(expect.objectContaining({ path: 'theme', code: 'UNKNOWN_FIELD' }));

    const unknownNested = await user.client.patch('/api/v1/settings', {
      preferences: { theme: 'dark', extra: 1 },
    });
    expect(unknownNested.status).toBe(422);
    expect(
      (unknownNested.body as { error: { fields: Array<{ path: string; code: string }> } }).error
        .fields,
    ).toContainEqual(
      expect.objectContaining({ path: 'preferences.extra', code: 'UNKNOWN_FIELD' }),
    );

    const invalid = await user.client.patch('/api/v1/settings', {
      reportingCurrency: 'ZZZ',
      timeZone: 'Not/AZone',
      preferences: {
        dateFormat: 'ISO',
        numberFormat: '1,234',
        theme: 'sepia',
        defaultAccountId: 'not-a-uuid',
      },
    });
    expect(invalid.status).toBe(422);
    const invalidFields = (
      invalid.body as { error: { fields: Array<{ path: string; code: string }> } }
    ).error.fields;
    expect(invalidFields).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'timeZone', code: 'INVALID_TIME_ZONE' }),
        expect.objectContaining({ path: 'preferences.dateFormat', code: 'INVALID_ENUM' }),
        expect.objectContaining({ path: 'preferences.numberFormat', code: 'INVALID_ENUM' }),
        expect.objectContaining({ path: 'preferences.theme', code: 'INVALID_ENUM' }),
        expect.objectContaining({
          path: 'preferences.defaultAccountId',
          code: 'INVALID_FORMAT',
        }),
      ]),
    );

    const unknownCurrency = await user.client.patch('/api/v1/settings', {
      reportingCurrency: 'ZZZ',
    });
    expect(unknownCurrency.status).toBe(422);
    expect(
      (unknownCurrency.body as { error: { fields: Array<{ path: string; code: string }> } }).error
        .fields,
    ).toContainEqual(
      expect.objectContaining({ path: 'reportingCurrency', code: 'UNSUPPORTED_CURRENCY' }),
    );

    const longZone = await user.client.patch('/api/v1/settings', {
      timeZone: 'A'.repeat(65),
    });
    expect(longZone.status).toBe(422);

    const after = await userRowSnapshot(user.userId);
    expect(after).toEqual(before);
  });

  it('validates defaultAccountId ownership: owned/null accepted, foreign/missing returns 404 atomically', async () => {
    const owner = await signup();
    const other = await signup();
    const ownAccount = await insertAccountFixture(pools, owner.userId, { currency: 'LKR' });
    const foreignAccount = await insertAccountFixture(pools, other.userId, { currency: 'LKR' });
    const missingAccountId = '00000000-0000-4000-8000-000000000000';

    const before = await userRowSnapshot(owner.userId);

    const foreign = await owner.client.patch('/api/v1/settings', {
      reportingCurrency: 'EUR',
      preferences: { defaultAccountId: foreignAccount.id },
    });
    expect(foreign.status).toBe(404);
    expect((foreign.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');
    expect(await userRowSnapshot(owner.userId)).toEqual(before);

    const missing = await owner.client.patch('/api/v1/settings', {
      preferences: { defaultAccountId: missingAccountId },
    });
    expect(missing.status).toBe(404);
    expect((missing.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');
    expect(await userRowSnapshot(owner.userId)).toEqual(before);

    const owned = await owner.client.patch('/api/v1/settings', {
      preferences: { defaultAccountId: ownAccount.id },
    });
    expect(owned.status).toBe(200);
    expect((owned.body as UserBody).preferences.defaultAccountId).toBe(ownAccount.id);

    const cleared = await owner.client.patch('/api/v1/settings', {
      preferences: { defaultAccountId: null },
    });
    expect(cleared.status).toBe(200);
    expect((cleared.body as UserBody).preferences.defaultAccountId).toBeNull();

    const wrongType = await owner.client.patch('/api/v1/settings', {
      preferences: { defaultAccountId: 42 },
    });
    expect(wrongType.status).toBe(422);
  });

  it('returns 423 PROFILE_SUSPENDED on GET and PATCH when the deletion grace period has ended', async () => {
    const user = await signup();
    await withOwnerClient(async (client) => {
      await client.query(
        `UPDATE users
            SET deletion_requested_at = t.req,
                deletion_effective_at = t.req + interval '30 days'
           FROM (SELECT now() - interval '31 days' AS req) t
          WHERE id = $1::uuid`,
        [user.userId],
      );
    });
    const before = await userRowSnapshot(user.userId);

    const get = await user.client.get('/api/v1/settings');
    expect(get.status).toBe(423);
    expect((get.body as { error: { code: string } }).error.code).toBe('PROFILE_SUSPENDED');

    const patch = await user.client.patch('/api/v1/settings', { reportingCurrency: 'USD' });
    expect(patch.status).toBe(423);
    expect((patch.body as { error: { code: string } }).error.code).toBe('PROFILE_SUSPENDED');

    expect(await userRowSnapshot(user.userId)).toEqual(before);
  });

  it('never touches ungranted user columns and app_user cannot update or read them', async () => {
    const user = await signup();
    const before = await userRowSnapshot(user.userId);

    const response = await user.client.patch('/api/v1/settings', {
      reportingCurrency: 'GBP',
      timeZone: 'Europe/London',
      preferences: { theme: 'light', numberFormat: '1 234,56' },
    });
    expect(response.status).toBe(200);

    const after = await userRowSnapshot(user.userId);
    expect(after.reporting_currency).toBe('GBP');
    expect(after.time_zone).toBe('Europe/London');
    expect(after.preferences).toEqual({ theme: 'light', numberFormat: '1 234,56' });
    // Every column outside the app_user UPDATE grant is unchanged.
    expect(after.id).toBe(before.id);
    expect(after.username).toBe(before.username);
    expect(after.password_hash).toBe(before.password_hash);
    expect(after.adult_attested_at).toEqual(before.adult_attested_at);
    expect(after.terms_version).toBe(before.terms_version);
    expect(after.privacy_notice_version).toBe(before.privacy_notice_version);
    expect(after.created_at).toEqual(before.created_at);
    expect(after.deletion_requested_at).toBeNull();
    expect(after.deletion_effective_at).toBeNull();

    // Direct app_user attempts against ungranted columns fail with insufficient privilege.
    const denied = [
      "UPDATE users SET password_hash = 'x' WHERE id = $1::uuid",
      "UPDATE users SET username = 'other_name' WHERE id = $1::uuid",
      "UPDATE users SET deletion_requested_at = now() WHERE id = $1::uuid",
      'SELECT password_hash FROM users WHERE id = $1::uuid',
    ];
    for (const sql of denied) {
      await expect(
        pools.withUserTx(user.userId, async (client) => client.query(sql, [user.userId])),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });

  it('ignores Idempotency-Key on PATCH, writes no audit row, and does not persist keys', async () => {
    const user = await signup();
    const auditBefore = await auditCountForUser(user.userId);
    const key = generateIdempotencyKey();

    const first = await user.client.patch(
      '/api/v1/settings',
      { preferences: { theme: 'dark' } },
      { idempotencyKey: key },
    );
    expect(first.status).toBe(200);
    const second = await user.client.patch(
      '/api/v1/settings',
      { preferences: { theme: 'light' } },
      { idempotencyKey: key },
    );
    expect(second.status).toBe(200);
    expect((second.body as UserBody).preferences.theme).toBe('light');
    expect(first.headers['idempotency-replayed']).toBeUndefined();

    const idempotencyRows = await withOwnerClient(async (client) => {
      const result = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM idempotency_keys WHERE user_id = $1::uuid',
        [user.userId],
      );
      return result.rows[0]?.count ?? 0;
    });
    expect(idempotencyRows).toBe(0);
    expect(await auditCountForUser(user.userId)).toBe(auditBefore);
  });
});
