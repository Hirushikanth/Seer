import {
  CONTENT_SECURITY_POLICY,
  CSP_HEADER_ENFORCED,
  CSP_HEADER_REPORT_ONLY,
  PERMISSIONS_POLICY,
  buildSecurityHeaders,
  parseCspReportOnly,
} from './security-headers.js';

const EXPECTED_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self'; manifest-src 'self'";

describe('security headers', () => {
  it('uses the exact M1 checklist CSP string', () => {
    expect(CONTENT_SECURITY_POLICY).toBe(EXPECTED_CSP);
  });

  it('uses the Permissions-Policy value from the architecture document', () => {
    expect(PERMISSIONS_POLICY).toBe('camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  });

  it('builds the exact report-only header set by default', () => {
    const headers = buildSecurityHeaders({ cspReportOnly: true });
    expect(headers).toEqual({
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      'Content-Security-Policy-Report-Only': EXPECTED_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store',
    });
    expect(Object.keys(headers)).toHaveLength(8);
  });

  it('builds the exact enforced header set when report-only is off', () => {
    const headers = buildSecurityHeaders({ cspReportOnly: false });
    expect(headers[CSP_HEADER_ENFORCED]).toBe(EXPECTED_CSP);
    expect(headers[CSP_HEADER_REPORT_ONLY]).toBeUndefined();
    expect(Object.keys(headers)).toHaveLength(8);
  });

  it('parses CSP_REPORT_ONLY with report-only as the default and rejects typos', () => {
    expect(parseCspReportOnly(undefined)).toBe(true);
    expect(parseCspReportOnly('')).toBe(true);
    expect(parseCspReportOnly('true')).toBe(true);
    expect(parseCspReportOnly(' TRUE ')).toBe(true);
    expect(parseCspReportOnly('false')).toBe(false);
    expect(parseCspReportOnly('False')).toBe(false);
    expect(() => parseCspReportOnly('yes')).toThrow(/CSP_REPORT_ONLY/);
  });
});
