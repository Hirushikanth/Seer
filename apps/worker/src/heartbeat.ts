export const HEARTBEAT_PREFIX = 'Seer worker heartbeat';

export function formatHeartbeat(now: Date): string {
  return `${HEARTBEAT_PREFIX} at ${now.toISOString()}`;
}
