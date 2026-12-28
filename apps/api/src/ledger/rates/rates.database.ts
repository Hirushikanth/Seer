import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DATABASE_POOLS, type DatabasePools, type SharedDatabase } from '../../db/index.js';

// Rates module facade over the application's shared DatabasePools provider. Pools stay lazily
// created by SharedDatabasePools; the shared DatabaseModule owns shutdown. Writes run under
// app_user with RLS; rate-limit counters run under app_auth through the same holder.
@Injectable()
export class RatesDatabase {
  constructor(@Inject(DATABASE_POOLS) private readonly db: SharedDatabase) {}

  getPools(): DatabasePools {
    return this.db.getPools();
  }

  withAuthTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.db.withAuthTx(fn);
  }

  withUserTx<T>(userId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.db.withUserTx(userId, fn);
  }
}
