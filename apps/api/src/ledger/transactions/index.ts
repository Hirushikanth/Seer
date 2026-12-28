// Public surface of the ledger transactions lane for wiring and Phase 3 reuse.
export { TransactionsModule } from './transactions.module.js';
export { TransactionsController } from './transactions.controller.js';
export { TransactionsService } from './transactions.service.js';
export { LedgerDatabase } from './ledger-database.js';
export { PostingEngine, type PostedTransactionResult } from './posting-engine.js';
export {
  EntryValidator,
  parseEntryInput,
  parseCorrectionRequest,
  type ValidateEntryOptions,
} from './entry-validation.js';
export {
  computeAccountWarnings,
  loadTransactionDto,
} from './transaction-dto.js';
export type {
  AccountType,
  CorrectionRefDto,
  CorrectionResultDto,
  CorrectionRole,
  EntryType,
  FxDto,
  LedgerRequestMeta,
  ParsedCategoryLine,
  ParsedCorrectionRequest,
  ParsedEntryInput,
  PostingDto,
  PostingTarget,
  SystemCode,
  TransactionDto,
  TxnType,
  ValidatedPostingInput,
  ValidatedPostingLine,
  WarningCode,
} from './transactions.types.js';
