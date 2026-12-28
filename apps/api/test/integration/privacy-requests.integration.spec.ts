import { jest } from '@jest/globals';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { ApiConfig } from '../../src/config/index.js';
import type { DatabasePools } from '../../src/db/index.js';
import { PRIVACY_LIMIT_ENV } from '../../src/privacy/privacy.config.js';
import { RATE_LIMIT_RULES } from '../../src/ratelimit/index.js';
import { createIntegrationPools, uniqueSuffix, withOwnerClient } from './helpers.js';
import {
  createIdentityTestApp,
  resetIdentityTestState,
  type TestIdentityApp,
} from './identity-helpers.js';

jest.setTimeout(180_000);

const PRIVACY_SCOPE = RATE_LIMIT_RULES.PRIVACY_CONTACT_ADDRESS_HOUR.scope;

interface PrivacyRow {
  id: string;
  contact: string;
  message: string;
  created_at: Date;
  expires_at: Date;
  expiry_ok: boolean;
  contact_length: number;
  message_length: number;
}

interface AuditRow {
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  outcome: string;
  request_id: string | null;
  address_hash: Buffer | null;
  metadata: Record<string, unknown>;
}

function requestIdOf(response: request.Response): string {
  return String(response.headers['x-request-id'] ?? '');
}

async function ownerQuery<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return withOwnerClient(async (client) => {
    const result = await client.query<Record<string, unknown>>(sql, params);
    return result.rows as unknown as T[];
  });
}

async function countRows(table: 'users' | 'privacy_requests'): Promise<number> {
  const rows = await ownerQuery<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`);
  return rows[0]?.count ?? 0;
}

async function privacyRowByContact(contact: string): Promise<PrivacyRow> {
  const rows = await ownerQuery<PrivacyRow>(
    `SELECT id::text AS id, contact, message, created_at, expires_at,
            expires_at = created_at + interval '12 months' AS expiry_ok,
            char_length(contact) AS contact_length,
            char_length(message) AS message_length
       FROM privacy_requests
      WHERE contact = $1
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [contact],
  );
  const row = rows[0];
  if (!row) throw new Error('privacy_requests row missing');
  return row;
}

async function auditRowsForRequest(requestId: string): Promise<AuditRow[]> {
  return ownerQuery<AuditRow>(
    `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
            outcome, request_id::text AS request_id, address_hash, metadata
       FROM audit_events WHERE request_id = $1::uuid ORDER BY id`,
    [requestId],
  );
}

async function auditRowsForTarget(targetId: string): Promise<AuditRow[]> {
  return ownerQuery<AuditRow>(
    `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
            outcome, request_id::text AS request_id, address_hash, metadata
       FROM audit_events WHERE target_id = $1::uuid ORDER BY id`,
    [targetId],
  );
}

async function resetAuthRateLimits(): Promise<void> {
  await withOwnerClient(async (client) => {
    await client.query('DELETE FROM auth_rate_limits');
  });
}

