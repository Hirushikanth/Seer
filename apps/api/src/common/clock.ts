// Injectable clock for time-dependent services. Services take a Clock (epoch milliseconds) and
// never read Date.now() or SQL now() directly, so tests can freeze and advance time.
export type Clock = () => number;

export const systemClock: Clock = () => Date.now();

// Optional Nest DI token for the clock; providers can override it with a fixed test clock.
export const CLOCK = Symbol('SEER_CLOCK');

export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export function toDate(epochMs: number): Date {
  return new Date(epochMs);
}

// Whole-second Retry-After value: remaining time rounded up, never less than one second when
// something is still blocking (docs/planning/07-API-Contract.md section 6: Retry-After is the
// remaining wait in whole seconds).
export function retryAfterSeconds(diffMs: number): number {
  if (diffMs <= 0) return 0;
  return Math.max(1, Math.ceil(diffMs / SECOND_MS));
}
