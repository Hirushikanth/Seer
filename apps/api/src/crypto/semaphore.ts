// Concurrency permit gate for password hashing.
//
// Seer caps concurrent Argon2id computations per instance to avoid exhausting memory:
// docs/planning/07-API-Contract.md section 6 (rate-limit matrix, line 198: "2 concurrent
// Argon2id hashes per instance; 100 ms permit wait -> 429 with Retry-After: 1"),
// docs/planning/06-Implementation-Plan.md line 53, and PRD AUTH-2
// (docs/planning/01-PRD.md line 46: reject excess requests with 429 and Retry-After
// instead of exhausting memory).

export type PermitRelease = () => void;

// Thrown when a caller's permit wait exceeds its budget. The HTTP lane maps this to
// 429 RATE_LIMITED with `Retry-After: 1` (07-API-Contract.md section 6, line 198).
export class HashPermitExceededError extends Error {
  readonly retryAfterSeconds = 1;

  constructor() {
    super('Password hashing capacity is busy; retry shortly');
    this.name = 'HashPermitExceededError';
  }
}

interface Waiter {
  readonly resolve: (release: PermitRelease) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class Semaphore {
  readonly maxConcurrent: number;
  private active = 0;
  private readonly waiters: Waiter[] = [];

  constructor(maxConcurrent: number) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new RangeError('maxConcurrent must be a positive integer');
    }
    this.maxConcurrent = maxConcurrent;
  }

  get activeCount(): number {
    return this.active;
  }

  get waitingCount(): number {
    return this.waiters.length;
  }

  // Resolves with an idempotent release function. If no permit is available and the wait
  // would exceed `waitBudgetMs`, rejects with HashPermitExceededError. A zero budget means
  // the permit must be available immediately.
  acquire(waitBudgetMs: number): Promise<PermitRelease> {
    if (!Number.isFinite(waitBudgetMs) || waitBudgetMs < 0) {
      return Promise.reject(new RangeError('waitBudgetMs must be a non-negative finite number'));
    }
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve(this.createRelease());
    }
    if (waitBudgetMs === 0) {
      return Promise.reject(new HashPermitExceededError());
    }
    return new Promise<PermitRelease>((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index !== -1) {
            this.waiters.splice(index, 1);
          }
          reject(new HashPermitExceededError());
        }, waitBudgetMs),
      };
      this.waiters.push(waiter);
    });
  }

  async run<T>(task: () => Promise<T> | T, waitBudgetMs: number): Promise<T> {
    const release = await this.acquire(waitBudgetMs);
    try {
      return await task();
    } finally {
      release();
    }
  }

  private createRelease(): PermitRelease {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next === undefined) {
        this.active -= 1;
        return;
      }
      clearTimeout(next.timer);
      // Hand the permit directly to the next waiter; active count stays unchanged.
      next.resolve(this.createRelease());
    };
  }
}
