import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'prisma/config';

// Load the repository-root .env for local development when it exists. Variables already present in
// the process environment (CI, production) always win; process.loadEnvFile does not overwrite them.
const rootEnvFile = resolve(import.meta.dirname, '../.env');
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

// Owner/migration credential only. Runtime logins are provisioned separately and never run migrations.
const databaseUrl = process.env.DATABASE_URL;

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  // Omit the datasource when DATABASE_URL is absent so `prisma generate` works in builds without a database.
  datasource: databaseUrl ? { url: databaseUrl } : {},
});
