import { jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { HashPermitExceededError } from '../crypto/index.js';
import { HOUR_MS } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import {
  FakeIdentityRuntime,
  makeSessionContext,
  requestMeta,
  type QueryHandler,
} from '../../test/unit/identity-fakes.js';
import { ProfileDeletionController } from './auth.controller.js';
import { DELETION_GRACE_MS } from './auth.constants.js';
import { DELETION_USER_SCOPE, ProfileDeletionService } from './profile-deletion.service.js';
import type { Deletion } from './auth.types.js';
import type { SessionHttpRequest } from './http.js';

const USER_ID = '22222222-2222-4222-8222-222222222222';
const STRONG_PASSWORD = 'quiet river lantern meadow 4821';
const VALID_BODY = { password: STRONG_PASSWORD, confirm: 'DELETE MY ACCOUNT' };

async function expectSeerError(promise: Promise<unknown>): Promise<SeerError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SeerError);
    return error as SeerError;
  }
  throw new Error('expected SeerError');
}

function deletionHandler(state: { updateError?: unknown } = {}): QueryHandler {
  return (text, values) => {
    if (text.startsWith('SELECT password_hash FROM users')) {
      return { rows: [{ password_hash: 'stored-password-hash' }] };
    }
    if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: USER_ID }] };
    if (text.startsWith('UPDATE users')) {
      if (state.updateError !== undefined) throw state.updateError;
      return { rows: [] };
    }
    if (text.startsWith('UPDATE sessions')) return { rows: [] };
    if (text.startsWith('UPDATE trusted_devices')) return { rows: [] };
    if (text.startsWith('UPDATE recovery_codes')) return { rows: [] };
    void values;
    return undefined;
  };
}

