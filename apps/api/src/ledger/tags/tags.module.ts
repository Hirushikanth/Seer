import { Module } from '@nestjs/common';
import { IdempotencyModule } from '../../idempotency/index.js';
import { UsageLimitsModule } from '../../usagelimits/usage-limits.module.js';
import { TagsController } from './tags.controller.js';
import { TagsService } from './tags.service.js';

@Module({
  imports: [IdempotencyModule, UsageLimitsModule],
  controllers: [TagsController],
  providers: [TagsService],
  exports: [TagsService],
})
export class TagsModule {}
