import type { AuthTxRunner } from '../db/database-pools.js';
import { retryAfterSeconds, systemClock, toDate, type Clock } from '../common/clock.js';
import { rateLimitScopeKeyHash } from './keys.js';
import type { RateLimitRule } from './rate-limits.js';

// Fixed-window counters on auth_rate_limits(scope, key_hash, window_start, count, blocked_until)
// reached only through app_auth (docs/planning/07-API-Contract.md section 6;
// docs/planning/03-System-Architecture.md section 7.3).
// - Windows are anchored to the UTC epoch: window_start = floor(now / windowMs) * windowMs.
// - A rejected request (over the limit or during an active block) NEVER increments count
//   ("blocked requests do not increment counters").
// - Reaching the limit on a rule with blockMs sets blocked_until = now + blockMs; the block is
//   checked across all rows for (scope, key_hash), so it survives a window rollover.
// - Retry-After is returned in whole seconds (rounded up).
export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
  readonly remaining: number;
}

export interface RateLimitTarget {
  readonly rule: RateLimitRule;
  readonly subject: string;
}

export interface RateLimitCounterOptions {
  readonly hmacKey: string;
  readonly clock?: Clock | undefined;
}

interface PreparedTarget {
  readonly rule: RateLimitRule;
  readonly keyHash: Buffer;
  readonly windowStartMs: number;
  readonly windowEndMs: number;
}

interface TargetState extends PreparedTarget {
  readonly activeBlockedUntilMs: number | null;
  readonly rowCount: number;
  readonly rowBlockedUntilMs: number | null;
}

function compareTargets(left: PreparedTarget, right: PreparedTarget): number {
  if (left.rule.scope !== right.rule.scope) return left.rule.scope < right.rule.scope ? -1 : 1;
  return Buffer.compare(left.keyHash, right.keyHash);
}

// Fixed UTC-epoch-anchored window arithmetic: window_start = floor(now / windowMs) * windowMs.
export function rateLimitWindowStart(nowMs: number, windowMs: number): number {
  if (!Number.isInteger(windowMs) || windowMs <= 0) {
    throw new Error('windowMs must be a positive integer');
  }
  return Math.floor(nowMs / windowMs) * windowMs;
}

function validateRule(rule: RateLimitRule): void {
  if (!Number.isInteger(rule.limit) || rule.limit <= 0) {
    throw new Error(`Rate-limit rule ${rule.scope} must have a positive integer limit`);
  }
  if (!Number.isInteger(rule.windowMs) || rule.windowMs <= 0) {
    throw new Error(`Rate-limit rule ${rule.scope} must have a positive integer window`);
  }
}

export class RateLimitCounter {
  private readonly clock: Clock;

  constructor(
    private readonly pools: AuthTxRunner,
    private readonly options: RateLimitCounterOptions,
  ) {
    this.clock = options.clock ?? systemClock;
  }

  // Single-rule convenience.
  async consume(rule: RateLimitRule, subject: string): Promise<RateLimitDecision> {
    return this.consumeAll([{ rule, subject }]);
  }