describe('ProfileDeletionService', () => {
  it('consumes the 3-per-user hourly deletion limit before validation or password checks', async () => {
    const runtime = new FakeIdentityRuntime();
    runtime.rateLimitDecision = { allowed: false, retryAfterSeconds: 1234, remaining: 0 };
    const meta = requestMeta();
    const error = await expectSeerError(
      new ProfileDeletionService(runtime).requestDeletion(
        makeSessionContext(),
        VALID_BODY,
        meta,
      ),
    );
    expect(error).toMatchObject({ status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 1234 });
    expect(runtime.rateLimitTargets).toEqual([
      [
        {
          rule: { scope: DELETION_USER_SCOPE, limit: 3, windowMs: HOUR_MS },
          subject: USER_ID,
        },
      ],
    ]);
    expect(runtime.rateLimitTargets[0]?.[0]?.rule).not.toHaveProperty('blockMs');
    expect(runtime.txCount).toBe(0);
    expect(runtime.verifyCalls).toHaveLength(0);
  });

  it('validates the DeletionRequest body before loading the password hash', async () => {
    const runtime = new FakeIdentityRuntime(deletionHandler());
    runtime.verifyResult = true;
    const service = new ProfileDeletionService(runtime);
    const cases: Array<[unknown, string]> = [
      [{ password: STRONG_PASSWORD, confirm: 'delete my account' }, 'confirm'],
      [{ password: STRONG_PASSWORD, confirm: 'DELETE MY ACCOUNT ' }, 'confirm'],
      [{ password: STRONG_PASSWORD, confirm: 'DELETE' }, 'confirm'],
      [{ password: STRONG_PASSWORD }, 'confirm'],
      [{ confirm: 'DELETE MY ACCOUNT' }, 'password'],
      [{ password: '', confirm: 'DELETE MY ACCOUNT' }, 'password'],
      [{ password: 'x'.repeat(257), confirm: 'DELETE MY ACCOUNT' }, 'password'],
      [{ ...VALID_BODY, extra: true }, 'extra'],
      [null, 'body'],
    ];
    for (const [body, path] of cases) {
      const error = await expectSeerError(
        service.requestDeletion(makeSessionContext(), body, requestMeta()),
      );
      expect(error.status).toBe(422);
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.fields?.[0]?.path).toBe(path);
    }
    expect(runtime.txCount).toBe(0);
    expect(runtime.verifyCalls).toHaveLength(0);
  });

  it('rejects a wrong current password with 401 INVALID_CREDENTIALS and makes no changes', async () => {
    const runtime = new FakeIdentityRuntime(deletionHandler());
    runtime.verifyResult = false;
    const error = await expectSeerError(
      new ProfileDeletionService(runtime).requestDeletion(
        makeSessionContext(),
        VALID_BODY,
        requestMeta(),
      ),
    );
    expect(error).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    expect(runtime.verifyCalls).toEqual([
      { hash: 'stored-password-hash', password: STRONG_PASSWORD },
    ]);
    expect(runtime.queries.some((q) => q.text.startsWith('UPDATE users'))).toBe(false);
    expect(runtime.auditWithinTxEvents).toHaveLength(0);
  });

  it('maps HashPermitExceededError to 429 RATE_LIMITED Retry-After 1', async () => {
    const runtime = new FakeIdentityRuntime(deletionHandler());
    runtime.verifyError = new HashPermitExceededError();
    const error = await expectSeerError(
      new ProfileDeletionService(runtime).requestDeletion(
        makeSessionContext(),
        VALID_BODY,
        requestMeta(),
      ),
    );
    expect(error).toMatchObject({ status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 1 });
  });

  it('sets the 30-day grace fields, revokes every credential and audits privacy.deletion.request in one transaction', async () => {
    const runtime = new FakeIdentityRuntime(deletionHandler());
    runtime.verifyResult = true;
    const meta = requestMeta();
    const result = await new ProfileDeletionService(runtime).requestDeletion(
      makeSessionContext(),
      VALID_BODY,
      meta,
    );
    const now = runtime.nowValue;
    const expected: Deletion = {
      requestedAt: new Date(now).toISOString(),
      effectiveAt: new Date(now + DELETION_GRACE_MS).toISOString(),
    };
    expect(result).toEqual(expected);
    expect(new Date(result.effectiveAt).getTime() - new Date(result.requestedAt).getTime()).toBe(
      30 * 86_400_000,
    );

    const update = runtime.queries.find((q) => q.text.startsWith('UPDATE users'));
    expect(update?.text).toContain('deletion_requested_at = $2');
    expect(update?.text).toContain('deletion_effective_at = $3');
    expect(update?.values).toEqual([
      USER_ID,
      new Date(now),
      new Date(now + DELETION_GRACE_MS),
    ]);

    for (const table of ['sessions', 'trusted_devices', 'recovery_codes']) {
      const revoke = runtime.queries.find((q) =>
        q.text.startsWith(`UPDATE ${table} SET revoked_at`),
      );
      expect(revoke).toBeDefined();
      expect(revoke?.text).toContain('WHERE user_id = $1 AND revoked_at IS NULL');
      expect(revoke?.values[0]).toBe(USER_ID);
      expect((revoke?.values[1] as Date).getTime()).toBe(now);
    }
    expect(runtime.auditWithinTxEvents).toEqual([
      expect.objectContaining({
        action: 'privacy.deletion.request',
        targetType: 'user',
        actorId: USER_ID,
        targetId: USER_ID,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        metadata: { scope: 'profile_deletion' },
      }),
    ]);
    // All reads/writes and the audit share the one transaction after password verification.
    const writeTxs = new Set(
      runtime.queries
        .filter((q) => q.text.startsWith('UPDATE') || q.text.startsWith('SELECT id FROM users'))
        .map((q) => q.tx),
    );
    expect(writeTxs.size).toBe(1);
  });

  it('maps guard_user SE005 -> 409 DELETION_STATE_CONFLICT and SE004 -> 409 DELETION_GRACE_ENDED', async () => {
    for (const [sqlstate, code] of [
      ['SE005', 'DELETION_STATE_CONFLICT'],
      ['SE004', 'DELETION_GRACE_ENDED'],
    ] as const) {
      const runtime = new FakeIdentityRuntime(deletionHandler({ updateError: { code: sqlstate } }));
      runtime.verifyResult = true;
      const error = await expectSeerError(
        new ProfileDeletionService(runtime).requestDeletion(
          makeSessionContext(),
          VALID_BODY,
          requestMeta(),
        ),
      );
      expect(error).toMatchObject({ status: 409, code });
    }
  });
});

describe('ProfileDeletionController', () => {
  it('returns 202 and clears both cookies on success', async () => {
    const deletion: Deletion = {
      requestedAt: '2026-06-01T12:00:00.000Z',
      effectiveAt: '2026-07-01T12:00:00.000Z',
    };
    const service = {
      requestDeletion: async () => deletion,
    } as unknown as ProfileDeletionService;
    const controller = new ProfileDeletionController(service);
    const requestId = randomUUID();
    const req = {
      headers: {},
      requestId,
      auth: makeSessionContext(),
      socket: { remoteAddress: '203.0.113.7' },
    } as unknown as SessionHttpRequest;
    const res = {
      headersSent: false,
      setHeader: jest.fn(),
    } as unknown as ServerResponse;

    const result = await controller.requestDeletion(
      { password: STRONG_PASSWORD, confirm: 'DELETE MY ACCOUNT' },
      req,
      res,
    );
    expect(result).toEqual(deletion);
    const setHeader = res.setHeader as unknown as jest.Mock;
    expect(setHeader).toHaveBeenCalledWith('Set-Cookie', [
      '__Host-seer_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax',
      '__Host-seer_device=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax',
    ]);
  });
});
