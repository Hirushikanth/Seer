import { DAY_MS, MINUTE_MS } from '../common/clock.js';

export const SESSION_IDLE_MS = 7 * DAY_MS;
export const SESSION_ABSOLUTE_MS = 30 * DAY_MS;
export const REAUTH_WINDOW_MS = 15 * MINUTE_MS;
// Trusted devices live for 90 days unused (07-API-Contract.md section 3 "Cookies").
export const DEVICE_TTL_MS = 90 * DAY_MS;
// Device-reset state machine (07-API-Contract.md section 3 "Trusted-device reset state machine"):
// effectiveAt = createdAt + 48 hours; expiresAt = effectiveAt + 7 days.
export const DEVICE_RESET_WAIT_MS = 48 * 60 * 60 * 1000;
export const DEVICE_RESET_WINDOW_MS = 7 * DAY_MS;
// Profile deletion grace period (07-API-Contract.md section 3 "Profile state during deletion").
export const DELETION_GRACE_MS = 30 * DAY_MS;
export const MAX_CANDIDATE_PASSWORD_CODE_POINTS = 256;
export const MAX_USERNAME_LENGTH = 32;
export const MAX_TIME_ZONE_LENGTH = 64;
export const LEGAL_VERSION_MAX_LENGTH = 32;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const IDENTITY_RUNTIME = Symbol('SEER_IDENTITY_RUNTIME');
