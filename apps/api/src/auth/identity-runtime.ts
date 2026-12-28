import { Inject, Injectable } from '@nestjs/common';
import { Argon2Hasher } from '../crypto/index.js';
import { CLOCK, systemClock, type Clock } from '../common/clock.js';
import { AuditWriter, insertAuditEvent, type AuditEventInput } from '../audit/index.js';
import {
  RateLimitCounter,
  RecoveryAttempts,
  SignInBuckets,
  rateLimitAddressHash,
  type RateLimitTarget,
  type RateLimitDecision,
  type RecoveryAttemptsOptions,
  type RecoveryCheckResult,
  type RecoveryFailureResult,
  type SignInBucketsOptions,
  type SignInDelayResult,
  type SignInFailureResult,
} from '../ratelimit/index.js';
import { AppConfig, type ApiConfig } from '../config/index.js';
import { DatabaseConnection } from './database-connection.js';
import type {
  AuthQueryExecutor,
  IdentityRuntime,
  RateLimitTargetLike,
} from './auth.types.js';

// Real implementation of the identity runtime port. Every lane dependency is constructed lazily
// on first use from the validated config and the app_auth pool wrapper, so nothing reads the
// environment while Nest compiles the module.
@Injectable()
export class DefaultIdentityRuntime implements IdentityRuntime {
  private hasher: Argon2Hasher | undefined;
  private rateLimiter: RateLimitCounter | undefined;
  private signInBuckets: SignInBuckets | undefined;
  private recoveryAttempts: RecoveryAttempts | undefined;
  private auditWriter: AuditWriter | undefined;

  constructor(
    private readonly appConfig: AppConfig,
    private readonly db: DatabaseConnection,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  config(): ApiConfig {
    return this.appConfig.get();
  }

  now(): number {
    return this.clock();
  }

  async withAuthTx<T>(fn: (client: AuthQueryExecutor) => Promise<T>): Promise<T> {
    return this.db.withAuthTx(async (client) => {
      const executor: AuthQueryExecutor = {
        query: async <R = Record<string, unknown>>(text: string, values?: unknown[]) => {
          const result = await client.query(text, values);
          return { rows: result.rows as R[], rowCount: result.rowCount };
        },
      };
      return fn(executor);
    });
  }

  private getHasher(): Argon2Hasher {
    if (!this.hasher) {
      this.hasher = new Argon2Hasher(this.config().argon2);
    }
    return this.hasher;
  }

  async hashPassword(password: string): Promise<string> {
    return this.getHasher().hash(password);
  }

  async verifyPassword(encodedHash: string, password: string): Promise<boolean> {
    return this.getHasher().verify(encodedHash, password);
  }

  private getRateLimiter(): RateLimitCounter {
    if (!this.rateLimiter) {
      this.rateLimiter = new RateLimitCounter(this.db, {
        hmacKey: this.config().rateLimitHmacKey,
        clock: this.clock,
      });
    }
    return this.rateLimiter;
  }

  async rateLimit(targets: readonly RateLimitTargetLike[]): Promise<RateLimitDecision> {
    return this.getRateLimiter().consumeAll(targets as readonly RateLimitTarget[]);
  }

  private getSignInBuckets(): SignInBuckets {
    if (!this.signInBuckets) {
      const options: SignInBucketsOptions = {
        hmacKey: this.config().rateLimitHmacKey,
        clock: this.clock,
      };
      this.signInBuckets = new SignInBuckets(this.db, options);
    }
    return this.signInBuckets;
  }

  async signInDelay(username: string, address: string): Promise<SignInDelayResult> {
    return this.getSignInBuckets().checkDelay(username, address);
  }

  async recordSignInFailure(username: string, address: string): Promise<SignInFailureResult> {
    return this.getSignInBuckets().recordFailure(username, address);
  }

  async recordSignInSuccess(username: string, address: string): Promise<SignInDelayResult> {
    return this.getSignInBuckets().recordSuccess(username, address);
  }

  private getRecoveryAttempts(): RecoveryAttempts {
    if (!this.recoveryAttempts) {
      const options: RecoveryAttemptsOptions = {
        hmacKey: this.config().rateLimitHmacKey,
        clock: this.clock,
      };
      this.recoveryAttempts = new RecoveryAttempts(this.db, options);
    }
    return this.recoveryAttempts;
  }

  async recoveryBlock(address: string): Promise<RecoveryCheckResult> {
    return this.getRecoveryAttempts().check(address);
  }

  async recordRecoveryFailure(
    username: string,
    address: string,
  ): Promise<RecoveryFailureResult> {
    return this.getRecoveryAttempts().recordFailure(username, address);
  }

  private getAuditWriter(): AuditWriter {
    if (!this.auditWriter) {
      this.auditWriter = new AuditWriter(this.db);
    }
    return this.auditWriter;
  }

  async auditWithinTx(client: AuthQueryExecutor, event: AuditEventInput): Promise<void> {
    // insertAuditEvent expects the lane's full pg QueryResult shape; adapt the narrow
    // AuthQueryExecutor surface without exposing lane types to services and unit tests.
    const executor = {
      query: async (text: string, values?: unknown[]) => {
        const result = await client.query(text, values);
        return {
          rows: result.rows,
          rowCount: result.rowCount,
          command: '',
          oid: 0,
          fields: [],
        };
      },
    };
    await insertAuditEvent(executor as unknown as Parameters<typeof insertAuditEvent>[0], event);
  }

  async auditBestEffort(event: AuditEventInput): Promise<void> {
    await this.getAuditWriter().bestEffort(event);
  }

  addressHash(address: string): Buffer {
    return rateLimitAddressHash(this.config().rateLimitHmacKey, address);
  }
}

export function createIdentityRuntime(
  appConfig: AppConfig,
  db: DatabaseConnection,
  clock: Clock = systemClock,
): IdentityRuntime {
  return new DefaultIdentityRuntime(appConfig, db, clock);
}
