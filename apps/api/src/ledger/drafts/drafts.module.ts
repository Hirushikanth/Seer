import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { IdempotencyModule } from '../../idempotency/index.js';
import { UsageLimitsModule } from '../../usagelimits/usage-limits.module.js';
import { TransactionsModule } from '../transactions/transactions.module.js';
import { DraftsController } from './drafts.controller.js';
import { DraftsService } from './drafts.service.js';

// Drafts lane module (GET/POST /transaction-drafts, GET/PUT/DELETE
// /transaction-drafts/{id}, POST /transaction-drafts/{id}/post). Reuses the transactions lane's
// exported validator/engine/ledger database so a draft post runs the same posting path.
@Module({
  imports: [AuthModule, IdempotencyModule, TransactionsModule, UsageLimitsModule],
  controllers: [DraftsController],
  providers: [DraftsService],
  exports: [DraftsService],
})
export class DraftsModule {}
