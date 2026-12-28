import { Inject, Injectable } from '@nestjs/common';
import type { UserDtoRow } from '../auth/auth.types.js';
import { toUserDto } from '../auth/dto.js';
import { SeerError } from '../common/errors/index.js';
import { DATABASE_POOLS, type SharedDatabase } from '../db/index.js';
import type { User } from './settings.types.js';
import { parseSettingsUpdate, validationFailed } from './settings.validation.js';

const USER_SETTINGS_COLUMNS = `id::text AS id, username, reporting_currency, time_zone,
       preferences, created_at`;

@Injectable()
export class SettingsService {
  constructor(@Inject(DATABASE_POOLS) private readonly db: SharedDatabase) {}

  async get(userId: string): Promise<User> {
    return this.db.withUserTx(userId, async (client) => {
      const result = await client.query<UserDtoRow>(
        `SELECT ${USER_SETTINGS_COLUMNS}
           FROM users
          WHERE id = $1`,
        [userId],
      );
      const row = result.rows[0];
      if (row === undefined) throw SeerError.fromCode('NOT_FOUND');
      return toUserDto(row);
    });
  }

  async update(userId: string, body: unknown): Promise<User> {
    const parsed = parseSettingsUpdate(body);
    return this.db.withUserTx(userId, async (client) => {
      if (parsed.reportingCurrency !== undefined) {
        const currency = await client.query<{ code: string }>(
          'SELECT code::text AS code FROM currencies WHERE code = $1::char(3)',
          [parsed.reportingCurrency],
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
      }

      const preferences = parsed.preferences;
      if (
        preferences !== undefined &&
        preferences.defaultAccountId !== undefined &&
        preferences.defaultAccountId !== null
      ) {
        // RLS scopes accounts to the session user; a missing or foreign-owned account is 404
        // NOT_FOUND per the contract's referenced-ID rule.
        const account = await client.query<{ id: string }>(
          'SELECT id::text AS id FROM accounts WHERE id = $1::uuid',
          [preferences.defaultAccountId],
        );
        if (account.rows.length === 0) throw SeerError.fromCode('NOT_FOUND');
      }

      const assignments: string[] = [];
      const values: unknown[] = [userId];
      if (parsed.reportingCurrency !== undefined) {
        values.push(parsed.reportingCurrency);
        assignments.push(`reporting_currency = $${String(values.length)}`);
      }
      if (parsed.timeZone !== undefined) {
        values.push(parsed.timeZone);
        assignments.push(`time_zone = $${String(values.length)}`);
      }
      if (preferences !== undefined) {
        values.push(JSON.stringify(preferences));
        assignments.push(`preferences = preferences || $${String(values.length)}::jsonb`);
      }
      if (assignments.length === 0) {
        throw validationFailed([
          { path: 'body', code: 'MIN_PROPERTIES', message: 'Provide at least one setting to update.' },
        ]);
      }

      const result = await client.query<UserDtoRow>(
        `UPDATE users
            SET ${assignments.join(', ')}
          WHERE id = $1
          RETURNING ${USER_SETTINGS_COLUMNS}`,
        values,
      );
      const row = result.rows[0];
      if (row === undefined) throw SeerError.fromCode('NOT_FOUND');
      return toUserDto(row);
    });
  }
}
