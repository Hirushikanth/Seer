import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import {
  HashPermitExceededError,
  RECOVERY_CODE_COUNT,
  deriveCsrfToken,
  generateRecoveryCodes,
  hashCsrfToken,
  hashRecoveryCode,
  hashToken,
  newSessionToken,
  validateCandidateFormat,
  verifyCode,
} from '../crypto/index.js';
import { SeerError } from '../common/errors/index.js';
import { RATE_LIMIT_RULES } from '../ratelimit/index.js';
import type { AuditEventInput } from '../audit/index.js';
import {
  IDENTITY_RUNTIME,
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
} from './auth.constants.js';
import type {
  AuthQueryExecutor,
  IdentityRuntime,
  RecoveryCodes,
  RequestMeta,
  SigninResult,
  SignupResult,
  UserRow,
} from './auth.types.js';
import { toUserDto } from './dto.js';
import {
  assertNewPassword,
  parseRecoveryBody,
  parseSigninBody,
  parseSignupBody,
  validationFailed,
} from './validation.js';

interface RecoveryCodeRow {
  id: string;
  code_hash: Buffer;
}

function isSqlState(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as Record<string, unknown>)['code'] === code
  );
}

async function insertRecoveryCodes(
  client: AuthQueryExecutor,
  userId: string,
  hashes: readonly Buffer[],
): Promise<void> {
  const values: unknown[] = [userId];
  const tuples: string[] = [];
  for (const hash of hashes) {
    values.push(hash);
    tuples.push(`($1, $${String(values.length)})`);
  }
  await client.query(
    `INSERT INTO recovery_codes (user_id, code_hash) VALUES ${tuples.join(', ')}`,
    values,
  );
}

@Injectable()
export class AuthService {
  private dummyHash: string | undefined;
  private dummyHashInFlight: Promise<string> | undefined;
  private dummyRecoveryHash: Buffer | undefined;

  constructor(
    @Inject(IDENTITY_RUNTIME) private readonly runtime: IdentityRuntime,
  ) {}

  private async bestEffortAudit(event: AuditEventInput): Promise<void> {
    try {
      await this.runtime.auditBestEffort(event);
    } catch {
      // Best-effort failed-auth/delayed audit must never change the response.
    }
  }

  private async hashPassword(password: string): Promise<string> {
    try {
      return await this.runtime.hashPassword(password);
    } catch (error) {
      if (error instanceof HashPermitExceededError) {
        throw SeerError.rateLimited(1);
      }
      throw error;
    }
  }

  private async verifyPassword(encodedHash: string, password: string): Promise<boolean> {
    try {
      return await this.runtime.verifyPassword(encodedHash, password);
    } catch (error) {
      if (error instanceof HashPermitExceededError) {
        throw SeerError.rateLimited(1);
      }
      throw error;
    }
  }

  private async ensureDummyHash(): Promise<string> {
    if (this.dummyHash !== undefined) return this.dummyHash;
    if (this.dummyHashInFlight === undefined) {
      this.dummyHashInFlight = this.hashPassword(randomBytes(32).toString('hex'))
        .then((hash) => {
          this.dummyHash = hash;
          return hash;
        })
        .finally(() => {
          this.dummyHashInFlight = undefined;
        });
    }
    return this.dummyHashInFlight;
  }

  private async dummyVerify(candidate: string): Promise<void> {
    const dummy = await this.ensureDummyHash();
    await this.verifyPassword(dummy, candidate);
  }

  private getDummyRecoveryHash(): Buffer {
    if (!this.dummyRecoveryHash) {
      const pepper = this.runtime.config().recoveryPepper;
      this.dummyRecoveryHash = hashRecoveryCode('A'.repeat(26), pepper);
    }
    return this.dummyRecoveryHash;
  }

  private addressHash(address: string): Buffer {
    return this.runtime.addressHash(address);
  }

