import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The API dev server port comes from apps/api/src/config/api-config.ts (PORT env, default 3000)
// and its global prefix is /api/v1 (apps/api/src/main.ts). The browser always calls the
// same-origin /api/v1 path; Vite proxies it to the local API so no CORS is needed.
const API_TARGET = process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3000';

// Identical to apps/api/src/common/security-headers.ts CONTENT_SECURITY_POLICY
// (docs/planning/03-System-Architecture.md section 7.2). No inline scripts/styles, no eval,
// no third-party fonts or analytics. The HTML host serves the same policy; "self" covers the
// built module bundle and the single stylesheet that Vite emits.
const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; worker-src 'self'; manifest-src 'self'";

// Mirror of apps/api/src/common/security-headers.ts parseCspReportOnly. Report-only first
// (M1 decision 11, architecture section 7.2): violations surface in the browser console without
// breaking the page, and enforcement is switched on with WEB_CSP_REPORT_ONLY=false.
function parseCspReportOnly(raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === '') return true;
  const value = raw.trim().toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`WEB_CSP_REPORT_ONLY must be "true" or "false" (got "${raw}")`);
}

const cspReportOnly = parseCspReportOnly(process.env.WEB_CSP_REPORT_ONLY);

// Browser policy headers for dev and preview. HSTS and Cache-Control: no-store are omitted
// here: preview is plain HTTP on localhost (HSTS is ignored over HTTP and belongs to the TLS
// host) and static assets must stay cacheable. The production host is responsible for both.
const browserPolicyHeaders: Record<string, string> = {
  [cspReportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy']:
    CONTENT_SECURITY_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    headers: browserPolicyHeaders,
    proxy: {
      // Same-origin API calls in development; production serves web and API from one origin.
      '/api/v1': {
        target: API_TARGET,
      },
    },
  },
  preview: {
    port: 4173,
    headers: browserPolicyHeaders,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
});
