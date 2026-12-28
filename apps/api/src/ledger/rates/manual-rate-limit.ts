import { Inject, Injectable } from '@nestjs/common';
import { HOUR_MS, type Clock, CLOCK } from '../../common/index.js';
import { SeerError } from '../../common/errors/index.js';
import { AppConfig } from '../../config/index.js';
import {
  RateLimitCounter,
  type RateLimitDecision,
  type RateLimitRule,
} from '../../ratelimit/index.js';
import { RatesDatabase } from './rates.database.js';

// Manual-rate write limit (docs/planning/07-API-Contract.md section 6 "Manual-rate writes:
// 60 per user | Hour"; docs/planning/06-Implementation-Plan.md M4): 60 manual-rate writes
// (POST /rates/manual and DELETE /rates/manual/{id} share one bucket) per user per fixed hourly
// window. Implemented with the existing RateLimitCounter against auth_rate_limits through
// app_auth; the stored key is HMAC-SHA-256(RATE_LIMIT_HMAC_KEY, scope + userId), never the raw
// user id. The scope string is owned here because src/ratelimit/rate-limits.ts is read-only for
// this lane; window only (no extra block column in the contract matrix), so blocked requests
// receive Retry-After equal to the remaining window in whole seconds and never increment.
export const MANUAL_RATE_WRITE_SCOPE = 'rates.manual.write.user.hour';
export const MANUAL_RATE_WRITE_LIMIT = 60;
export const MANUAL_RATE_WRITE_RULE: RateLimitRule = {
  scope: MANUAL_RATE_WRITE_SCOPE,
  limit: MANUAL_RATE_WRITE_LIMIT,
  windowMs: HOUR_MS,
};

@Injectable()
export class ManualRateLimitService {
  private counter: RateLimitCounter | undefined;

  constructor(
    private readonly db: RatesDatabase,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private getCounter(): RateLimitCounter {
    this.counter ??= new RateLimitCounter(this.db, {
      hmacKey: this.config.get().rateLimitHmacKey,
      clock: this.clock,
    });
    return this.counter;
  }

  async consumeWrite(userId: string): Promise<RateLimitDecision> {
    const decision = await this.getCounter().consume(MANUAL_RATE_WRITE_RULE, userId);
    if (!decision.allowed) {
      throw SeerError.rateLimited(decision.retryAfterSeconds);
    }
    return decision;
  }
}
