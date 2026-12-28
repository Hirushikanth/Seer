import { Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../common/clock.js';
import { DatabaseModule } from '../db/index.js';
import { IdempotencyModule } from '../idempotency/module.js';
import { AccountsModule } from '../ledger/accounts/accounts.module.js';
import { BudgetsModule } from '../ledger/budgets/budgets.module.js';
import { TransactionsModule } from '../ledger/transactions/transactions.module.js';
import { UsageLimitsModule } from '../usagelimits/usage-limits.module.js';
import { ReportsModule } from '../reports/reports.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

// Dashboard module (GET /api/v1/dashboard): composes AccountsService, BudgetsService,
// TransactionsService and ReportsService. IdempotencyModule exports the SessionGuard used by
// the read guard chain (same pattern as the other ledger feature modules).
@Module({
  imports: [
    DatabaseModule,
    IdempotencyModule,
    UsageLimitsModule,
    AccountsModule,
    BudgetsModule,
    TransactionsModule,
    ReportsModule,
  ],
  controllers: [DashboardController],
  providers: [DashboardService, { provide: CLOCK, useValue: systemClock }],
  exports: [DashboardService],
})
export class DashboardModule {}
