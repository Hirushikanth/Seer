import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabasePools } from '../../db/index.js';

// Own lazy DatabasePools instance for the rates module, following the idempotency module pattern:
// pools are created on the first database call (so compiling the module without database env
// stays side-effect free) and closed on module destroy. Writes run under app_user with RLS;
// rate-limit counters run under app_auth through the same pool holder.
@Injectable()
export class RatesDatabase implements OnModuleDestroy {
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
