import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, currentMonth, localToday, type Clock } from '../common/index.js';
import { AccountsService } from '../ledger/accounts/accounts.service.js';
import { BudgetsService } from '../ledger/budgets/budgets.service.js';
import { TransactionsService } from '../ledger/transactions/transactions.service.js';
import { ReportsService } from '../reports/reports.service.js';
import { lastDayOfMonth } from '../reports/reports.validation.js';
import type { ReportUser } from '../reports/reports.types.js';
import {
  RECENT_TRANSACTION_COUNT,
  type Dashboard,
  type DashboardUser,
} from './dashboard.types.js';
import { parseDashboardQuery } from './dashboard.validation.js';

// GET /dashboard composes the existing accounts listing (with reportingValue), budgets for the
// month (with limitConversion/ratesUsed), recent posted transactions and the reporting engine's
// aggregate Totals. Each composed query keeps its own app_user transaction; nothing is cached.
@Injectable()
export class DashboardService {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly accounts: AccountsService,
    private readonly budgets: BudgetsService,
    private readonly transactions: TransactionsService,
    private readonly reports: ReportsService,
  ) {}

  async get(user: DashboardUser, query: unknown): Promise<Dashboard> {
    const parsed = parseDashboardQuery(query);
    const now = this.clock();
    const month = parsed.month ?? currentMonth(user.timeZone, now);
    const today = localToday(user.timeZone, now);
    const reportUser: ReportUser = {
      userId: user.userId,
      timeZone: user.timeZone,
      reportingCurrency: user.reportingCurrency,
    };

    const accountList = await this.accounts.list(
      {
        userId: user.userId,
        timeZone: user.timeZone,
        reportingCurrency: user.reportingCurrency,
        requestId: user.requestId,
      },
      {},
    );
    const budgetList = await this.budgets.list(reportUser, { month });
    const recentList = await this.transactions.list(user.userId, user.timeZone, {
      limit: String(RECENT_TRANSACTION_COUNT),
    });
    const totals = await this.reports.dashboardTotals(reportUser, {
      from: month,
      to: lastDayOfMonth(month),
      asOf: today,
    });

    return {
      accounts: [...accountList.items],
      netWorth: totals.netWorth,
      exchangeDifference: totals.exchangeDifference,
      income: totals.income,
      expenses: totals.expenses,
      netCashFlow: totals.netCashFlow,
      spendingByCategory: totals.spendingByCategory,
      recent: recentList.items,
      budgets: budgetList.items,
      ratesUsed: totals.ratesUsed,
    };
  }
}
