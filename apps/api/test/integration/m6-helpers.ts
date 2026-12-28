import type { Server } from 'node:http';
import request from 'supertest';
import type { ApiConfig } from '../../src/config/index.js';
import {
  deriveCsrfToken,
  hashCsrfToken,
  hashToken,
  newSessionToken,
} from '../../src/crypto/index.js';
import { withOwnerClient } from './helpers.js';
import {
  cookieValue,
  findSetCookie,
} from './identity-helpers.js';

export interface SessionCredentials {
  cookie: string;
  csrf: string;
}

export interface TrustedDeviceFixture {
  device: {
    id: string;
    name: string;
    platform: string;
    current: boolean;
    lastUsedAt: string;
    expiresAt: string;
  };
  token: string;
  setCookie: string;
  cookie: string;
}

export async function createTrustedDevice(
  server: Server,
  config: ApiConfig,
  session: SessionCredentials,
  body: Record<string, unknown> = { name: 'Phone', platform: 'iOS' },
): Promise<TrustedDeviceFixture> {
  const response = await request(server)
    .post('/api/v1/trusted-devices')
    .set('Origin', config.appOrigin)
    .set('Cookie', session.cookie)
    .set('X-CSRF-Token', session.csrf)
    .send(body);
  if (response.status !== 201) {
    throw new Error(
      `trusted device create failed: status=${String(response.status)} body=${JSON.stringify(response.body)}`,
    );
  }
  const setCookie = findSetCookie(response, '__Host-seer_device');
  if (setCookie === undefined) throw new Error('trusted device response did not set device cookie');
  const token = cookieValue(setCookie);
  return {
    device: response.body as TrustedDeviceFixture['device'],
    token,
    setCookie,
    cookie: `__Host-seer_device=${token}`,
  };
}

export async function reauthenticate(
  server: Server,
  config: ApiConfig,
  session: SessionCredentials,
  password: string,
): Promise<SessionCredentials & { reauthenticatedUntil: string }> {
  const response = await request(server)
    .post('/api/v1/session/reauth')
    .set('Origin', config.appOrigin)
    .set('Cookie', session.cookie)
    .set('X-CSRF-Token', session.csrf)
    .send({ password });
  if (response.status !== 200) {
    throw new Error(
      `reauth failed: status=${String(response.status)} body=${JSON.stringify(response.body)}`,
    );
  }
  const setCookie = findSetCookie(response, '__Host-seer_session');
  if (setCookie === undefined) throw new Error('reauth did not set a session cookie');
  const token = cookieValue(setCookie);
  const body = response.body as { csrfToken: string; reauthenticatedUntil: string };
  return {
    cookie: `__Host-seer_session=${token}`,
    csrf: body.csrfToken,
    reauthenticatedUntil: body.reauthenticatedUntil,
  };
}

export async function ownerQuery<T>(text: string, values: unknown[] = []): Promise<T[]> {
  return withOwnerClient(async (client) => {
    const result = await client.query(text, values);
    return result.rows as T[];
  });
}

export interface AuditRow {
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  outcome: string;
  request_id: string | null;
  address_hash: Buffer | null;
  metadata: Record<string, unknown>;
}

export async function auditRowsForRequest(requestId: string): Promise<AuditRow[]> {
  return ownerQuery<AuditRow>(
    `SELECT actor_id::text AS actor_id, action, target_type, target_id::text AS target_id,
            outcome, request_id::text AS request_id, address_hash, metadata
       FROM audit_events WHERE request_id = $1 ORDER BY id`,
    [requestId],
  );
}

export interface SessionFixtureOptions {
  userId: string;
  config: ApiConfig;
  createdAt: Date;
  reauthenticatedAt: Date | null;
  expiresAt?: Date;
  absoluteExpiresAt?: Date;
}

// Owner-inserted session fixture for cases the public API cannot create (for example a session
// created after a pending reset request, which password sign-in would otherwise cancel).
export async function insertSessionFixture(
  options: SessionFixtureOptions,
): Promise<SessionCredentials & { token: string; sessionId: string }> {
  const token = newSessionToken();
  const csrf = deriveCsrfToken(options.config.sessionServerKey, token);
  const tokenHash = hashToken(token);
  const csrfHash = hashCsrfToken(csrf);
  const expiresAt = options.expiresAt ?? new Date(options.createdAt.getTime() + 7 * 86_400_000);
  const absoluteExpiresAt =
    options.absoluteExpiresAt ?? new Date(options.createdAt.getTime() + 30 * 86_400_000);
  const rows = await ownerQuery<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, created_at, expires_at,
       absolute_expires_at, reauthenticated_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     RETURNING id::text AS id`,
    [
      options.userId,
      tokenHash,
      csrfHash,
      options.createdAt,
      expiresAt,
      absoluteExpiresAt,
      options.reauthenticatedAt,
    ],
  );
  const sessionId = rows[0]?.id;
  if (sessionId === undefined) throw new Error('failed to insert session fixture');
  return { token, csrf, cookie: `__Host-seer_session=${token}`, sessionId };
}
