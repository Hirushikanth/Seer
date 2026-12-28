// Load a plain SQL file (for example the canonical schema/seer-v0.2.sql) into an empty database.
// Usage: node db/scripts/load-sql.mjs <database-url> <path-to-sql-file>
import { readFileSync } from 'node:fs';
import pg from 'pg';

const [url, file] = process.argv.slice(2);
if (!url || !file) {
  console.error('Usage: node db/scripts/load-sql.mjs <database-url> <path-to-sql-file>');
  process.exit(2);
}

const sql = readFileSync(file, 'utf8');
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(sql);
  console.log(`Loaded ${file} (${sql.split('\n').length} lines, ${Buffer.byteLength(sql)} bytes)`);
} finally {
  await client.end();
}
