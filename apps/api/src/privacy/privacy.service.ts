import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { insertAuditEvent } from '../audit/index.js';
import type { RequestMeta } from '../auth/auth.types.js';
import { CLOCK, type Clock } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import { AppConfig } from '../config/index.js';
import { DATABASE_POOLS, type SharedDatabase } from '../db/index.js';
import {
  RATE_LIMIT_RULES,
  RateLimitCounter,
  rateLimitAddressHash,
  type RateLimitRule,
} from '../ratelimit/index.js';
import { loadPrivacyLimitConfig } from './privacy.config.js';
import type { PrivacyRequestAccepted } from './privacy.types.js';
import { parsePrivacyRequestBody } from './privacy.validation.js';

// Public privacy contact form (POST /privacy-requests)
// (docs/planning/07-API-Contract.md sections 3 "Public", 6 "Privacy contact form" and 7
// "Privacy contact form"; schema privacy_requests):
// - No session, cookie or user account is required or revealed. Same-origin Origin is enforced
//   globally for every unsafe method by createOriginGuardMiddleware before this service runs.
// - The per-address limit (5 per address per hour, window only, no extra block) is consumed
//   before validation or insert through RateLimitCounter against auth_rate_limits under
//   app_auth. Keys are HMAC-SHA-256(RATE_LIMIT_HMAC_KEY, scope + address); the raw address is
//   never stored. Blocked requests receive 429 RATE_LIMITED with Retry-After (remaining window
//   seconds) and never increment the counter.
// - On success one row is inserted into privacy_requests through the app_auth pool (BYPASSRLS,
//   INSERT-only grant, so no RETURNING; the UUID is generated here) and the
//   privacy.request.submit audit event is written in the same app_auth transaction with a NULL
//   actor and target_id = the inserted privacy_requests row id. Rows are immutable via the
//   guard_privacy_request trigger and there is no read/update/delete API for them.
@Injectable()
export class PrivacyService {
  private counter: RateLimitCounter | undefined;
  private readonly rule: RateLimitRule;

  constructor(
    @Inject(DATABASE_POOLS) private readonly db: SharedDatabase,
    private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    const limits = loadPrivacyLimitConfig();
    // The shared table owns the scope string and hourly window; the limit stays overridable
    // for tests while defaulting to the contract's 5 per address per hour.
    this.rule = { ...RATE_LIMIT_RULES.PRIVACY_CONTACT_ADDRESS_HOUR, limit: limits.addressLimit };
  }

  private getCounter(): RateLimitCounter {
    this.counter ??= new RateLimitCounter(this.db, {
      hmacKey: this.config.get().rateLimitHmacKey,
      clock: this.clock,
    });
    return this.counter;
  }

  async submit(body: unknown, meta: RequestMeta): Promise<PrivacyRequestAccepted> {
    const decision = await this.getCounter().consume(this.rule, meta.address);
    if (!decision.allowed) {
      throw SeerError.rateLimited(decision.retryAfterSeconds);
    }
    const parsed = parsePrivacyRequestBody(body);
    const id = randomUUID();
    const addressHash = rateLimitAddressHash(this.config.get().rateLimitHmacKey, meta.address);

    await this.db.withAuthTx(async (client) => {
      // app_auth has INSERT only (no SELECT) on privacy_requests, so RETURNING is unavailable;
      // the id is generated client-side and used as the audit target id.
      await client.query(
        `INSERT INTO privacy_requests (id, contact, message)
         VALUES ($1::uuid, $2, $3)`,
        [id, parsed.contact, parsed.message],
      );
      await insertAuditEvent(client, {
        action: 'privacy.request.submit',
        targetType: 'privacy_request',
        actorId: null,
        targetId: id,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
      });
    });

    return { accepted: true };
  }
}
