import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module.js';
import { DatabaseModule } from '../../db/index.js';
import { IdempotencyModule } from '../../idempotency/index.js';
import { UsageLimitsModule } from '../../usagelimits/usage-limits.module.js';
import { EntryValidator } from './entry-validation.js';
import { LedgerDatabase } from './ledger-database.js';
import { PostingEngine } from './posting-engine.js';
import { TransactionsController } from './transactions.controller.js';
import { TransactionsService } from './transactions.service.js';

// Transactions lane module. Imports IdempotencyModule for @Idempotent (SessionGuard,
// IdempotencyGuard, IdempotencyInterceptor) and AuthModule for the exported AppConfig used to
// derive the keyed request address hash for audit rows. Phase 3 drafts can import this module
// and reuse EntryValidator + PostingEngine + loadTransactionDto from its exports.
@Module({
  imports: [DatabaseModule, IdempotencyModule, AuthModule, UsageLimitsModule],
  controllers: [TransactionsController],
  providers: [LedgerDatabase, EntryValidator, PostingEngine, TransactionsService],
  exports: [
    LedgerDatabase,
    EntryValidator,
    PostingEngine,
    TransactionsService,
  ],
})
export class TransactionsModule {}
