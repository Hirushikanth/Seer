import { DAY_MS, HOUR_MS, MINUTE_MS } from '../common/clock.js';

// Server-owned scope names and rule definitions for the contract section 6 rate-limit matrix
// (docs/planning/07-API-Contract.md section 6). Later milestones add their rows here; the endpoint
// layer never invents scope strings.
export const RATE_LIMIT_SCOPES = {
  SIGNUP_ADDRESS_HOUR: 'signup.address.hour',
  SIGNUP_ADDRESS_DAY: 'signup.address.day',
  SIGNIN_ADDRESS_MINUTE: 'signin.address.minute',
  SIGNIN_ADDRESS_HOUR: 'signin.address.hour',
  REAUTH_SESSION_15M: 'security.reauth.session.15m',
  PASSWORD_CHANGE_SESSION_15M: 'security.password.session.15m',
  RECOVERY_REGEN_SESSION_15M: 'security.recovery_regen.session.15m',
  SECURITY_CREDENTIAL_ADDRESS_HOUR: 'security.credential.address.hour',
  PRIVACY_CONTACT_ADDRESS_HOUR: 'privacy.contact.address.hour',
} as const;

export type RateLimitScope = (typeof RATE_LIMIT_SCOPES)[keyof typeof RATE_LIMIT_SCOPES];

export interface RateLimitRule {
  readonly scope: RateLimitScope | string;
  readonly limit: number;
  readonly windowMs: number;
  // When set, exceeding the limit sets blocked_until = now + blockMs; while blocked, requests are
  // rejected without incrementing any counter. When absent, requests are rejected until the
  // current window ends.
  readonly blockMs?: number | undefined;
}

const FIFTEEN_MINUTES = 15 * MINUTE_MS;

// Contract section 6 rows relevant to M1:
// - Sign-up: 5 per address per hour; 20 per address per day; 1-hour block.
// - Sign-in address: 30 per address per minute; 300 per address per hour; 1-hour block.
// - Reauthentication / password change / recovery-code regeneration: 5 per session per 15
//   minutes; 20 per address per hour; 1-hour block. The per-address bucket is shared across the
//   three operations (the contract lists them as one row) while the per-session bucket is per
//   operation.
// - Privacy contact form: 5 per address per hour (window only, no extra block column in the
//   matrix).
export const RATE_LIMIT_RULES = {
  SIGNUP_ADDRESS_HOUR: {
    scope: RATE_LIMIT_SCOPES.SIGNUP_ADDRESS_HOUR,
    limit: 5,
    windowMs: HOUR_MS,
    blockMs: HOUR_MS,
  },
  SIGNUP_ADDRESS_DAY: {
    scope: RATE_LIMIT_SCOPES.SIGNUP_ADDRESS_DAY,
    limit: 20,
    windowMs: DAY_MS,
    blockMs: HOUR_MS,
  },
  SIGNIN_ADDRESS_MINUTE: {
    scope: RATE_LIMIT_SCOPES.SIGNIN_ADDRESS_MINUTE,
    limit: 30,
    windowMs: MINUTE_MS,
    blockMs: HOUR_MS,
  },
  SIGNIN_ADDRESS_HOUR: {
    scope: RATE_LIMIT_SCOPES.SIGNIN_ADDRESS_HOUR,
    limit: 300,
    windowMs: HOUR_MS,
    blockMs: HOUR_MS,
  },
  REAUTH_SESSION_15M: {
    scope: RATE_LIMIT_SCOPES.REAUTH_SESSION_15M,
    limit: 5,
    windowMs: FIFTEEN_MINUTES,
    blockMs: HOUR_MS,
  },
  PASSWORD_CHANGE_SESSION_15M: {
    scope: RATE_LIMIT_SCOPES.PASSWORD_CHANGE_SESSION_15M,
    limit: 5,
    windowMs: FIFTEEN_MINUTES,
    blockMs: HOUR_MS,
  },
  RECOVERY_REGEN_SESSION_15M: {
    scope: RATE_LIMIT_SCOPES.RECOVERY_REGEN_SESSION_15M,
    limit: 5,
    windowMs: FIFTEEN_MINUTES,
    blockMs: HOUR_MS,
  },
  SECURITY_CREDENTIAL_ADDRESS_HOUR: {
    scope: RATE_LIMIT_SCOPES.SECURITY_CREDENTIAL_ADDRESS_HOUR,
    limit: 20,
    windowMs: HOUR_MS,
    blockMs: HOUR_MS,
  },
  PRIVACY_CONTACT_ADDRESS_HOUR: {
    scope: RATE_LIMIT_SCOPES.PRIVACY_CONTACT_ADDRESS_HOUR,
    limit: 5,
    windowMs: HOUR_MS,
  },
} as const satisfies Record<string, RateLimitRule>;
