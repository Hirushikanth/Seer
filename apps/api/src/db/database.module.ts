import {
  Global,
  Injectable,
  Module,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DATABASE_POOLS, DatabasePools, type AuthTxRunner } from './database-pools.js';

// Narrow shared surface injected by feature services. One SharedDatabasePools instance per Nest
// application owns the single shared DatabasePools holder and closes it when the application
// shuts down; services no longer create or close their own pools.
export interface SharedDatabase extends AuthTxRunner {
  getPools(): DatabasePools;
  withAuthTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T>;
  withUserTx<T>(userId: string, fn: (client: PoolClient) => Promise<T>): Promise<T>;
}

@Injectable()
export class SharedDatabasePools implements SharedDatabase, OnModuleDestroy {
  private pools: DatabasePools | undefined;

  getPools(): DatabasePools {
    this.pools ??= DatabasePools.fromEnv();
    return this.pools;
  }

  withAuthTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.getPools().withAuthTx(fn);
  }

  withUserTx<T>(userId: string, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.getPools().withUserTx(userId, fn);
  }

  async onModuleDestroy(): Promise<void> {
    const pools = this.pools;
    this.pools = undefined;
    if (pools) await pools.end();
  }
}

// Global shared database module: provides the single lazily-initialized DatabasePools holder.
// Imported by AppModule and feature modules (Nest deduplicates module instances).
@Global()
@Module({
  providers: [
    SharedDatabasePools,
    { provide: DATABASE_POOLS, useExisting: SharedDatabasePools },
  ],
  exports: [SharedDatabasePools, DATABASE_POOLS],
})
export class DatabaseModule {}
