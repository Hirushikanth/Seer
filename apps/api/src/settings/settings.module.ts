import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/index.js';
import { IdempotencyModule } from '../idempotency/index.js';
import { UsageLimitsModule } from '../usagelimits/usage-limits.module.js';
import { SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';

@Module({
  imports: [DatabaseModule, IdempotencyModule, UsageLimitsModule],
  controllers: [SettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
