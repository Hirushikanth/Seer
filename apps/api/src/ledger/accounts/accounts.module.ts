import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../db/index.js';
import { IdempotencyModule } from '../../idempotency/index.js';
import { UsageLimitsModule } from '../../usagelimits/usage-limits.module.js';
import { AccountsController } from './accounts.controller.js';
import { AccountsService } from './accounts.service.js';

@Module({
  imports: [DatabaseModule, IdempotencyModule, UsageLimitsModule],
  controllers: [AccountsController],
  providers: [AccountsService],
  exports: [AccountsService],
})
export class AccountsModule {}
