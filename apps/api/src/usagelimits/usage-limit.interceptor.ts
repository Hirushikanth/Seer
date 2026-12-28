import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { Observable } from 'rxjs';
import { UsageLimitService, type UsageLimitRequest } from './usage-limit.service.js';

// Global safety net for authenticated routes that do not compose UsageLimitGuard directly (the
// read-only M1 session/security endpoints, which cannot be edited in this phase). Nest
// interceptors run after all route guards, so req.auth is already attached by SessionGuard;
// unauthenticated routes are ignored. Requests already counted by UsageLimitGuard are skipped.
@Injectable()
export class UsageLimitInterceptor implements NestInterceptor {
  constructor(private readonly usageLimits: UsageLimitService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<UsageLimitRequest>();
    await this.usageLimits.enforce(req);
    return next.handle();
  }
}
