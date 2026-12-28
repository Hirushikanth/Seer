import { DAY_MS, MINUTE_MS } from '../common/clock.js';

export const SESSION_IDLE_MS = 7 * DAY_MS;
export const SESSION_ABSOLUTE_MS = 30 * DAY_MS;
export const REAUTH_WINDOW_MS = 15 * MINUTE_MS;
export const MAX_CANDIDATE_PASSWORD_CODE_POINTS = 256;
export const MAX_USERNAME_LENGTH = 32;
export const MAX_TIME_ZONE_LENGTH = 64;
export const LEGAL_VERSION_MAX_LENGTH = 32;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const IDENTITY_RUNTIME = Symbol('SEER_IDENTITY_RUNTIME');
