import type { INestApplication } from '@nestjs/common';
import { SeerExceptionFilter } from './errors/exception.filter.js';
import {
  createJsonBodyMiddleware,
  createOriginGuardMiddleware,
  createSecurityHeadersMiddleware,
  normalizeAppOrigin,
} from './middleware.js';
import { createRequestContextMiddleware } from './request-context.js';
import { parseCspReportOnly } from './security-headers.js';

export interface PlatformKernelOptions {
  readonly appOrigin: string;
  // Defaults to CSP_REPORT_ONLY from the environment (true when unset).
  readonly cspReportOnly?: boolean | undefined;
}

// One-call wiring for the API host: call after creating the Nest application and before
// app.init()/listen() so the request ID, headers, Origin check and body limit run before the
// router (and before Nest's default body parser). Later application modules add controllers and
// providers; this kernel layer stays global.
export function installPlatformKernel(app: INestApplication, options: PlatformKernelOptions): void {
  const appOrigin = normalizeAppOrigin(options.appOrigin);
  const cspReportOnly = options.cspReportOnly ?? parseCspReportOnly(process.env['CSP_REPORT_ONLY']);
  app.use(createRequestContextMiddleware());
  app.use(createSecurityHeadersMiddleware({ cspReportOnly }));
  app.use(createOriginGuardMiddleware(appOrigin));
  app.use(createJsonBodyMiddleware());
  app.useGlobalFilters(new SeerExceptionFilter());
}
