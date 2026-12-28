import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DATABASE_POOLS, type DatabasePools, type SharedDatabase } from '../../db/index.js';

// Transactions/drafts facade over the application's shared DatabasePools provider: pools are
// created lazily on first use by SharedDatabasePools and closed once by DatabaseModule.
@Injectable()
export class LedgerDatabase {
  constructor(@Inject(DATABASE_POOLS) private readonly db: SharedDatabase) {}

  getPools(): DatabasePools {
    return this.db.getPools();
  }

  withUserTx<T>(userId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.db.withUserTx(userId, fn);
  }
}
