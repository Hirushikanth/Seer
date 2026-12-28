// Cookie serialization helpers for the two browser cookies defined in
// docs/planning/07-API-Contract.md section 3 ("Cookies"): both are __Host- cookies with
// Secure; HttpOnly; SameSite=Lax; Path=/ and no Domain attribute. Clearing sends an expired date.
// Decisions not fixed by the contract are recorded here:
// - Max-Age mirrors the server-side lifetimes: session cookie 7 days (idle expiry), device cookie
//   90 days (unused expiry).
// - The expired date is the RFC 6265 epoch form Thu, 01 Jan 1970 00:00:00 GMT plus Max-Age=0.
export const SESSION_COOKIE_NAME = '__Host-seer_session';
export const DEVICE_COOKIE_NAME = '__Host-seer_device';
export const SESSION_COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;
export const COOKIE_EXPIRED_DATE = 'Thu, 01 Jan 1970 00:00:00 GMT';

const SAFE_COOKIE_VALUE = /^[A-Za-z0-9._~-]*$/;

function assertSafeCookieValue(name: string, value: string): void {
  if (!SAFE_COOKIE_VALUE.test(value)) {
    throw new Error(`Refusing to serialize unsafe value for cookie ${name}`);
  }
}

function serializeCookie(name: string, value: string, maxAgeSeconds: number): string {
  assertSafeCookieValue(name, value);
  return `${name}=${value}; Max-Age=${String(maxAgeSeconds)}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

function clearCookie(name: string): string {
  return `${name}=; Max-Age=0; Path=/; Expires=${COOKIE_EXPIRED_DATE}; Secure; HttpOnly; SameSite=Lax`;
}

export function serializeSessionCookie(
  token: string,
  maxAgeSeconds: number = SESSION_COOKIE_MAX_AGE_SECONDS,
): string {
  return serializeCookie(SESSION_COOKIE_NAME, token, maxAgeSeconds);
}

export function serializeDeviceCookie(
  token: string,
  maxAgeSeconds: number = DEVICE_COOKIE_MAX_AGE_SECONDS,
): string {
  return serializeCookie(DEVICE_COOKIE_NAME, token, maxAgeSeconds);
}

export function clearSessionCookie(): string {
  return clearCookie(SESSION_COOKIE_NAME);
}

export function clearDeviceCookie(): string {
  return clearCookie(DEVICE_COOKIE_NAME);
}