  async signup(
    body: unknown,
    meta: RequestMeta,
  ): Promise<{ result: SignupResult; sessionToken: string }> {
    const config = this.runtime.config();
    const decision = await this.runtime.rateLimit([
      { rule: RATE_LIMIT_RULES.SIGNUP_ADDRESS_HOUR, subject: meta.address },
      { rule: RATE_LIMIT_RULES.SIGNUP_ADDRESS_DAY, subject: meta.address },
    ]);
    if (!decision.allowed) {
      throw SeerError.rateLimited(decision.retryAfterSeconds);
    }

    const parsed = parseSignupBody(body, {
      termsVersion: config.termsVersion,
      privacyNoticeVersion: config.privacyNoticeVersion,
    });

    const passwordHash = await this.hashPassword(parsed.password);
    const recoveryCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    const recoveryHashes = recoveryCodes.map((code) =>
      hashRecoveryCode(code, config.recoveryPepper),
    );
    const sessionToken = newSessionToken();
    const csrfToken = deriveCsrfToken(config.sessionServerKey, sessionToken);
    const tokenHash = hashToken(sessionToken);
    const csrfTokenHash = hashCsrfToken(csrfToken);
    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const expiresAt = new Date(nowMs + SESSION_IDLE_MS);
    const absoluteExpiresAt = new Date(nowMs + SESSION_ABSOLUTE_MS);
    const reportingCurrency = parsed.reportingCurrency ?? 'LKR';
    const addressHash = this.addressHash(meta.address);

    const user = await this.runtime.withAuthTx(async (client) => {
      const currency = await client.query(
        'SELECT code FROM currencies WHERE code = $1',
        [reportingCurrency],
      );
      if (currency.rows.length === 0) {
        throw validationFailed([
          {
            path: 'reportingCurrency',
            code: 'UNSUPPORTED_CURRENCY',
            message: 'Choose a supported currency.',
          },
        ]);
      }

      const inserted = await client.query<UserRow>(
        `INSERT INTO users (username, password_hash, reporting_currency, time_zone, preferences,
           adult_attested_at, terms_version, privacy_notice_version)
         VALUES ($1, $2, $3, $4, '{}'::jsonb, $5, $6, $7)
         RETURNING id, username, reporting_currency, time_zone, preferences, created_at,
                   deletion_requested_at, deletion_effective_at`,
        [
          parsed.username,
          passwordHash,
          reportingCurrency,
          parsed.timeZone,
          now,
          config.termsVersion,
          config.privacyNoticeVersion,
        ],
      );
      const userRow = inserted.rows[0];
      if (!userRow) throw new Error('user insert returned no row');

      await client.query('SELECT seed_builtin_categories($1::uuid)', [userRow.id]);
      await insertRecoveryCodes(client, userRow.id, recoveryHashes);

      const session = await client.query<{ id: string }>(
        `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, created_at, expires_at,
           absolute_expires_at, reauthenticated_at, last_seen_at)
         VALUES ($1, $2, $3, $4, $5, $6, $4, $4)
         RETURNING id`,
        [
          userRow.id,
          tokenHash,
          csrfTokenHash,
          now,
          expiresAt,
          absoluteExpiresAt,
        ],
      );
      const sessionId = session.rows[0]?.id;
      if (!sessionId) throw new Error('session insert returned no row');

      await this.runtime.auditWithinTx(client, {
        action: 'auth.signup',
        targetType: 'user',
        actorId: userRow.id,
        targetId: userRow.id,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
        metadata: {
          scope: 'signup',
          privacy_notice_version: config.privacyNoticeVersion,
        },
      });

      return toUserDto(userRow);
    });

    return {
      result: { user, csrfToken, recoveryCodes },
      sessionToken,
    };
  }

