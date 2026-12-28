import { Inject, Injectable } from '@nestjs/common';
import { DATABASE_POOLS, type SharedDatabase } from '../db/index.js';
import { SUPPORTED_CURRENCY_ORDER, type CurrencyItem, type CurrencyList } from './meta.types.js';
import type { Currency } from '../auth/auth.types.js';

// Public reference data (docs/planning/07-API-Contract.md section 7 System and 8 CurrencyList).
// Public endpoints run under app_auth, which has SELECT on currencies. Pools are created lazily
// so compiling AppModule without database environment variables (unit tests) stays side-effect
// free.
@Injectable()
export class MetaService {
  constructor(@Inject(DATABASE_POOLS) private readonly db: SharedDatabase) {}

  async listCurrencies(): Promise<CurrencyList> {
    const rows = await this.db.withAuthTx(async (client) => {
      const result = await client.query<{ code: string; decimal_places: number }>(
        'SELECT code::text AS code, decimal_places FROM currencies',
      );
      return result.rows;
    });
    const order = new Map<string, number>(
      SUPPORTED_CURRENCY_ORDER.map((code, index) => [code, index]),
    );
    const items: CurrencyItem[] = rows
      .map((row) => ({
        code: row.code.trim() as Currency,
        decimalPlaces: Number(row.decimal_places),
      }))
      .sort((left, right) => {
        const leftRank = order.get(left.code) ?? Number.MAX_SAFE_INTEGER;
        const rightRank = order.get(right.code) ?? Number.MAX_SAFE_INTEGER;
        if (leftRank !== rightRank) return leftRank - rightRank;
        return left.code < right.code ? -1 : left.code > right.code ? 1 : 0;
      });
    return { items };
  }
}
