import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { CLOCK, systemClock } from '../../common/clock.js';
import { DatabaseModule } from '../../db/index.js';
import { IdempotencyModule } from '../../idempotency/module.js';
import { UsageLimitsModule } from '../../usagelimits/usage-limits.module.js';
import { RatesModule } from '../rates/rates.module.js';
import { BudgetsController } from './budgets.controller.js';
import { BudgetsService } from './budgets.service.js';

// Budgets lane module (GET/POST/PATCH/DELETE /api/v1/budgets). Imports AuthModule for the
// exported AppConfig/session wiring and IdempotencyModule for SessionGuard, the @Idempotent
// enhancers and the in-transaction idempotency recorder. RatesModule supplies the shared
// rate-lookup helper used for FX-8 `limitConversion` labels (M5). Wired into AppModule by a
// later phase.
@Module({
  imports: [DatabaseModule, AuthModule, IdempotencyModule, UsageLimitsModule, RatesModule],
  controllers: [BudgetsController],
  providers: [BudgetsService, { provide: CLOCK, useValue: systemClock }],
  exports: [BudgetsService],
})
export class BudgetsModule {}
