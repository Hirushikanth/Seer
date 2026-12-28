import { Inject, Injectable } from '@nestjs/common';
import { HashPermitExceededError } from '../crypto/index.js';
import { HOUR_MS } from '../common/index.js';
import { SeerError } from '../common/errors/index.js';
import { DELETION_GRACE_MS, IDENTITY_RUNTIME } from './auth.constants.js';
import { loadDeletionLimitConfig } from './auth-limits.js';
import type {
  Deletion,
  IdentityRuntime,
  RequestMeta,
  SessionContext,
} from './auth.types.js';
import { withMappedDatabaseErrors } from './db-errors.js';
import { toIso } from './dto.js';
import { parseDeletionBody } from './validation.js';

// Deletion request limit (07-API-Contract.md section 6 "Deletion request or cancellation:
// 3 per user | Hour"). Window-only rule (no block column in the matrix), keyed by the verified
// user id and hashed by RateLimitCounter with HMAC-SHA-256. Blocked requests never increment.
export const DELETION_USER_SCOPE = 'profile.deletion.user.hour';

@Injectable()
export class ProfileDeletionService {
  private readonly deletionRule: {
    readonly scope: string;
    readonly limit: number;
    readonly windowMs: number;
  };

  constructor(@Inject(IDENTITY_RUNTIME) private readonly runtime: IdentityRuntime) {
    const limits = loadDeletionLimitConfig();
    this.deletionRule = {
      scope: DELETION_USER_SCOPE,
      limit: limits.userLimit,
      windowMs: HOUR_MS,
    };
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

  // POST /profile/deletion (Session + reauth, app_auth). Order: rate limit -> body/confirmation
  // validation -> password verification -> one transaction setting the 30-day grace fields and
  // revoking every session, trusted device and recovery code, audited as privacy.deletion.request
  // (07-API-Contract.md section 7 "Settings, export and deletion"; Architecture section 7.6).
  async requestDeletion(
    context: SessionContext,
    body: unknown,
    meta: RequestMeta,
  ): Promise<Deletion> {
    const decision = await this.runtime.rateLimit([
      { rule: this.deletionRule, subject: context.user.id },
    ]);
    if (!decision.allowed) {
      throw SeerError.rateLimited(decision.retryAfterSeconds);
    }

    const parsed = parseDeletionBody(body);

    const loaded = await this.runtime.withAuthTx(async (client) => {
      const result = await client.query<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = $1',
        [context.session.userId],
      );
      return result.rows[0] ?? null;
    });
    if (loaded === null) throw SeerError.fromCode('UNAUTHENTICATED');
    const ok = await this.verifyPassword(loaded.password_hash, parsed.password);
    if (!ok) throw SeerError.fromCode('INVALID_CREDENTIALS');

    const nowMs = this.runtime.now();
    const now = new Date(nowMs);
    const effectiveAt = new Date(nowMs + DELETION_GRACE_MS);
    const addressHash = this.runtime.addressHash(meta.address);
    const userId = context.session.userId;

    await withMappedDatabaseErrors(() =>
      this.runtime.withAuthTx(async (client) => {
        const locked = await client.query<{ id: string }>(
          'SELECT id FROM users WHERE id = $1 FOR UPDATE',
          [userId],
        );
        if (locked.rows.length === 0) throw SeerError.fromCode('UNAUTHENTICATED');

        // guard_user SE005 rejects overwriting an already pending request; mapDatabaseError maps
        // it to 409 DELETION_STATE_CONFLICT (and SE004 to 409 DELETION_GRACE_ENDED).
        await client.query(
          `UPDATE users
              SET deletion_requested_at = $2, deletion_effective_at = $3
            WHERE id = $1`,
          [userId, now, effectiveAt],
        );
        await client.query(
          'UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL',
          [userId, now],
        );
        await client.query(
          'UPDATE trusted_devices SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL',
          [userId, now],
        );
        await client.query(
          `UPDATE recovery_codes SET revoked_at = $2
            WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`,
          [userId, now],
        );
        await this.runtime.auditWithinTx(client, {
          action: 'privacy.deletion.request',
          targetType: 'user',
          actorId: userId,
          targetId: userId,
          outcome: 'SUCCESS',
          requestId: meta.requestId,
          addressHash,
          metadata: { scope: 'profile_deletion' },
        });
      }),
    );

    return { requestedAt: toIso(now), effectiveAt: toIso(effectiveAt) };
  }
}
