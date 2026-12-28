import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { UsageLimitService, type UsageLimitRequest } from './usage-limit.service.js';

// Route-level guard composed after SessionGuard (and after IdempotencyGuard on starred routes so
// replays and malformed keys do not consume usage). Runs before the controller handler for every
// ledger route.
@Injectable()
export class UsageLimitGuard implements CanActivate {
  constructor(private readonly usageLimits: UsageLimitService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<UsageLimitRequest>();
    await this.usageLimits.enforce(req);
    return true;
  }
}