describe('privacy contact form endpoint (PostgreSQL 16)', () => {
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
    await resetIdentityTestState();
  });

  function submit(body: unknown): request.Test {
    return request(server)
      .post('/api/v1/privacy-requests')
      .set('Origin', config.appOrigin)
      .send(body as object);
  }

  it('accepts a public submission with 202, stores one immutable row and audits with a null actor, creating no user', async () => {
    const suffix = uniqueSuffix();
    const contact = `privacy_${suffix}@example.com`;
    const message = `Please contact me about data rights (${suffix}).`;
    const usersBefore = await countRows('users');
    const privacyBefore = await countRows('privacy_requests');

    const response = await submit({ contact, message });
    expect(response.status).toBe(202);
    expect(response.body).toEqual({ accepted: true });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
    const requestId = requestIdOf(response);
    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    // No account was created or required and the response reveals nothing beyond accepted.
    expect(await countRows('users')).toBe(usersBefore);
    expect(await countRows('privacy_requests')).toBe(privacyBefore + 1);

    const row = await privacyRowByContact(contact);
    expect(row.message).toBe(message);
    expect(row.expiry_ok).toBe(true);
    expect(row.contact_length).toBe(contact.length);
    expect(row.message_length).toBe(message.length);

    // Audit: null actor, privacy_request target type, target id = row id, keyed address hash.
    const audits = await auditRowsForTarget(row.id);
    expect(audits).toHaveLength(1);
    const audit = audits[0];
    expect(audit).toMatchObject({
      actor_id: null,
      action: 'privacy.request.submit',
      target_type: 'privacy_request',
      target_id: row.id,
      outcome: 'SUCCESS',
      request_id: requestId,
      metadata: {},
    });
    expect(audit?.address_hash).toBeInstanceOf(Buffer);
    expect(audit?.address_hash?.length).toBe(32);
    expect(audit?.address_hash?.toString('utf8')).not.toContain('127.0.0.1');

    // One address-bucket counter row, hashed key, never the raw address.
    const limiterRows = await ownerQuery<{ count: number; key_hash: Buffer; blocked_until: Date | null }>(
      `SELECT count, key_hash, blocked_until FROM auth_rate_limits WHERE scope = $1 ORDER BY window_start`,
      [PRIVACY_SCOPE],
    );
    expect(limiterRows).toHaveLength(1);
    expect(limiterRows[0]?.count).toBe(1);
    expect(limiterRows[0]?.blocked_until).toBeNull();
    expect(limiterRows[0]?.key_hash).toHaveLength(32);
    expect(limiterRows[0]?.key_hash.equals(Buffer.from('127.0.0.1', 'utf8'))).toBe(false);
  });

  it('accepts maximum lengths by Unicode code points (200 emoji contact, 4000 char message)', async () => {
    const suffix = uniqueSuffix();
    const contact = '\u{1F600}'.repeat(200);
    const marker = `MAX_${suffix}_`;
    const message = marker + 'm'.repeat(4000 - marker.length);
    expect([...contact]).toHaveLength(200);
    expect(message.length).toBe(4000);

    const response = await submit({ contact, message });
    expect(response.status).toBe(202);
    expect(response.body).toEqual({ accepted: true });

    const rows = await ownerQuery<PrivacyRow>(
      `SELECT id::text AS id, contact, message, created_at, expires_at,
              expires_at = created_at + interval '12 months' AS expiry_ok,
              char_length(contact) AS contact_length,
              char_length(message) AS message_length
         FROM privacy_requests
        WHERE message LIKE $1
        ORDER BY created_at DESC LIMIT 1`,
      [`${marker}%`],
    );
    const row = rows[0];
    expect(row?.contact_length).toBe(200);
    expect(row?.message_length).toBe(4000);
    expect(row?.contact).toBe(contact);
    expect(row?.message).toBe(message);
    expect(row?.expiry_ok).toBe(true);
  });

  it('returns 422 VALIDATION_FAILED with field errors for invalid bodies and writes nothing', async () => {
    const privacyBefore = await countRows('privacy_requests');
    const maxMessage = 'm'.repeat(4000);
    const cases: Array<{
      body: unknown;
      fields: Array<{ path: string; code: string }>;
    }> = [
      {
        body: {},
        fields: [
          { path: 'contact', code: 'REQUIRED' },
          { path: 'message', code: 'REQUIRED' },
        ],
      },
      {
        body: { contact: '', message: '' },
        fields: [
          { path: 'contact', code: 'INVALID_LENGTH' },
          { path: 'message', code: 'INVALID_LENGTH' },
        ],
      },
      {
        body: { contact: 'c'.repeat(201), message: 'm'.repeat(4001) },
        fields: [
          { path: 'contact', code: 'INVALID_LENGTH' },
          { path: 'message', code: 'INVALID_LENGTH' },
        ],
      },
      {
        body: { contact: '\u{1F600}'.repeat(201), message: maxMessage },
        fields: [{ path: 'contact', code: 'INVALID_LENGTH' }],
      },
      {
        body: { contact: 42, message: null },
        fields: [
          { path: 'contact', code: 'INVALID_TYPE' },
          { path: 'message', code: 'INVALID_TYPE' },
        ],
      },
      {
        body: { contact: 'ok', message: 'ok', userId: '00000000-0000-4000-8000-000000000000' },
        fields: [{ path: 'userId', code: 'UNKNOWN_FIELD' }],
      },
      {
        body: [],
        fields: [{ path: 'body', code: 'INVALID_TYPE' }],
      },
    ];

    for (const testCase of cases) {
      // Each invalid request still consumes address quota (limit checked before validation), so
      // reset counters between cases to observe every 422 deterministically.
      await resetAuthRateLimits();
      const response = await submit(testCase.body);
      expect(response.status).toBe(422);
      const error = (response.body as {
        error: { code: string; requestId: string; fields: Array<{ path: string; code: string }> };
      }).error;
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.requestId).toBe(response.headers['x-request-id']);
      for (const expected of testCase.fields) {
        expect(error.fields).toEqual(
          expect.arrayContaining([expect.objectContaining(expected)]),
        );
      }
      expect(await auditRowsForRequest(requestIdOf(response))).toHaveLength(0);
    }
    expect(await countRows('privacy_requests')).toBe(privacyBefore);
  });

  it('limits submissions to 5 per address per hour with Retry-After and no increment when blocked', async () => {
    const suffix = uniqueSuffix();
    const privacyBefore = await countRows('privacy_requests');
    const requestIds: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const response = await submit({
        contact: `rl_${suffix}_${String(index)}@example.com`,
        message: `rate limit message ${String(index)}`,
      });
      expect(response.status).toBe(202);
      expect(response.body).toEqual({ accepted: true });
      requestIds.push(requestIdOf(response));
    }
    expect(await countRows('privacy_requests')).toBe(privacyBefore + 5);
    const audits = await ownerQuery<AuditRow>(
      `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
              outcome, request_id::text AS request_id, address_hash, metadata
         FROM audit_events WHERE request_id = ANY($1::uuid[])`,
      [requestIds],
    );
    expect(audits).toHaveLength(5);
    expect(audits.every((audit) => audit.actor_id === null)).toBe(true);

    const blocked = await submit({
      contact: `rl_${suffix}_5@example.com`,
      message: 'blocked',
    });
    expect(blocked.status).toBe(429);
    expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    const retryAfter = String(blocked.headers['retry-after'] ?? '');
    expect(retryAfter).toMatch(/^[0-9]+$/);
    expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
    expect(Number(retryAfter)).toBeLessThanOrEqual(3600);
    expect(await countRows('privacy_requests')).toBe(privacyBefore + 5);
    expect(await auditRowsForRequest(requestIdOf(blocked))).toHaveLength(0);

    const again = await submit({ contact: 'sixth@example.com', message: 'still blocked' });
    expect(again.status).toBe(429);
    expect(await countRows('privacy_requests')).toBe(privacyBefore + 5);

    const limiterRows = await ownerQuery<{ count: number; blocked_until: Date | null }>(
      `SELECT count, blocked_until FROM auth_rate_limits WHERE scope = $1`,
      [PRIVACY_SCOPE],
    );
    expect(limiterRows).toHaveLength(1);
    expect(limiterRows[0]?.count).toBe(5);
    expect(limiterRows[0]?.blocked_until).toBeNull();
  });

  it('requires an exact same-origin Origin header before rate limiting or storage', async () => {
    const privacyBefore = await countRows('privacy_requests');
    const validBody = { contact: 'origin@example.com', message: 'origin check' };

    const attempts: Array<request.Test> = [
      request(server).post('/api/v1/privacy-requests').send(validBody),
      request(server)
        .post('/api/v1/privacy-requests')
        .set('Origin', 'http://evil.example')
        .send(validBody),
      request(server)
        .post('/api/v1/privacy-requests')
        .set('Origin', 'http://evil.example')
        .set('Referer', config.appOrigin)
        .send(validBody),
      request(server)
        .post('/api/v1/privacy-requests')
        .set('Origin', `${config.appOrigin}/`)
        .send(validBody),
    ];
    for (const attempt of attempts) {
      const response = await attempt;
      expect(response.status).toBe(403);
      const error = (response.body as { error: { code: string; requestId: string } }).error;
      expect(error.code).toBe('ORIGIN_REJECTED');
      expect(error.requestId).toBe(response.headers['x-request-id']);
      expect(await auditRowsForRequest(requestIdOf(response))).toHaveLength(0);
    }
    expect(await countRows('privacy_requests')).toBe(privacyBefore);
    const limiterRows = await ownerQuery<{ count: number }>(
      `SELECT count FROM auth_rate_limits WHERE scope = $1`,
      [PRIVACY_SCOPE],
    );
    expect(limiterRows).toHaveLength(0);
  });

  it('makes stored rows immutable and exposes no read/edit/delete endpoint', async () => {
    const suffix = uniqueSuffix();
    const contact = `immutable_${suffix}@example.com`;
    const message = `immutable message ${suffix}`;
    const response = await submit({ contact, message });
    expect(response.status).toBe(202);
    const row = await privacyRowByContact(contact);

    // The guard_privacy_request trigger rejects UPDATE (SE132) and DELETE (SE133) even for the
    // table owner while the row is unexpired.
    await expect(
      withOwnerClient(async (client) => {
        await client.query(`UPDATE privacy_requests SET message = 'tampered' WHERE id = $1::uuid`, [
          row.id,
        ]);
      }),
    ).rejects.toMatchObject({ code: 'SE132' });
    await expect(
      withOwnerClient(async (client) => {
        await client.query('DELETE FROM privacy_requests WHERE id = $1::uuid', [row.id]);
      }),
    ).rejects.toMatchObject({ code: 'SE133' });
    expect((await privacyRowByContact(contact)).message).toBe(message);

    // No endpoint exists to read, edit or delete privacy requests.
    const get = await request(server).get('/api/v1/privacy-requests');
    expect(get.status).toBe(404);
    expect((get.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');
    const del = await request(server)
      .delete('/api/v1/privacy-requests')
      .set('Origin', config.appOrigin);
    expect(del.status).toBe(404);
    expect((del.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');
    const delId = await request(server)
      .delete(`/api/v1/privacy-requests/${row.id}`)
      .set('Origin', config.appOrigin);
    expect(delId.status).toBe(404);
    const patch = await request(server)
      .patch(`/api/v1/privacy-requests/${row.id}`)
      .set('Origin', config.appOrigin)
      .send({ message: 'tampered' });
    expect(patch.status).toBe(404);
    expect((patch.body as { error: { code: string } }).error.code).toBe('NOT_FOUND');
    // The stored row is untouched after all attempted routes.
    expect((await privacyRowByContact(contact)).message).toBe(message);
  });

  it('honours env-configured small limits', async () => {
    process.env[PRIVACY_LIMIT_ENV.ADDRESS_LIMIT] = '2';
    const smallApp = await createIdentityTestApp();
    try {
      await resetIdentityTestState();
      const first = await request(smallApp.server)
        .post('/api/v1/privacy-requests')
        .set('Origin', smallApp.config.appOrigin)
        .send({ contact: 'small1@example.com', message: 'first' });
      expect(first.status).toBe(202);
      const second = await request(smallApp.server)
        .post('/api/v1/privacy-requests')
        .set('Origin', smallApp.config.appOrigin)
        .send({ contact: 'small2@example.com', message: 'second' });
      expect(second.status).toBe(202);
      const blocked = await request(smallApp.server)
        .post('/api/v1/privacy-requests')
        .set('Origin', smallApp.config.appOrigin)
        .send({ contact: 'small3@example.com', message: 'third' });
      expect(blocked.status).toBe(429);
      expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    } finally {
      await smallApp.close();
      delete process.env[PRIVACY_LIMIT_ENV.ADDRESS_LIMIT];
    }
  });
});
