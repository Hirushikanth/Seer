import {
  COOKIE_EXPIRED_DATE,
  DEVICE_COOKIE_MAX_AGE_SECONDS,
  DEVICE_COOKIE_NAME,
  SESSION_COOKIE_MAX_AGE_SECONDS,
  SESSION_COOKIE_NAME,
  clearDeviceCookie,
  clearSessionCookie,
  serializeDeviceCookie,
  serializeSessionCookie,
} from './cookies.js';

describe('cookie serialization', () => {
  it('serializes the session cookie with exact attributes', () => {
    expect(SESSION_COOKIE_NAME).toBe('__Host-seer_session');
    expect(SESSION_COOKIE_MAX_AGE_SECONDS).toBe(604800);
    expect(serializeSessionCookie('tok_123-ABC')).toBe(
      '__Host-seer_session=tok_123-ABC; Max-Age=604800; Path=/; Secure; HttpOnly; SameSite=Lax',
    );
  });

  it('serializes the device cookie with exact attributes', () => {
    expect(DEVICE_COOKIE_NAME).toBe('__Host-seer_device');
    expect(DEVICE_COOKIE_MAX_AGE_SECONDS).toBe(7776000);
    expect(serializeDeviceCookie('dev_456-xyz')).toBe(
      '__Host-seer_device=dev_456-xyz; Max-Age=7776000; Path=/; Secure; HttpOnly; SameSite=Lax',
    );
  });

  it('supports a custom max age', () => {
    expect(serializeSessionCookie('a', 60)).toBe(
      '__Host-seer_session=a; Max-Age=60; Path=/; Secure; HttpOnly; SameSite=Lax',
    );
  });

  it('never includes a Domain attribute and always carries the __Host- attributes', () => {
    for (const cookie of [
      serializeSessionCookie('token'),
      serializeDeviceCookie('token'),
      clearSessionCookie(),
      clearDeviceCookie(),
    ]) {
      expect(cookie).not.toMatch(/Domain=/i);
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Path=/');
      expect(cookie).toMatch(/^__Host-seer_(session|device)=/);
    }
  });

  it('clears cookies with an expired date and Max-Age=0', () => {
    expect(COOKIE_EXPIRED_DATE).toBe('Thu, 01 Jan 1970 00:00:00 GMT');
    expect(clearSessionCookie()).toBe(
      '__Host-seer_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax',
    );
    expect(clearDeviceCookie()).toBe(
      '__Host-seer_device=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax',
    );
  });

  it('rejects unsafe cookie values', () => {
    expect(() => serializeSessionCookie('abc; Domain=evil.example')).toThrow();
    expect(() => serializeSessionCookie('abc\r\nX-Evil: 1')).toThrow();
    expect(() => serializeSessionCookie('')).not.toThrow();
  });
});