  // Checks and, only if every target allows the request, increments all counters in one
  // transaction. If any target is blocked or at its limit, no counter is incremented and the
  // longest Retry-After is returned; blocking rules have their blocked_until extended.
  async consumeAll(targets: readonly RateLimitTarget[]): Promise<RateLimitDecision> {
    if (targets.length === 0) {
      throw new Error('consumeAll requires at least one rate-limit target');
    }
    const nowMs = this.clock();
    const now = toDate(nowMs);
    const prepared: PreparedTarget[] = targets.map(({ rule, subject }) => {
      validateRule(rule);
      const windowStartMs = rateLimitWindowStart(nowMs, rule.windowMs);
      return {
        rule,
        keyHash: rateLimitScopeKeyHash(this.options.hmacKey, rule.scope, subject),
        windowStartMs,
        windowEndMs: windowStartMs + rule.windowMs,
      };
    });
    const ordered = [...prepared].sort(compareTargets);

    return this.pools.withAuthTx(async (client) => {
      const states: TargetState[] = [];
      for (const target of ordered) {
        const blockResult = await client.query<{ blocked_until: Date }>(
          `SELECT blocked_until FROM auth_rate_limits
            WHERE scope = $1 AND key_hash = $2 AND blocked_until IS NOT NULL AND blocked_until > $3
            ORDER BY blocked_until DESC LIMIT 1`,
          [target.rule.scope, target.keyHash, now],
        );
        const activeBlock = blockResult.rows[0]?.blocked_until;
        if (activeBlock !== undefined) {
          states.push({
            ...target,
            activeBlockedUntilMs: activeBlock.getTime(),
            rowCount: 0,
            rowBlockedUntilMs: null,
          });
          continue;
        }

        await client.query(
          `INSERT INTO auth_rate_limits (scope, key_hash, window_start, count, blocked_until)
           VALUES ($1, $2, $3, 0, NULL)
           ON CONFLICT (scope, key_hash, window_start) DO NOTHING`,
          [target.rule.scope, target.keyHash, toDate(target.windowStartMs)],
        );
        const rowResult = await client.query<{ count: number; blocked_until: Date | null }>(
          `SELECT count, blocked_until FROM auth_rate_limits
            WHERE scope = $1 AND key_hash = $2 AND window_start = $3
            FOR UPDATE`,
          [target.rule.scope, target.keyHash, toDate(target.windowStartMs)],
        );
        const row = rowResult.rows[0];
        if (row === undefined) throw new Error('rate-limit row missing after upsert');
        states.push({
          ...target,
          activeBlockedUntilMs: null,
          rowCount: row.count,
          rowBlockedUntilMs: row.blocked_until === null ? null : row.blocked_until.getTime(),
        });
      }

      const blocksToApply: Array<{ state: TargetState; blockedUntilMs: number }> = [];
      let maxRetrySeconds = 0;
      let denied = false;

      for (const state of states) {
        if (state.activeBlockedUntilMs !== null) {
          denied = true;
          maxRetrySeconds = Math.max(
            maxRetrySeconds,
            retryAfterSeconds(state.activeBlockedUntilMs - nowMs),
          );
          continue;
        }
        if (state.rowCount >= state.rule.limit) {
          denied = true;
          if (state.rule.blockMs !== undefined && state.rule.blockMs > 0) {
            const blockedUntilMs = Math.max(
              state.rowBlockedUntilMs ?? 0,
              nowMs + state.rule.blockMs,
            );
            blocksToApply.push({ state, blockedUntilMs });
            maxRetrySeconds = Math.max(
              maxRetrySeconds,
              retryAfterSeconds(blockedUntilMs - nowMs),
            );
          } else {
            maxRetrySeconds = Math.max(
              maxRetrySeconds,
              retryAfterSeconds(state.windowEndMs - nowMs),
            );
          }
        }
      }

      if (denied) {
        for (const { state, blockedUntilMs } of blocksToApply) {
          await client.query(
            `UPDATE auth_rate_limits SET blocked_until = $4
              WHERE scope = $1 AND key_hash = $2 AND window_start = $3`,
            [
              state.rule.scope,
              state.keyHash,
              toDate(state.windowStartMs),
              toDate(blockedUntilMs),
            ],
          );
        }
        return { allowed: false, retryAfterSeconds: Math.max(1, maxRetrySeconds), remaining: 0 };
      }

      let remaining = Number.POSITIVE_INFINITY;
      for (const state of states) {
        const newCount = state.rowCount + 1;
        await client.query(
          `UPDATE auth_rate_limits SET count = $4
            WHERE scope = $1 AND key_hash = $2 AND window_start = $3`,
          [state.rule.scope, state.keyHash, toDate(state.windowStartMs), newCount],
        );
        remaining = Math.min(remaining, state.rule.limit - newCount);
      }
      return { allowed: true, retryAfterSeconds: 0, remaining };
    });
  }
}
