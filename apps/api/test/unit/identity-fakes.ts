import { randomUUID } from 'node:crypto';
import type { ApiConfig } from '../../src/config/index.js';
import type { AuditEventInput } from '../../src/audit/index.js';
import { rateLimitAddressHash } from '../../src/ratelimit/index.js';
import type {
  AuthQueryExecutor,
  IdentityRuntime,
  RateLimitDecisionLike,
  RateLimitTargetLike,
  RecoveryCheckLike,
  RecoveryFailureLike,
  SignInDelayLike,
  SignInFailureLike,
} from '../../src/auth/auth.types.js';
import { IDENTITY_RUNTIME, SESSION_IDLE_MS } from '../../src/auth/auth.constants.js';
import { hashCsrfToken, deriveCsrfToken } from '../../src/crypto/index.js';
import type { SessionContext } from '../../src/auth/auth.types.js';

export const TEST_ORIGIN = 'http://localhost:5173';

export function testConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    appOrigin: TEST_ORIGIN,
    sessionServerKey: 'test-session-server-key-at-least-32-bytes-long',
    recoveryPepper: 'test-recovery-pepper-at-least-32-bytes-long!!',
    rateLimitHmacKey: 'test-rate-limit-hmac-key-at-least-32-bytes!!',
    argon2: {
      memoryKiB: 8192,
      iterations: 2,
      parallelism: 1,
      maxConcurrent: 2,
      permitWaitMs: 100,
    },
    port: 3000,
    termsVersion: 'terms-test-1',
    privacyNoticeVersion: 'privacy-test-1',
    ...overrides,
  };
}

export interface QueryLogEntry {
  tx: number;
  text: string;
  values: unknown[];
}

export type QueryHandlerResult = { rows: unknown[]; rowCount?: number };

export type QueryHandler = (
  text: string,
  values: unknown[],
  tx: number,
) => QueryHandlerResult | undefined | Promise<QueryHandlerResult | undefined>;

export class FakeClient implements AuthQueryExecutor {
  constructor(
    private readonly txIndex: number,
    private readonly handler: QueryHandler,
    private readonly log: QueryLogEntry[],
  ) {}

  async query<R = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[]; rowCount: number | null }> {
    const actualValues = values ?? [];
    this.log.push({ tx: this.txIndex, text, values: actualValues });
    const result = await this.handler(text, actualValues, this.txIndex);
    if (result === undefined) return { rows: [], rowCount: 0 };
    return { rows: result.rows as R[], rowCount: result.rowCount ?? result.rows.length };
  }
}

export class FakeIdentityRuntime implements IdentityRuntime {
  configValue: ApiConfig;
  nowValue: number;
  handler: QueryHandler;
  queries: QueryLogEntry[] = [];
  txCount = 0;
  hashCalls: string[] = [];
  verifyCalls: { hash: string; password: string }[] = [];
  hashError: unknown;
  verifyError: unknown;
  verifyResult: boolean | ((hash: string, password: string) => boolean) = false;
  rateLimitDecision: RateLimitDecisionLike = {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: 10,
  };
  rateLimitTargets: RateLimitTargetLike[][] = [];
  signInDelayResult: SignInDelayLike = { delayed: false, retryAfterSeconds: 0, failedLogins: 0 };
  recordSignInFailureResult: SignInFailureLike = {
    delayed: false,
    retryAfterSeconds: 0,
    failedLogins: 1,
    recorded: true,
  };
  recordSignInFailureCalls: { username: string; address: string }[] = [];
  recordSignInSuccessCalls: { username: string; address: string }[] = [];
  recoveryBlockResult: RecoveryCheckLike = { blocked: false, retryAfterSeconds: 0 };
  recordRecoveryFailureResult: RecoveryFailureLike = {
    blocked: false,
    retryAfterSeconds: 0,
    recorded: true,
  };
  recordRecoveryFailureCalls: { username: string; address: string }[] = [];
  auditWithinTxEvents: AuditEventInput[] = [];
  auditBestEffortEvents: AuditEventInput[] = [];
  auditBestEffortThrow: unknown;
  signInDelayCalls: { username: string; address: string }[] = [];

