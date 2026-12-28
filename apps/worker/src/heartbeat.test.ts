import { assert, date, property } from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatHeartbeat, HEARTBEAT_PREFIX } from './heartbeat.js';

describe('formatHeartbeat', () => {
  it('formats a startup heartbeat with an ISO 8601 UTC timestamp', () => {
    const now = new Date('2026-12-28T00:00:00.000Z');

    expect(formatHeartbeat(now)).toBe('Seer worker heartbeat at 2026-12-28T00:00:00.000Z');
  });

  it('always produces a single line with the prefix and timestamp', async () => {
    await assert(
      property(
        date({
          min: new Date('2000-01-01T00:00:00.000Z'),
          max: new Date('2100-01-01T00:00:00.000Z'),
          noInvalidDate: true,
        }),
        (now) => {
          const line = formatHeartbeat(now);

          expect(line).toBe(`${HEARTBEAT_PREFIX} at ${now.toISOString()}`);
          expect(line).not.toContain('\n');
        },
      ),
    );
  });
});
