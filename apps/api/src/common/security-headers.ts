// Browser policy headers for every API response
// (docs/planning/03-System-Architecture.md section 7.2; docs/planning/06-Implementation-Plan.md M1).
// The CSP string is the exact M1 checklist string. It is sent report-only first, controlled by
// CSP_REPORT_ONLY (default true). There is no CSP report endpoint yet (the web app arrives in M3),
// so no report-uri/report-to directive is appended and violations only surface in the browser
// console while report-only mode is active. Set CSP_REPORT_ONLY=false to enforce.
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self'; manifest-src 'self'";

export const STRICT_TRANSPORT_SECURITY = 'max-age=31536000; includeSubDomains';
export const X_CONTENT_TYPE_OPTIONS = 'nosniff';
export const REFERRER_POLICY = 'no-referrer';
// Value specified in docs/planning/03-System-Architecture.md section 7.2.
export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';
export const CROSS_ORIGIN_OPENER_POLICY = 'same-origin';
export const CROSS_ORIGIN_RESOURCE_POLICY = 'same-origin';
export const CACHE_CONTROL_NO_STORE = 'no-store';

export const CSP_HEADER_ENFORCED = 'Content-Security-Policy';
export const CSP_HEADER_REPORT_ONLY = 'Content-Security-Policy-Report-Only';

export interface SecurityHeaderOptions {
  readonly cspReportOnly: boolean;
}

// Parses CSP_REPORT_ONLY. Absent or empty means true (report-only first). Only explicit true/false
// values are accepted so a typo fails loudly instead of silently enforcing or relaxing the policy.
export function parseCspReportOnly(raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === '') return true;
  const value = raw.trim().toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`CSP_REPORT_ONLY must be "true" or "false" (got "${raw}")`);
}

// Returns the full response header set; tests assert exactness against the security checklist.
export function buildSecurityHeaders(options: SecurityHeaderOptions): Readonly<Record<string, string>> {
  const cspHeader = options.cspReportOnly ? CSP_HEADER_REPORT_ONLY : CSP_HEADER_ENFORCED;
  return {
    'Strict-Transport-Security': STRICT_TRANSPORT_SECURITY,
    [cspHeader]: CONTENT_SECURITY_POLICY,
    'X-Content-Type-Options': X_CONTENT_TYPE_OPTIONS,
    'Referrer-Policy': REFERRER_POLICY,
    'Permissions-Policy': PERMISSIONS_POLICY,
    'Cross-Origin-Opener-Policy': CROSS_ORIGIN_OPENER_POLICY,
    'Cross-Origin-Resource-Policy': CROSS_ORIGIN_RESOURCE_POLICY,
    'Cache-Control': CACHE_CONTROL_NO_STORE,
  };
}
