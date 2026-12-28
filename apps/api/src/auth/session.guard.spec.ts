import { jest } from '@jest/globals';
import type { ExecutionContext } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { SeerError } from '../common/errors/index.js';
import { makeSessionContext } from '../../test/unit/identity-fakes.js';
import type { DeviceContext, IdentityRuntime, SessionContext } from './auth.types.js';
import { REAUTH_WINDOW_MS } from './auth.constants.js';
import { DeviceAuthGuard, ReauthGuard, SessionGuard } from './session.guard.js';
import type { DeviceResetService } from './device-reset.service.js';
import type { SessionService } from './session.service.js';
import type { SessionHttpRequest } from './http.js';

function contextFor(req: Partial<SessionHttpRequest>): ExecutionContext {
  const request = {
    method: 'POST',
    headers: {},
    socket: { remoteAddress: '203.0.113.7' },
    ...req,
  } as SessionHttpRequest;
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function fakeSessionService(context: SessionContext | Error): SessionService {
  return {
    resolveSession: async () => {
      if (context instanceof Error) throw context;
      return context;
    },
  } as unknown as SessionService;
}

describe('SessionGuard', () => {
  it('rejects a missing or invalid session from resolution', async () => {
    const guard = new SessionGuard(
      fakeSessionService(SeerError.fromCode('UNAUTHENTICATED')),
    );
    await expect(guard.canActivate(contextFor({ method: 'GET' }))).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
  });

  it('allows safe methods with a valid session and no CSRF header', async () => {
    const auth = makeSessionContext();
    const guard = new SessionGuard(fakeSessionService(auth));
    const req: Partial<SessionHttpRequest> = { method: 'GET' };
    const context = contextFor(req);
    const request = context.switchToHttp().getRequest<SessionHttpRequest>();

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.auth).toBe(auth);
  });

  it('requires a matching X-CSRF-Token on unsafe methods', async () => {
    const auth = makeSessionContext();
    const guard = new SessionGuard(fakeSessionService(auth));

    await expect(
      guard.canActivate(contextFor({ method: 'POST', headers: {} })),
    ).rejects.toMatchObject({ status: 403, code: 'CSRF_INVALID' });

    await expect(
      guard.canActivate(
        contextFor({ method: 'DELETE', headers: { 'x-csrf-token': 'wrong-token' } }),
      ),
    ).rejects.toMatchObject({ status: 403, code: 'CSRF_INVALID' });

    const context = contextFor({
      method: 'DELETE',
      headers: { 'x-csrf-token': auth.csrfToken },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(context.switchToHttp().getRequest<SessionHttpRequest>().auth).toBe(auth);
  });
});

describe('ReauthGuard', () => {
  const base = Date.UTC(2026, 5, 1, 12, 0, 0);

  function guardNow(nowMs: number): ReauthGuard {
    const runtime = { now: () => nowMs } as unknown as IdentityRuntime;
    return new ReauthGuard(runtime);
  }

  it('requires an authenticated session context', () => {
    expect(() => guardNow(base).canActivate(contextFor({}))).toThrow(SeerError);
  });

  it('enforces the 15-minute reauthentication window with the injected clock', () => {
    const context = makeSessionContext({
      session: { reauthenticatedAt: new Date(base) } as SessionContext['session'],
    });

    expect(() => guardNow(base).canActivate(contextFor({ auth: context }))).not.toThrow();
    expect(() =>
      guardNow(base + REAUTH_WINDOW_MS - 1).canActivate(contextFor({ auth: context })),
    ).not.toThrow();
    expect(() =>
      guardNow(base + REAUTH_WINDOW_MS).canActivate(contextFor({ auth: context })),
    ).toThrow(SeerError);
    try {
      guardNow(base + REAUTH_WINDOW_MS).canActivate(contextFor({ auth: context }));
    } catch (error) {
      expect(error).toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    }

    const noReauth = makeSessionContext({
      session: { reauthenticatedAt: null } as SessionContext['session'],
    });
    try {
      guardNow(base).canActivate(contextFor({ auth: noReauth }));
      throw new Error('expected REAUTH_REQUIRED');
    } catch (error) {
      expect(error).toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    }
  });

  it('rejects a missing auth context with 401', () => {
    try {
      guardNow(base).canActivate(contextFor({}));
      throw new Error('expected UNAUTHENTICATED');
    } catch (error) {
      expect(error).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    }
  });
});

describe('DeviceAuthGuard', () => {
  function deviceContextFor(
    req: Partial<SessionHttpRequest>,
  ): { context: ExecutionContext; setHeader: jest.Mock; request: SessionHttpRequest } {
    const request = {
      method: 'GET',
      headers: {},
      socket: { remoteAddress: '203.0.113.7' },
      ...req,
    } as SessionHttpRequest;
    const setHeader = jest.fn();
    const response = { headersSent: false, setHeader } as unknown as ServerResponse;
    const context = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => response,
      }),
    } as unknown as ExecutionContext;
    return { context, setHeader, request };
  }

  function fakeDevices(
    resolve: (token: string | undefined) => Promise<DeviceContext>,
  ): DeviceResetService {
    return { resolveDevice: resolve } as unknown as DeviceResetService;
  }

  it('attaches the resolved device and reissues the 90-day cookie on success', async () => {
    const deviceContext = {
      device: { id: 'device-id' },
      rawToken: 'raw-device-token',
    } as DeviceContext;
    const handler = jest.fn(async () => deviceContext);
    const guard = new DeviceAuthGuard(fakeDevices(handler));
    const { context, setHeader, request } = deviceContextFor({
      method: 'POST',
      headers: { cookie: 'other=1; __Host-seer_device=raw-device-token; x=2' },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(handler).toHaveBeenCalledWith('raw-device-token');
    expect(request.deviceAuth).toBe(deviceContext);
    expect(setHeader).toHaveBeenCalledWith(
      'Set-Cookie',
      '__Host-seer_device=raw-device-token; Max-Age=7776000; Path=/; Secure; HttpOnly; SameSite=Lax',
    );
  });

  it('rejects a missing or invalid device cookie with 401 and clears __Host-seer_device', async () => {
    for (const token of [undefined, 'bad-token']) {
      const guard = new DeviceAuthGuard(
        fakeDevices(async () => {
          throw SeerError.fromCode('UNAUTHENTICATED');
        }),
      );
      const headers = token === undefined ? {} : { cookie: `__Host-seer_device=${token}` };
      const { context, setHeader } = deviceContextFor({ method: 'GET', headers });
      await expect(guard.canActivate(context)).rejects.toMatchObject({
        status: 401,
        code: 'UNAUTHENTICATED',
      });
      expect(setHeader).toHaveBeenCalledWith(
        'Set-Cookie',
        '__Host-seer_device=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax',
      );
    }
  });

  it('does not require a CSRF token on unsafe device requests', async () => {
    const deviceContext = {
      device: { id: 'device-id' },
      rawToken: 'raw-device-token',
    } as DeviceContext;
    const guard = new DeviceAuthGuard(fakeDevices(async () => deviceContext));
    const { context, request } = deviceContextFor({
      method: 'POST',
      headers: { cookie: '__Host-seer_device=raw-device-token' },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.deviceAuth).toBe(deviceContext);
  });
});
