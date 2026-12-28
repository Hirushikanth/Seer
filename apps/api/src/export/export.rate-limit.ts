import { Inject, Injectable } from '@nestjs/common';
import { HOUR_MS, type Clock, CLOCK } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import { AppConfig } from '../config/index.js';
import { DATABASE_POOLS, type SharedDatabase } from '../db/index.js';
import { RateLimitCounter, type RateLimitRule } from '../ratelimit/index.js';
import { loadExportLimitConfig } from './export.config.js';

// Data-export limits (docs/planning/07-API-Contract.md section 6 "Data export: 3 per user;
// 10 per address | Hour"). Both buckets are enforced together before any export work runs:
// - per user: scope 'profile.export.user.hour', subject = verified user id (only from session)
// - per network address: scope 'profile.export.address.hour', subject = client address
// Counters live in auth_rate_limits through app_auth via RateLimitCounter; the stored key is
// HMAC-SHA-256(RATE_LIMIT_HMAC_KEY, scope + subject), never the raw user id or address.
// Exceeding either limit yields 429 RATE_LIMITED with Retry-After = remaining window seconds;
// blocked requests never increment either counter (RateLimitCounter.consumeAll semantics).
// Scopes are owned here following the M4 manual-rate-limit pattern; the contract matrix's
// "Data export" row has no extra block column, so both rules are window-only.
export const EXPORT_USER_SCOPE = 'profile.export.user.hour';
export const EXPORT_ADDRESS_SCOPE = 'profile.export.address.hour';

@Injectable()
export class ExportRateLimitService {
  private counter: RateLimitCounter | undefined;
  private readonly userRule: RateLimitRule;
  private readonly addressRule: RateLimitRule;

  constructor(
    @Inject(DATABASE_POOLS) private readonly db: SharedDatabase,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    const limits = loadExportLimitConfig();
    this.userRule = {
      scope: EXPORT_USER_SCOPE,
      limit: limits.userLimit,
      windowMs: HOUR_MS,
    };
    this.addressRule = {
      scope: EXPORT_ADDRESS_SCOPE,
      limit: limits.addressLimit,
      windowMs: HOUR_MS,
    };
  }

  private getCounter(): RateLimitCounter {
    this.counter ??= new RateLimitCounter(this.db, {
      hmacKey: this.config.get().rateLimitHmacKey,
      clock: this.clock,
    });
    return this.counter;
  }

  async consume(userId: string, address: string): Promise<void> {
    const decision = await this.getCounter().consumeAll([
      { rule: this.userRule, subject: userId },
      { rule: this.addressRule, subject: address },
    ]);
    if (!decision.allowed) {
      throw SeerError.rateLimited(decision.retryAfterSeconds);
    }
  }
}
