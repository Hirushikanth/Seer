import { Controller, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import type { SessionHttpRequest } from '../auth/http.js';
import type { SessionContext } from '../auth/auth.types.js';
import { SessionGuard } from '../auth/session.guard.js';
import { getResponseRequestId, type RequestWithContext } from '../common/index.js';
import { UsageLimitGuard } from '../usagelimits/usage-limit.guard.js';
import { DashboardService } from './dashboard.service.js';
import type { Dashboard, DashboardUser } from './dashboard.types.js';

function sessionAuth(req: { readonly auth?: unknown }): SessionContext {
  const auth = req.auth as SessionContext | undefined;
  if (auth === undefined) {
    throw new Error('SessionGuard did not attach an authentication context');
  }
  return auth;
}

function dashboardUser(
  req: SessionHttpRequest,
  res: ServerResponse,
): DashboardUser {
  const auth = sessionAuth(req);
  const requestId =
    (req as RequestWithContext).requestId ?? getResponseRequestId(res);
  return {
    userId: auth.user.id,
    timeZone: auth.user.timeZone,
    reportingCurrency: auth.user.reportingCurrency,
    requestId,
  };
}

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  @UseGuards(SessionGuard, UsageLimitGuard)
  get(
    @Query() query: unknown,
    @Req() req: SessionHttpRequest,
    @Res({ passthrough: true }) res: ServerResponse,
  ): Promise<Dashboard> {
    return this.dashboard.get(dashboardUser(req, res), query);
  }
}
