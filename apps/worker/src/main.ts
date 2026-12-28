import { formatHeartbeat } from './heartbeat.js';

// Placeholder entrypoint: the M0 worker logs one startup heartbeat and exits cleanly.
// Scheduled jobs (rate fetch, retention purges, erasure lifecycle) arrive in later milestones.
console.log(formatHeartbeat(new Date()));
