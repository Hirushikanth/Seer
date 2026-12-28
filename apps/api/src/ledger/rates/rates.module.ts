import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { CLOCK, systemClock } from '../../common/clock.js';
import { DatabaseModule } from '../../db/index.js';
import { IdempotencyModule } from '../../idempotency/module.js';
import { UsageLimitsModule } from '../../usagelimits/usage-limits.module.js';
import { ManualRateLimitService } from './manual-rate-limit.js';
import { RatesController } from './rates.controller.js';
import { RatesDatabase } from './rates.database.js';
import { RatesService } from './rates.service.js';

// Manual exchange-rate lane module (GET /rates, GET/POST /rates/manual, DELETE
// /rates/manual/{id}). AuthModule provides AppConfig (rate-limit HMAC key); IdempotencyModule
// provides SessionGuard, the @Idempotent enhancers and the in-transaction idempotency recorder.
// Wired into AppModule by a later phase.
@Module({
  imports: [DatabaseModule, AuthModule, IdempotencyModule, UsageLimitsModule],
  controllers: [RatesController],
  providers: [
    RatesDatabase,
    ManualRateLimitService,
    RatesService,
    { provide: CLOCK, useValue: systemClock },
  ],
  exports: [RatesService, RatesDatabase],
})
export class RatesModule {}
