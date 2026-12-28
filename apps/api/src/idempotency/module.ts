import { Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../common/clock.js';
import { DatabaseConnection } from '../auth/database-connection.js';
import { IDENTITY_RUNTIME } from '../auth/auth.constants.js';
import { DefaultIdentityRuntime } from '../auth/identity-runtime.js';
import { SessionGuard } from '../auth/session.guard.js';
import { SessionService } from '../auth/session.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../db/index.js';
import { IdempotencyGuard } from './guard.js';
import { IdempotencyInterceptor } from './interceptor.js';
import { IdempotencyService } from './service.js';

// Ledger/controller modules that use @Idempotent() import this module. It exports the enhancers
// referenced by the decorator plus the session guard wiring they depend on (SessionGuard and
// SessionService are not exported by M1 AuthModule, which is read-only for this phase).
@Module({
  imports: [DatabaseModule, AuthModule],
  providers: [
    DatabaseConnection,
    { provide: CLOCK, useValue: systemClock },
    { provide: IDENTITY_RUNTIME, useClass: DefaultIdentityRuntime },
    SessionService,
    SessionGuard,
    IdempotencyService,
    IdempotencyGuard,
    IdempotencyInterceptor,
  ],
  exports: [
    IdempotencyService,
    IdempotencyGuard,
    IdempotencyInterceptor,
    SessionService,
    SessionGuard,
  ],
})
export class IdempotencyModule {}
