import {
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { SESSION_COOKIE_NAME, isUnsafeMethod } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import { csrfTokensEqual } from '../crypto/index.js';
import { IDENTITY_RUNTIME, REAUTH_WINDOW_MS } from './auth.constants.js';
import type { IdentityRuntime } from './auth.types.js';
import { parseCookie, type SessionHttpRequest } from './http.js';
import { SessionService } from './session.service.js';

function firstHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

// Session Guard: resolves the __Host-seer_session cookie under app_auth with lazy expiry,
// updates last_seen_at/expires_at, attaches the session + raw token + user to the request, and
// for every unsafe method requires X-CSRF-Token to match the CSRF token derived from the raw
// session token (constant-time).
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<SessionHttpRequest>();
    const rawToken = parseCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    const auth = await this.sessions.resolveSession(rawToken);
    req.auth = auth;

    if (isUnsafeMethod(req.method)) {
      const presented = firstHeader(req.headers['x-csrf-token']);
      if (presented === undefined || !csrfTokensEqual(auth.csrfToken, presented)) {
        throw SeerError.fromCode('CSRF_INVALID');
      }
    }
    return true;
  }
}

@Injectable()
export class ReauthGuard implements CanActivate {
  constructor(@Inject(IDENTITY_RUNTIME) private readonly runtime: IdentityRuntime) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<SessionHttpRequest>();
    const auth = req.auth;
    if (auth === undefined) throw SeerError.fromCode('UNAUTHENTICATED');
    const reauthenticatedAt = auth.session.reauthenticatedAt;
    if (
      reauthenticatedAt === null ||
      reauthenticatedAt.getTime() + REAUTH_WINDOW_MS <= this.runtime.now()
    ) {
      throw SeerError.fromCode('REAUTH_REQUIRED');
    }
    return true;
  }
}
