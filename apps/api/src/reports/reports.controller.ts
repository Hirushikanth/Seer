import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { SessionHttpRequest } from '../auth/http.js';
import type { SessionContext } from '../auth/auth.types.js';
import { SessionGuard } from '../auth/session.guard.js';
import { UsageLimitGuard } from '../usagelimits/usage-limit.guard.js';
import { ReportsService } from './reports.service.js';
import type {
  BalanceReport,
  CategoryReport,
  IncomeExpenseReport,
  ReportUser,
} from './reports.types.js';

function sessionAuth(req: { readonly auth?: unknown }): SessionContext {
  const auth = req.auth as SessionContext | undefined;
  if (auth === undefined) {
    throw new Error('SessionGuard did not attach an authentication context');
  }
  return auth;
}

function reportUser(req: { readonly auth?: unknown }): ReportUser {
  const auth = sessionAuth(req);
  return {
    userId: auth.user.id,
    timeZone: auth.user.timeZone,
    reportingCurrency: auth.user.reportingCurrency,
  };
}

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('income-expense')
  @UseGuards(SessionGuard, UsageLimitGuard)
  incomeExpense(
    @Query() query: unknown,
    @Req() req: SessionHttpRequest,
  ): Promise<IncomeExpenseReport> {
    return this.reports.incomeExpense(reportUser(req), query);
  }

  @Get('categories')
  @UseGuards(SessionGuard, UsageLimitGuard)
  categories(
    @Query() query: unknown,
    @Req() req: SessionHttpRequest,
  ): Promise<CategoryReport> {
    return this.reports.categories(reportUser(req), query);
  }

  @Get('balance-history')
  @UseGuards(SessionGuard, UsageLimitGuard)
  balanceHistory(
    @Query() query: unknown,
    @Req() req: SessionHttpRequest,
  ): Promise<BalanceReport> {
    return this.reports.balanceHistory(reportUser(req), query);
  }
}
