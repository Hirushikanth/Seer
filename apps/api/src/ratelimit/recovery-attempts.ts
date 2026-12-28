import type { AuthTxRunner } from '../db/database-pools.js';
import { HOUR_MS, retryAfterSeconds, systemClock, toDate, type Clock } from '../common/clock.js';
import { rateLimitAddressHash, rateLimitUsernameHash } from './keys.js';

// Recovery-code failure tracking and blocking
// (docs/planning/07-API-Contract.md section 6; docs/planning/08-Security-and-Testing-Strategy.md
// section 10 decision D2): 30 failed entries per address in a rolling 24 hours causes a 1-hour
// block on that address only. There is NO per-username block — D2 dropped it so a stranger cannot
// lock a victim's recovery. Failed attempts are recorded in recovery_code_attempts with keyed
// username and address hashes for detection; a successful entry does not clear network counters
// (so no success method is provided). Blocked requests do not record another failure.
// The block state is stored in auth_rate_limits with the fixed scope below and an epoch
// window_start so each address has a single block row. All database work runs through app_auth.
export const RECOVERY_FAILURE_LIMIT = 30;
export const RECOVERY_WINDOW_MS = 24 * HOUR_MS;
export const RECOVERY_BLOCK_MS = HOUR_MS;
export const RECOVERY_BLOCK_SCOPE = 'recovery.entry.address.block';

const RECOVERY_BLOCK_WINDOW_START = new Date(0);

export interface RecoveryCheckResult {
  readonly blocked: boolean;
  readonly retryAfterSeconds: number;
}

export interface RecoveryFailureResult extends RecoveryCheckResult {
  // false when the address was already blocked and the attempt was not recorded.
  readonly recorded: boolean;
}

export interface RecoveryAttemptsOptions {
  readonly hmacKey: string;
  readonly clock?: Clock | undefined;
}

type CountRow = { count: number };
type BlockRow = { blocked_until: Date };

export class RecoveryAttempts {
  private readonly clock: Clock;

  constructor(
    private readonly pools: AuthTxRunner,
    private readonly options: RecoveryAttemptsOptions,
  ) {
    this.clock = options.clock ?? systemClock;
  }

  // Per-address block check only: the username is deliberately not part of this lookup (D2).
  async check(address: string): Promise<RecoveryCheckResult> {
    const addressHash = rateLimitAddressHash(this.options.hmacKey, address);
    const now = toDate(this.clock());
    return this.pools.withAuthTx(async (client) => {
      const result = await client.query<BlockRow>(
        `SELECT blocked_until FROM auth_rate_limits
          WHERE scope = $1 AND key_hash = $2 AND blocked_until IS NOT NULL AND blocked_until > $3
          ORDER BY blocked_until DESC LIMIT 1`,
        [RECOVERY_BLOCK_SCOPE, addressHash, now],
      );
      const blockedUntil = result.rows[0]?.blocked_until;
      if (blockedUntil === undefined) return { blocked: false, retryAfterSeconds: 0 };
      return {
        blocked: true,
        retryAfterSeconds: retryAfterSeconds(blockedUntil.getTime() - now.getTime()),
      };
    });
  }

  // Records one failed recovery attempt for detection, then counts the address's failures in the
  // rolling 24-hour window ending now. When the count reaches 30 the address is blocked for one
  // hour (blocked_until = now + 1h). Already-blocked addresses are rejected without recording.
  async recordFailure(username: string, address: string): Promise<RecoveryFailureResult> {
    const usernameHash = rateLimitUsernameHash(this.options.hmacKey, username);
    const addressHash = rateLimitAddressHash(this.options.hmacKey, address);
    const nowMs = this.clock();
    const now = toDate(nowMs);
    const windowStart = toDate(nowMs - RECOVERY_WINDOW_MS);

    return this.pools.withAuthTx(async (client) => {
      const blockedResult = await client.query<BlockRow>(
        `SELECT blocked_until FROM auth_rate_limits
          WHERE scope = $1 AND key_hash = $2 AND blocked_until IS NOT NULL AND blocked_until > $3
          ORDER BY blocked_until DESC LIMIT 1`,
        [RECOVERY_BLOCK_SCOPE, addressHash, now],
      );
      const activeBlock = blockedResult.rows[0]?.blocked_until;
      if (activeBlock !== undefined) {
        return {
          recorded: false,
          blocked: true,
          retryAfterSeconds: retryAfterSeconds(activeBlock.getTime() - nowMs),
        };
      }

      await client.query(
        `INSERT INTO recovery_code_attempts (username_hash, address_hash, attempted_at)
         VALUES ($1, $2, $3)`,
        [usernameHash, addressHash, now],
      );

      // Rolling 24-hour window: attempts after (now - 24h) and at or before now count.
      const countResult = await client.query<CountRow>(
        `SELECT count(*)::int AS count FROM recovery_code_attempts
          WHERE address_hash = $1 AND attempted_at > $2 AND attempted_at <= $3`,
        [addressHash, windowStart, now],
      );
      const count = countResult.rows[0]?.count ?? 0;
      if (count >= RECOVERY_FAILURE_LIMIT) {
        const blockedUntil = toDate(nowMs + RECOVERY_BLOCK_MS);
        await client.query(
          `INSERT INTO auth_rate_limits (scope, key_hash, window_start, count, blocked_until)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (scope, key_hash, window_start)
           DO UPDATE SET count = EXCLUDED.count, blocked_until = EXCLUDED.blocked_until`,
          [RECOVERY_BLOCK_SCOPE, addressHash, RECOVERY_BLOCK_WINDOW_START, count, blockedUntil],
        );
        return {
          recorded: true,
          blocked: true,
          retryAfterSeconds: Math.ceil(RECOVERY_BLOCK_MS / 1000),
        };
      }

      return { recorded: true, blocked: false, retryAfterSeconds: 0 };
    });
  }
}
