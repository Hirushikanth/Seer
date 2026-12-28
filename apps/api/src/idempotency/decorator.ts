import {
  SetMetadata,
  UseGuards,
  UseInterceptors,
  applyDecorators,
} from '@nestjs/common';
import { SessionGuard } from '../auth/session.guard.js';
import { IdempotencyGuard } from './guard.js';
import { IdempotencyInterceptor } from './interceptor.js';
import { IDEMPOTENT_SCOPE_METADATA } from './metadata.js';
import type { IdempotencyScope } from './scopes.js';

// Marks a session-authenticated controller route as one of the 28 idempotent operations.
// Applies, in order: SessionGuard (cookie/CSRF; attaches req.auth), IdempotencyGuard (key check
// and replay before any work) and IdempotencyInterceptor (canonical response serialization,
// 4xx failure recording and post-failure resolution). Import IdempotencyModule in the controller's
// module so these enhancers resolve.
export function Idempotent(scope: IdempotencyScope): MethodDecorator {
  return applyDecorators(
    SetMetadata(IDEMPOTENT_SCOPE_METADATA, scope),
    UseGuards(SessionGuard, IdempotencyGuard),
    UseInterceptors(IdempotencyInterceptor),
  ) as MethodDecorator;
}
