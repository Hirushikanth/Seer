import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CLOCK, systemClock } from '../common/clock.js';
import { DatabaseModule } from '../db/index.js';
import { IdempotencyModule } from '../idempotency/index.js';
import { ExportController } from './export.controller.js';
import { ExportRateLimitService } from './export.rate-limit.js';
import { ExportService } from './export.service.js';

// Self-service data export lane (POST /profile/export). AuthModule provides the lazy AppConfig
// (rate-limit HMAC key); IdempotencyModule exports SessionGuard (session resolution + CSRF +
// suspended-profile handling), matching the other authenticated feature modules.
@Module({
  imports: [DatabaseModule, AuthModule, IdempotencyModule],
  controllers: [ExportController],
  providers: [
    ExportService,
    ExportRateLimitService,
    { provide: CLOCK, useValue: systemClock },
  ],
})
export class ExportModule {}