  async signin(
    body: unknown,
    meta: RequestMeta,
  ): Promise<{ result: SigninResult; sessionToken: string }> {
    const config = this.runtime.config();
    const decision = await this.runtime.rateLimit([
      { rule: RATE_LIMIT_RULES.SIGNIN_ADDRESS_MINUTE, subject: meta.address },
      { rule: RATE_LIMIT_RULES.SIGNIN_ADDRESS_HOUR, subject: meta.address },
    ]);
    if (!decision.allowed) {
      throw SeerError.rateLimited(decision.retryAfterSeconds);
    }

    const parsed = parseSigninBody(body);
    const addressHash = this.addressHash(meta.address);

    const delay = await this.runtime.signInDelay(parsed.username, meta.address);
    if (delay.delayed) {
      await this.bestEffortAudit({
        action: 'auth.signin.delayed',
        targetType: 'user',
        actorId: null,
        targetId: null,
        outcome: 'DENIED',
        requestId: meta.requestId,
        addressHash,
        metadata: { reason_code: 'RATE_LIMITED' },
      });
      throw SeerError.rateLimited(delay.retryAfterSeconds);
    }

    const user = await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<UserRow>(
        `SELECT id, username, password_hash, reporting_currency, time_zone, preferences,
                created_at, deletion_requested_at, deletion_effective_at
           FROM users
          WHERE lower(username) = lower($1)`,
        [parsed.username],
      );
      return result.rows[0] ?? null;
    });

    const candidateValid = validateCandidateFormat(parsed.password);
    let passwordOk = false;
    if (user === null || !candidateValid) {
      await this.dummyVerify(parsed.password);
    } else {
      passwordOk = await this.verifyPassword(user.password_hash ?? '', parsed.password);
    }

    if (user === null || !passwordOk) {
      await this.runtime.recordSignInFailure(parsed.username, meta.address);
      await this.bestEffortAudit({
        action: 'auth.signin.failure',
        targetType: 'user',
        actorId: user?.id ?? null,
        targetId: user?.id ?? null,
        outcome: 'FAILURE',
        requestId: meta.requestId,
        addressHash,
        metadata: { reason_code: 'INVALID_CREDENTIALS' },
      });
      throw SeerError.fromCode('INVALID_CREDENTIALS');
    }

    // Credentials are valid. The contract only reveals a suspended profile after a valid
    // credential, so reset the failure bucket on this path too. There is no registered audit
    // action for a suspended sign-in (architecture 7.6 covers only auth.signin.success/failure/
    // delayed), so none is written here.
    await this.runtime.recordSignInSuccess(parsed.username, meta.address);

    const nowMs = this.runtime.now();
    if (
      user.deletion_effective_at !== null &&
      user.deletion_effective_at.getTime() <= nowMs
    ) {
      throw SeerError.fromCode('PROFILE_SUSPENDED');
    }

    const sessionToken = newSessionToken();
    const csrfToken = deriveCsrfToken(config.sessionServerKey, sessionToken);
    const tokenHash = hashToken(sessionToken);
    const csrfTokenHash = hashCsrfToken(csrfToken);
    const recoveryCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    const recoveryHashes = recoveryCodes.map((code) =>
      hashRecoveryCode(code, config.recoveryPepper),
    );
    const now = new Date(nowMs);
    const expiresAt = new Date(nowMs + SESSION_IDLE_MS);
    const absoluteExpiresAt = new Date(nowMs + SESSION_ABSOLUTE_MS);

    const result = await this.runtime.withAuthTx(async (client) => {
      const locked = await client.query<UserRow>(
        `SELECT id, username, reporting_currency, time_zone, preferences, created_at,
                deletion_requested_at, deletion_effective_at
           FROM users WHERE id = $1 FOR UPDATE`,
        [user.id],
      );
      const current = locked.rows[0] ?? user;
      if (
        current.deletion_effective_at !== null &&
        current.deletion_effective_at.getTime() <= nowMs
      ) {
        throw SeerError.fromCode('PROFILE_SUSPENDED');
      }

      let deletionCancelled = false;
      if (current.deletion_requested_at !== null) {
        try {
          await client.query(
            'UPDATE users SET deletion_requested_at = NULL, deletion_effective_at = NULL WHERE id = $1',
            [current.id],
          );
        } catch (error) {
          if (isSqlState(error, 'SE004')) {
            throw SeerError.fromCode('PROFILE_SUSPENDED');
          }
          throw error;
        }
        deletionCancelled = true;
        await client.query(
          `UPDATE recovery_codes SET revoked_at = $2
            WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
          [current.id, now],
        );
        await insertRecoveryCodes(client, current.id, recoveryHashes);
        await this.runtime.auditWithinTx(client, {
          action: 'privacy.deletion.cancel',
          targetType: 'user',
          actorId: current.id,
          targetId: current.id,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          addressHash,
          metadata: { reason_code: 'PASSWORD_SIGNIN' },
        });
      }

      const cancelled = await client.query<{ id: string }>(
        `UPDATE device_reset_requests
            SET status = 'CANCELLED', cancelled_at = $2, cancel_reason = 'PASSWORD_SIGNIN',
                cancelled_by_session_id = NULL
          WHERE user_id = $1 AND status = 'PENDING'
          RETURNING id`,
        [current.id, now],
      );
      for (const reset of cancelled.rows) {
        await this.runtime.auditWithinTx(client, {
          action: 'auth.device_reset.cancel',
          targetType: 'device_reset_request',
          actorId: current.id,
          targetId: reset.id,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          addressHash,
          metadata: { reason_code: 'PASSWORD_SIGNIN' },
        });
      }

      const session = await client.query<{ id: string }>(
        `INSERT INTO sessions (user_id, token_hash, csrf_token_hash, created_at, expires_at,
           absolute_expires_at, reauthenticated_at, last_seen_at)
         VALUES ($1, $2, $3, $4, $5, $6, $4, $4)
         RETURNING id`,
        [
          current.id,
          tokenHash,
          csrfTokenHash,
          now,
          expiresAt,
          absoluteExpiresAt,
        ],
      );
      const sessionId = session.rows[0]?.id;
      if (!sessionId) throw new Error('session insert returned no row');

      await this.runtime.auditWithinTx(client, {
        action: 'auth.signin.success',
        targetType: 'session',
        actorId: current.id,
        targetId: sessionId,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
        metadata: { method: 'PASSWORD' },
      });

      return {
        user: toUserDto(current),
        csrfToken,
        deletionCancelled,
        recoveryCodes: deletionCancelled ? recoveryCodes : null,
      };
    });

    return { result, sessionToken };
  }

  async recovery(body: unknown, meta: RequestMeta): Promise<RecoveryCodes> {
    const config = this.runtime.config();
    const addressHash = this.addressHash(meta.address);

    const block = await this.runtime.recoveryBlock(meta.address);
    if (block.blocked) {
      throw SeerError.rateLimited(block.retryAfterSeconds);
    }

    const parsed = parseRecoveryBody(body);
    const loaded = await this.runtime.withAuthTx(async (client) => {
      const users = await client.query<UserRow>(
        `SELECT id, username, password_hash, reporting_currency, time_zone, preferences,
                created_at, deletion_requested_at, deletion_effective_at
           FROM users WHERE lower(username) = lower($1)`,
        [parsed.username],
      );
      const user = users.rows[0] ?? null;
      if (user === null) {
        return { user: null, codes: [] as RecoveryCodeRow[] };
      }
      const codes = await client.query<RecoveryCodeRow>(
        `SELECT id, code_hash FROM recovery_codes
          WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL
          ORDER BY id`,
        [user.id],
      );
      return { user, codes: codes.rows };
    });

    const active = loaded.codes;
    const checks = Math.max(RECOVERY_CODE_COUNT, active.length);
    const dummyHash = this.getDummyRecoveryHash();
    let matchedId: string | null = null;
    for (let index = 0; index < checks; index += 1) {
      const entry = active[index];
      const codeHash = entry?.code_hash ?? dummyHash;
      const matched = verifyCode(parsed.recoveryCode, codeHash, config.recoveryPepper);
      if (matched && entry !== undefined) {
        matchedId = entry.id;
      }
    }

    if (loaded.user === null || matchedId === null) {
      await this.runtime.recordRecoveryFailure(parsed.username, meta.address);
      await this.bestEffortAudit({
        action: 'auth.recovery_code.failure',
        targetType: 'user',
        actorId: loaded.user?.id ?? null,
        targetId: loaded.user?.id ?? null,
        outcome: 'FAILURE',
        requestId: meta.requestId,
        addressHash,
        metadata: { reason_code: 'INVALID_CREDENTIALS' },
      });
      throw SeerError.fromCode('INVALID_CREDENTIALS');
    }

    const user = loaded.user;
    const normalizedPassword = assertNewPassword(
      parsed.newPassword,
      user.username,
      'newPassword',
    );
    const newPasswordHash = await this.hashPassword(normalizedPassword);
    const newCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    const newHashes = newCodes.map((code) =>
      hashRecoveryCode(code, config.recoveryPepper),
    );
    const now = new Date(this.runtime.now());

    await this.runtime.withAuthTx(async (client) => {
      const lockedCode = await client.query<{ id: string }>(
        `SELECT id FROM recovery_codes
          WHERE id = $1 AND user_id = $2 AND used_at IS NULL AND revoked_at IS NULL
          FOR UPDATE`,
        [matchedId, user.id],
      );
      if (lockedCode.rows.length === 0) {
        throw SeerError.fromCode('INVALID_CREDENTIALS');
      }

      await client.query('UPDATE recovery_codes SET used_at = $2 WHERE id = $1', [
        matchedId,
        now,
      ]);
      await client.query(
        `UPDATE recovery_codes SET revoked_at = $2
          WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
        [user.id, now],
      );
      await insertRecoveryCodes(client, user.id, newHashes);
      await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
        user.id,
        newPasswordHash,
      ]);
      await client.query(
        `UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.id, now],
      );
      await client.query(
        `UPDATE trusted_devices SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.id, now],
      );
      const cancelled = await client.query<{ id: string }>(
        `UPDATE device_reset_requests
            SET status = 'CANCELLED', cancelled_at = $2, cancel_reason = 'RECOVERY_CODE',
                cancelled_by_session_id = NULL
          WHERE user_id = $1 AND status = 'PENDING'
          RETURNING id`,
        [user.id, now],
      );
      for (const reset of cancelled.rows) {
        await this.runtime.auditWithinTx(client, {
          action: 'auth.device_reset.cancel',
          targetType: 'device_reset_request',
          actorId: user.id,
          targetId: reset.id,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          addressHash,
          metadata: { reason_code: 'RECOVERY_CODE' },
        });
      }
      await this.runtime.auditWithinTx(client, {
        action: 'auth.recovery_code.use',
        targetType: 'user',
        actorId: user.id,
        targetId: user.id,
        outcome: 'SUCCESS',
        requestId: meta.requestId,
        addressHash,
        metadata: { method: 'RECOVERY_CODE' },
      });
    });

    return { recoveryCodes: newCodes };
  }
}