  constructor(handler: QueryHandler = () => undefined, config: ApiConfig = testConfig()) {
    this.handler = handler;
    this.configValue = config;
    this.nowValue = Date.UTC(2026, 5, 1, 12, 0, 0);
  }

  config(): ApiConfig {
    return this.configValue;
  }

  now(): number {
    return this.nowValue;
  }

  async withAuthTx<T>(fn: (client: AuthQueryExecutor) => Promise<T>): Promise<T> {
    this.txCount += 1;
    const client = new FakeClient(this.txCount, this.handler, this.queries);
    return fn(client);
  }

  async hashPassword(password: string): Promise<string> {
    this.hashCalls.push(password);
    if (this.hashError !== undefined) throw this.hashError;
    return `fake-hash:${password}`;
  }

  async verifyPassword(encodedHash: string, password: string): Promise<boolean> {
    this.verifyCalls.push({ hash: encodedHash, password });
    if (this.verifyError !== undefined) throw this.verifyError;
    if (typeof this.verifyResult === 'function') {
      return this.verifyResult(encodedHash, password);
    }
    return this.verifyResult;
  }

  async rateLimit(targets: readonly RateLimitTargetLike[]): Promise<RateLimitDecisionLike> {
    this.rateLimitTargets.push([...targets]);
    return this.rateLimitDecision;
  }

  async signInDelay(username: string, address: string): Promise<SignInDelayLike> {
    this.signInDelayCalls.push({ username, address });
    return this.signInDelayResult;
  }

  async recordSignInFailure(username: string, address: string): Promise<SignInFailureLike> {
    this.recordSignInFailureCalls.push({ username, address });
    return this.recordSignInFailureResult;
  }

  async recordSignInSuccess(username: string, address: string): Promise<SignInDelayLike> {
    this.recordSignInSuccessCalls.push({ username, address });
    return this.signInDelayResult;
  }

  async recoveryBlock(): Promise<RecoveryCheckLike> {
    return this.recoveryBlockResult;
  }

  async recordRecoveryFailure(
    username: string,
    address: string,
  ): Promise<RecoveryFailureLike> {
    this.recordRecoveryFailureCalls.push({ username, address });
    return this.recordRecoveryFailureResult;
  }

  async auditWithinTx(_client: AuthQueryExecutor, event: AuditEventInput): Promise<void> {
    this.auditWithinTxEvents.push(event);
  }

  async auditBestEffort(event: AuditEventInput): Promise<void> {
    if (this.auditBestEffortThrow !== undefined) throw this.auditBestEffortThrow;
    this.auditBestEffortEvents.push(event);
  }

  addressHash(address: string): Buffer {
    return rateLimitAddressHash(this.configValue.rateLimitHmacKey, address);
  }
}

export function requestMeta(): { requestId: string; address: string } {
  return { requestId: randomUUID(), address: '203.0.113.7' };
}

export function makeSessionContext(overrides: Partial<SessionContext> = {}): SessionContext {
  const now = overrides.session?.createdAt ?? new Date(Date.UTC(2026, 5, 1, 12, 0, 0));
  const rawToken = overrides.rawToken ?? 'raw-session-token-value';
  const config = testConfig();
  const csrfToken = overrides.csrfToken ?? deriveCsrfToken(config.sessionServerKey, rawToken);
  return {
    session: {
      id: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      createdAt: now,
      expiresAt: new Date(now.getTime() + SESSION_IDLE_MS),
      absoluteExpiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      reauthenticatedAt: now,
      lastSeenAt: now,
      ...overrides.session,
    },
    user: {
      id: '22222222-2222-4222-8222-222222222222',
      username: 'Alice_1',
      reportingCurrency: 'LKR',
      timeZone: 'UTC',
      preferences: {},
      createdAt: now.toISOString(),
      ...overrides.user,
    },
    rawToken,
    csrfToken,
  };
}

export { hashCsrfToken, deriveCsrfToken };
export { IDENTITY_RUNTIME };
