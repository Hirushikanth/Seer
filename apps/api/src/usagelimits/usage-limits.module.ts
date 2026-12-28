import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { CLOCK, systemClock } from '../common/clock.js';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../db/index.js';
import { UsageLimitGuard } from './usage-limit.guard.js';
import { UsageLimitInterceptor } from './usage-limit.interceptor.js';
import { UsageLimitService } from './usage-limit.service.js';

// Per-user authenticated read/write limits (docs/planning/07-API-Contract.md section 6).
// Imported by AppModule and the ledger feature modules so @UseGuards(UsageLimitGuard) resolves;
// the global interceptor covers authenticated routes that do not attach the guard explicitly.
@Module({
  imports: [DatabaseModule, AuthModule],
  providers: [
    UsageLimitService,
    UsageLimitGuard,
    { provide: CLOCK, useValue: systemClock },
    { provide: APP_INTERCEPTOR, useClass: UsageLimitInterceptor },
  ],
  exports: [UsageLimitService, UsageLimitGuard],
})
export class UsageLimitsModule {}
