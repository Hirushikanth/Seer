import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

let loaded = false;

// Load the repository-root .env for local development when it exists (same approach as
// db/prisma7.config.ts). Variables already present in the process environment (CI, production)
// always win; process.loadEnvFile does not overwrite them.
export function loadRootEnvFile(): void {
  if (loaded) return;
  loaded = true;
  const rootEnvFile = resolve(import.meta.dirname, '../../../../.env');
  if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);
}
