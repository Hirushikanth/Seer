import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { CLOCK, MINUTE_MS, type Clock } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import type { RequestWithContext } from '../common/http.types.js';
import { AppConfig } from '../config/index.js';
import { DatabasePools } from '../db/index.js';
import {
  RateLimitCounter,
  type RateLimitRule,
} from '../ratelimit/index.js';
import {
  loadUsageLimitConfig,
  type UsageLimitConfig,
} from './usage-limits.config.js';

// Module-owned rate-limit scopes (src/ratelimit/rate-limits.ts is read-only for this phase; the
// pattern follows ledger/rates/manual-rate-limit.ts). Counters live in auth_rate_limits through
// app_auth with HMAC-SHA-256 keys derived from RATE_LIMIT_HMAC_KEY + scope + user id; raw user
// ids are never stored. Blocked requests do not increment counters (RateLimitCounter semantics).
export const USAGE_READ_SCOPE = 'usage.reads.user.minute';
export const USAGE_WRITE_SCOPE = 'usage.writes.user.minute';

export const USAGE_LIMIT_CHECKED: unique symbol = Symbol('seer.usageLimitChecked');

export interface UsageLimitRequest extends RequestWithContext {
  auth?: { readonly user: { readonly id: string } };
  method?: string;
  originalUrl?: string;
  url?: string;
  [USAGE_LIMIT_CHECKED]?: boolean;
}

// Financial-write surface from the contract's endpoint table: accounts, categories, tags,
// drafts, transactions, budgets and rates (manual writes live under /rates/manual and /rates).
// Non-GET requests to these paths count as financial writes. Non-GET requests to identity,
// security, settings and export routes are not financial writes and are not counted here.
const FINANCIAL_WRITE_PREFIXES: readonly string[] = [
  '/api/v1/accounts',
  '/api/v1/categories',
  '/api/v1/tags',
  '/api/v1/transaction-drafts',
  '/api/v1/transactions',
  '/api/v1/budgets',
  '/api/v1/rates',
];

const UNSAFE_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function requestPath(req: UsageLimitRequest): string {
  const raw = req.originalUrl ?? req.url ?? '/';
  const queryIndex = raw.indexOf('?');
  return queryIndex >= 0 ? raw.slice(0, queryIndex) : raw;
}

function isFinancialWritePath(pathname: string): boolean {
  return FINANCIAL_WRITE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

@Injectable()
export class UsageLimitService implements OnModuleDestroy {
  private readonly config: UsageLimitConfig;
  private readonly readRule: RateLimitRule;
  private readonly writeRule: RateLimitRule;
  private pools: DatabasePools | undefined;
  private counter: RateLimitCounter | undefined;

  constructor(
    private readonly appConfig: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.config = loadUsageLimitConfig();
    // Burst allowance is folded into the same fixed minute window (see usage-limits.config.ts).
    this.readRule = {
      scope: USAGE_READ_SCOPE,
      limit: this.config.readLimit + this.config.burstAllowance,
      windowMs: MINUTE_MS,
    };
    this.writeRule = {
      scope: USAGE_WRITE_SCOPE,
      limit: this.config.writeLimit + this.config.burstAllowance,
      windowMs: MINUTE_MS,
    };
  }

  private getPools(): DatabasePools {
    this.pools ??= DatabasePools.fromEnv();
    return this.pools;
  }

  private getCounter(): RateLimitCounter {
    if (this.counter === undefined) {
      const counter = new RateLimitCounter(
        { withAuthTx: <T>(fn: (client: PoolClient) => Promise<T>) => this.getPools().withAuthTx(fn) },
        { hmacKey: this.appConfig.get().rateLimitHmacKey, clock: this.clock },
      );
      this.counter = counter;
    }
    return this.counter;
  }

  async onModuleDestroy(): Promise<void> {
    const pools = this.pools;
    this.pools = undefined;
    this.counter = undefined;
    if (pools) await pools.end();
  }

  // Counts an authenticated request after session resolution. Unauthenticated requests (no
  // req.auth) are never counted. Reads are all authenticated GET requests (including
  // session/trusted-device/settings reads); financial writes are authenticated unsafe methods on
  // the ledger surface. Blocked requests never increment their counter.
  async enforce(req: UsageLimitRequest): Promise<void> {
    if (req[USAGE_LIMIT_CHECKED] === true) return;
    const userId = req.auth?.user.id;
    if (userId === undefined) return;
    const method = (req.method ?? 'GET').toUpperCase();
    let rule: RateLimitRule | null = null;
    if (method === 'GET') {
      rule = this.readRule;
    } else if (UNSAFE_METHODS.has(method) && isFinancialWritePath(requestPath(req))) {
      rule = this.writeRule;
    }
    if (rule === null) return;

    const decision = await this.getCounter().consume(rule, userId);
    req[USAGE_LIMIT_CHECKED] = true;
    if (!decision.allowed) {
      throw SeerError.rateLimited(decision.retryAfterSeconds);
    }
  }
}
