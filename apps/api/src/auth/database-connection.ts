import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabasePools } from '../db/index.js';

// Injectable wrapper around the lane's DatabasePools. Pools are created lazily on the first
// database call so compiling AppModule without environment variables (unit tests) never fails;
// production bootstrap validates API config before listening, and the first auth request creates
// the pools from the five role URLs.
@Injectable()
export class DatabaseConnection implements OnModuleDestroy {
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
