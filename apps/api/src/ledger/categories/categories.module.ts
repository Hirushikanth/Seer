import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../db/index.js';
import { IdempotencyModule } from '../../idempotency/index.js';
import { UsageLimitsModule } from '../../usagelimits/usage-limits.module.js';
import { CategoriesController } from './categories.controller.js';
import { CategoriesService } from './categories.service.js';

@Module({
  imports: [DatabaseModule, IdempotencyModule, UsageLimitsModule],
  controllers: [CategoriesController],
  providers: [CategoriesService],
  exports: [CategoriesService],
})
export class CategoriesModule {}
