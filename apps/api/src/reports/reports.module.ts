import { Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../common/clock.js';
import { DatabaseModule } from '../db/index.js';
import { IdempotencyModule } from '../idempotency/module.js';
import { UsageLimitsModule } from '../usagelimits/usage-limits.module.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';

// Reports module (GET /api/v1/reports/income-expense, /categories, /balance-history). Imports
// IdempotencyModule for the exported SessionGuard and UsageLimitsModule for the read guard;
// ReportsService is exported for the dashboard module's aggregate Totals.
@Module({
  imports: [DatabaseModule, IdempotencyModule, UsageLimitsModule],
  controllers: [ReportsController],
  providers: [ReportsService, { provide: CLOCK, useValue: systemClock }],
  exports: [ReportsService],
})
export class ReportsModule {}
