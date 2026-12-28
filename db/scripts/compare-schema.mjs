// Compare two PostgreSQL 16 databases at the catalog + seed-data level.
// Used to prove that the hand-written Prisma migrations produce exactly the canonical Appendix A
// schema (schema/seer-v0.2.sql) for every object Prisma does not track in _prisma_migrations.
//
// Usage: node db/scripts/compare-schema.mjs <migrated-database-url> <canonical-database-url>
// Both databases must be freshly created in separate clusters and owned by the same role name.
// Provision runtime login roles only after this check: the comparison includes role memberships.
import pg from 'pg';

const [leftUrl, rightUrl] = process.argv.slice(2);
if (!leftUrl || !rightUrl) {
  console.error('Usage: node db/scripts/compare-schema.mjs <migrated-database-url> <canonical-database-url>');
  process.exit(2);
}

const CANONICAL_ROLES = ['app_user', 'app_auth', 'lifecycle_worker', 'eraser', 'audit_maintenance'];
const NOT_PRISMA = `c.relname <> '_prisma_migrations'`;

async function collect(url) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const q = async (sql, params) => (await client.query(sql, params)).rows;
  try {
    const version = (await q(`SELECT current_setting('server_version_num')::int AS n`))[0].n;
    if (version < 160000 || version >= 170000) throw new Error(`expected PostgreSQL 16, got server_version_num=${version}`);
    const data = {};

    data.columns = await q(`
      SELECT c.relname AS table_name, a.attnum, a.attname AS column_name,
             format_type(a.atttypid, a.atttypmod) AS column_type,
             a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS column_default,
             a.attidentity, a.attgenerated, a.attcollation::regcollation::text AS collation
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE c.relkind IN ('r', 'p') AND ${NOT_PRISMA}
      ORDER BY c.relname, a.attnum`);

    data.constraints = await q(`
      SELECT c.relname AS table_name, con.conname, con.contype, con.condeferrable, con.condeferred,
             con.convalidated, pg_get_constraintdef(con.oid) AS definition
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE ${NOT_PRISMA}
      ORDER BY c.relname, con.conname`);

    data.indexes = await q(`
      SELECT tablename, indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
      ORDER BY tablename, indexname`);

    data.triggers = await q(`
      SELECT c.relname AS table_name, t.tgname, pg_get_triggerdef(t.oid, true) AS definition, t.tgenabled
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE NOT t.tgisinternal AND ${NOT_PRISMA}
      ORDER BY c.relname, t.tgname`);

    data.functions = await q(`
      SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args,
             pg_get_function_result(p.oid) AS result, pg_get_functiondef(p.oid) AS definition,
             p.prosecdef, p.provolatile, p.proacl::text AS acl, pg_get_userbyid(p.proowner) AS owner
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
      ORDER BY p.proname, args`);

    data.relations = await q(`
      SELECT c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
             c.relacl::text AS acl, pg_get_userbyid(c.relowner) AS owner, c.relpersistence
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE c.relkind IN ('r', 'S', 'v', 'm', 'p') AND ${NOT_PRISMA}
      ORDER BY c.relkind, c.relname`);

    data.column_privileges = await q(`
      SELECT c.relname, a.attname, a.attacl::text AS acl
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE ${NOT_PRISMA} AND a.attacl IS NOT NULL
      ORDER BY c.relname, a.attname`);

    data.policies = await q(`
      SELECT tablename, policyname, permissive, roles::text AS roles, cmd, qual, with_check
      FROM pg_policies
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
      ORDER BY tablename, policyname`);

    data.sequences = await q(`
      SELECT sequencename, data_type::text AS data_type, start_value, min_value, max_value,
             increment_by, cycle, cache_size, last_value
      FROM pg_sequences
      WHERE schemaname = 'public'
      ORDER BY sequencename`);

    data.schema = await q(`
      SELECT nspname, pg_get_userbyid(nspowner) AS owner, nspacl::text AS acl
      FROM pg_namespace WHERE nspname = 'public'`);

    data.roles = await q(`
      SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication,
             rolbypassrls, rolconnlimit, rolconfig
      FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`, [CANONICAL_ROLES]);

    data.role_memberships = await q(`
      SELECT r.rolname AS role, m.rolname AS member, am.admin_option, am.inherit_option, am.set_option
      FROM pg_auth_members am
      JOIN pg_roles r ON r.oid = am.roleid
      JOIN pg_roles m ON m.oid = am.member
      WHERE r.rolname = ANY($1) OR m.rolname = ANY($1)
      ORDER BY 1, 2`, [CANONICAL_ROLES]);

    data.currencies = await q(`SELECT code, decimal_places FROM currencies ORDER BY code`);
    data.audit_event_types = await q(`SELECT action, target_type FROM audit_event_types ORDER BY action, target_type`);
    data.audit_metadata_keys = await q(`SELECT key FROM audit_metadata_keys ORDER BY key`);
    return data;
  } finally {
    await client.end();
  }
}

const [left, right] = await Promise.all([collect(leftUrl), collect(rightUrl)]);
let mismatches = 0;
for (const key of Object.keys(left)) {
  const a = JSON.stringify(left[key]);
  const b = JSON.stringify(right[key]);
  if (a === b) {
    console.log(`  ok   ${key} (${left[key].length})`);
    continue;
  }
  mismatches++;
  console.error(`  DIFF ${key}: migrated=${left[key].length} rows, canonical=${right[key].length} rows`);
  const leftLines = left[key].map((row) => JSON.stringify(row));
  const rightLines = right[key].map((row) => JSON.stringify(row));
  const rightSet = new Set(rightLines);
  const leftSet = new Set(leftLines);
  const onlyLeft = leftLines.filter((line) => !rightSet.has(line)).slice(0, 10);
  const onlyRight = rightLines.filter((line) => !leftSet.has(line)).slice(0, 10);
  for (const line of onlyLeft) console.error(`    migrated only:  ${line}`);
  for (const line of onlyRight) console.error(`    canonical only: ${line}`);
  if (onlyLeft.length === 0 && onlyRight.length === 0) {
    console.error('    same row set but different order or duplicate counts');
  }
}

if (mismatches > 0) {
  console.error(`\nSCHEMA PARITY FAILED (${mismatches} categories differ)`);
  process.exit(1);
}
console.log('SCHEMA PARITY OK: migrated schema matches canonical schema/seer-v0.2.sql in every compared category');
