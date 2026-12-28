import { HashPermitExceededError, Semaphore } from './semaphore.js';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Semaphore', () => {
  it('runs at most two fake tasks at once and lets the third wait', async () => {
    const semaphore = new Semaphore(2);
    const gates = [deferred<number>(), deferred<number>(), deferred<number>()];
    const started: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const runs = gates.map((gate, index) =>
      semaphore.run(async () => {
        started.push(index);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const result = await gate.promise;
        inFlight -= 1;
        return result;
      }, 1000),
    );

    await tick();
    expect(started).toEqual([0, 1]);
    expect(semaphore.activeCount).toBe(2);
    expect(semaphore.waitingCount).toBe(1);
    expect(maxInFlight).toBe(2);

    gates[0]!.resolve(0);
    await expect(runs[0]).resolves.toBe(0);
    await tick();
    expect(started).toEqual([0, 1, 2]);
    expect(semaphore.activeCount).toBe(2);
    expect(semaphore.waitingCount).toBe(0);
    expect(maxInFlight).toBe(2);

    gates[1]!.resolve(1);
    gates[2]!.resolve(2);
    await expect(Promise.all(runs)).resolves.toEqual([0, 1, 2]);
    expect(semaphore.activeCount).toBe(0);
    expect(semaphore.waitingCount).toBe(0);
    expect(maxInFlight).toBe(2);
  });

  it('hands a released permit to the queued waiter without exceeding the cap', async () => {
    const semaphore = new Semaphore(2);
    const release1 = await semaphore.acquire(1000);
    const release2 = await semaphore.acquire(1000);
    let thirdResolved = false;
    const third = semaphore.acquire(1000).then((release) => {
      thirdResolved = true;
      return release;
    });

    await tick();
    expect(thirdResolved).toBe(false);
    expect(semaphore.activeCount).toBe(2);
    expect(semaphore.waitingCount).toBe(1);

    release1();
    const release3 = await third;
    expect(thirdResolved).toBe(true);
    expect(semaphore.activeCount).toBe(2);
    expect(semaphore.waitingCount).toBe(0);

    release3();
    expect(semaphore.activeCount).toBe(1);
    release2();
    expect(semaphore.activeCount).toBe(0);
  });

  it('rejects with HashPermitExceededError when the wait budget is exceeded', async () => {
    const semaphore = new Semaphore(2);
    const release1 = await semaphore.acquire(100);
    const release2 = await semaphore.acquire(100);

    let caught: unknown;
    try {
      await semaphore.acquire(20);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(HashPermitExceededError);
    expect((caught as HashPermitExceededError).retryAfterSeconds).toBe(1);
    expect((caught as Error).name).toBe('HashPermitExceededError');
    expect(semaphore.activeCount).toBe(2);
    expect(semaphore.waitingCount).toBe(0);

    release1();
    release2();
    expect(semaphore.activeCount).toBe(0);
  });

  it('rejects immediately with a zero wait budget when full', async () => {
    const semaphore = new Semaphore(1);
    const release = await semaphore.acquire(0);

    await expect(semaphore.acquire(0)).rejects.toBeInstanceOf(HashPermitExceededError);
    expect(semaphore.waitingCount).toBe(0);

    release();
    await expect(semaphore.run(() => 'permit available again', 0)).resolves.toBe(
      'permit available again',
    );
  });

  it('serves a waiter that gets a permit before its budget expires', async () => {
    const semaphore = new Semaphore(2);
    const release1 = await semaphore.acquire(100);
    const release2 = await semaphore.acquire(100);
    const pending = semaphore.acquire(500);
    const timer = setTimeout(() => release1(), 10);

    const release3 = await pending;
    clearTimeout(timer);
    expect(semaphore.activeCount).toBe(2);
    expect(semaphore.waitingCount).toBe(0);

    release3();
    release2();
    expect(semaphore.activeCount).toBe(0);
  });

  it('releases a permit after completion and after a failed task', async () => {
    const semaphore = new Semaphore(1);

    await expect(semaphore.run(async () => 'ok', 0)).resolves.toBe('ok');
    expect(semaphore.activeCount).toBe(0);

    await expect(
      semaphore.run(async () => {
        throw new Error('fake-task-failure');
      }, 0),
    ).rejects.toThrow('fake-task-failure');
    expect(semaphore.activeCount).toBe(0);

    await expect(semaphore.run(() => 'still usable', 0)).resolves.toBe('still usable');
    expect(semaphore.activeCount).toBe(0);
  });

  it('ignores a repeated release call', async () => {
    const semaphore = new Semaphore(1);
    const release = await semaphore.acquire(0);
    release();
    release();
    expect(semaphore.activeCount).toBe(0);
    await expect(semaphore.acquire(0)).resolves.toBeInstanceOf(Function);
    expect(semaphore.activeCount).toBe(1);
  });

  it('validates constructor and budget arguments', async () => {
    expect(() => new Semaphore(0)).toThrow(RangeError);
    expect(() => new Semaphore(-1)).toThrow(RangeError);
    expect(() => new Semaphore(1.5)).toThrow(RangeError);
    expect(() => new Semaphore(Number.NaN)).toThrow(RangeError);

    const semaphore = new Semaphore(1);
    await expect(semaphore.acquire(-1)).rejects.toBeInstanceOf(RangeError);
    await expect(semaphore.acquire(Number.POSITIVE_INFINITY)).rejects.toBeInstanceOf(RangeError);
  });
});
