import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabasePools } from '../../db/index.js';

// Lane-local lazy DatabasePools instance (same pattern as IdempotencyService /
// DatabaseConnection): pools are created from role URLs on first use so compiling the module
// without database environment variables stays side-effect free, and closed on module destroy.
@Injectable()
export class LedgerDatabase implements OnModuleDestroy {
  private pools: DatabasePools | undefined;

  getPools(): DatabasePools {
    this.pools ??= DatabasePools.fromEnv();
    return this.pools;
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
