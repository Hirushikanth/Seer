// Seer V0.2 multi-session concurrency and isolation tests.
//
// Requires a real PostgreSQL 16 server and an EMPTY database. It is deliberately separate
// from run.js: run.js runs the single-connection 187-assertion suite, while this file
// opens two or more connections and makes them block on each other's row locks so the
// races named in docs/planning/06-Implementation-Plan.md section M0 are actually exercised.
//
//   DATABASE_URL=postgres://postgres:seer@127.0.0.1:55432/seer_conc \
//     node schema/tests/concurrency.js
//
// The script loads schema/seer-v0.2.sql itself; it refuses a non-empty database.
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const uid = () => crypto.randomUUID();
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required; point it at an empty PostgreSQL 16 database.');
  process.exit(2);
}

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS - ${name}`);
  } catch (e) {
    failed++;
    const msg = (e && e.message ? e.message : String(e)).split('\n')[0].slice(0, 220);
    console.log(`FAIL - ${name} :: ${msg}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function open() {
  const c = new Client({ connectionString: url });
  await c.connect();
  c.q = async (sql, params) => (await c.query(sql, params)).rows;
  c.pid = async () => (await c.q('SELECT pg_backend_pid() AS pid'))[0].pid;
  return c;
}

const attempt = (p) => p.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));

async function closeAll(...clients) {
  for (const c of clients) {
    try { await c.end(); } catch {}
  }
}

// Literal SET LOCAL ROLE statements from a closed whitelist (never string-built; see
// semgrep/prisma-security.yml seer-sql-unsafe-role-concatenation).
const SET_LOCAL_ROLE_SQL = Object.freeze({
  app_user: 'SET LOCAL ROLE app_user',
  app_auth: 'SET LOCAL ROLE app_auth',
  lifecycle_worker: 'SET LOCAL ROLE lifecycle_worker',
  eraser: 'SET LOCAL ROLE eraser',
  audit_maintenance: 'SET LOCAL ROLE audit_maintenance',
});

async function beginAs(c, role, userId) {
  await c.query('BEGIN');
  await c.query(SET_LOCAL_ROLE_SQL[role]);
  if (userId) await c.query(`SET LOCAL app.user_id = '${userId}'`);
}

// Polls pg_stat_activity until `pid` is actually waiting on a row/transaction lock.
// This makes the interleaving deterministic instead of relying on fixed sleeps.
async function waitForLock(observer, pid, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const rows = await observer.q(
      `SELECT wait_event_type, state FROM pg_stat_activity WHERE pid = $1`, [pid]);
    if (rows[0] && rows[0].wait_event_type === 'Lock') return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for backend pid ${pid} to block on a lock`);
}

(async () => {
  const admin = await open();
  try {
    const exists = await admin.q(`SELECT to_regclass('public.currencies') AS t`);
    if (exists[0].t) {
      throw new Error('Database is not empty. Create an empty database for this suite.');
    }
    await admin.query(fs.readFileSync(path.join(__dirname, '..', 'seer-v0.2.sql'), 'utf8'));

    async function mkUser(username) {
      const id = uid();
      await admin.q(
        `INSERT INTO users (id, username, password_hash, reporting_currency, adult_attested_at, terms_version, privacy_notice_version)
         VALUES ($1, $2, 'hash', 'LKR', now(), '2026-12-26', '2026-12-26')`,
        [id, username]);
      return id;
    }

    async function mkAccount(userId, name) {
      const id = uid();
      await admin.q(
        `INSERT INTO accounts (id, user_id, name, type, currency) VALUES ($1, $2, $3, 'CASH', 'LKR')`,
        [id, userId, name]);
      const la = (await admin.q(
        `SELECT id FROM ledger_accounts WHERE user_id = $1 AND account_id = $2`, [userId, id]))[0].id;
      return { id, la };
    }

    async function mkCategory(userId, name, kind) {
      const cat = uid();
      await admin.q(
        `INSERT INTO categories (id, user_id, name, kind) VALUES ($1, $2, $3, $4)`,
        [cat, userId, name, kind]);
      const la = uid();
      await admin.q(
        `INSERT INTO ledger_accounts (id, user_id, kind, currency, category_id) VALUES ($1, $2, 'CATEGORY', 'LKR', $3)`,
        [la, userId, cat]);
      return { cat, la };
    }

    async function draftTx(txid, { userId, type, date = '2026-01-15', postings, originalId = null, correctionId = null, correctionRole = null }) {
      await admin.q(
        `INSERT INTO transactions (id, user_id, type, status, effective_date, original_transaction_id, correction_id, correction_role)
         VALUES ($1, $2, $3, 'DRAFT', $4, $5, $6, $7)`,
        [txid, userId, type, date, originalId, correctionId, correctionRole]);
      for (const p of postings) {
        await admin.q(
          `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
           VALUES ($1, $2, $3, $4, $5)`,
          [userId, txid, p.ledger, String(p.amount), p.currency || 'LKR']);
      }
    }

    async function postDraft(txid, userId) {
      await admin.q(`UPDATE transactions SET status = 'POSTED' WHERE id = $1 AND user_id = $2`, [txid, userId]);
    }

    async function seedExpense(username, amount) {
      const userId = await mkUser(username);
      const account = await mkAccount(userId, 'Cash');
      const category = await mkCategory(userId, 'Food', 'EXPENSE');
      const txid = uid();
      await draftTx(txid, {
        userId, type: 'EXPENSE',
        postings: [{ ledger: account.la, amount: -Number(amount) }, { ledger: category.la, amount: Number(amount) }],
      });
      await postDraft(txid, userId);
      return { userId, account, category, txid };
    }

    // Session A posts one draft while holding the lock its trigger takes on the original
    // transaction. Session B tries to post the competing draft and blocks. Once A commits,
    // B must be rejected by the guard/unique index.
    async function racePost(a, b, pidB, txA, txB, userId) {
      await beginAs(a, 'app_user', userId);
      const ra = await a.query(
        `UPDATE transactions SET status = 'POSTED' WHERE id = $1 AND user_id = $2`, [txA, userId]);
      assert(ra.rowCount === 1, `first poster updated ${ra.rowCount} rows`);

      await beginAs(b, 'app_user', userId);
      const pB = attempt(b.query(
        `UPDATE transactions SET status = 'POSTED' WHERE id = $1 AND user_id = $2`, [txB, userId]));
      await waitForLock(admin, pidB);
      await a.query('COMMIT');
      const resB = await pB;
      if (resB.ok) await b.query('COMMIT').catch(() => {});
      else await b.query('ROLLBACK').catch(() => {});
      return resB;
    }

    // ---------- 1. simultaneous reversals ----------
    await check('two simultaneous posted reversals of one expense: one succeeds, the other is rejected', async () => {
      const { userId, account, category, txid: orig } = await seedExpense('alice', 1000);
      const revA = uid(), revB = uid();
      const postings = [
        { ledger: account.la, amount: 1000 },
        { ledger: category.la, amount: -1000 },
      ];
      await draftTx(revA, { userId, type: 'REVERSAL', originalId: orig, postings });
      await draftTx(revB, { userId, type: 'REVERSAL', originalId: orig, postings });

      const a = await open(), b = await open();
      try {
        const pidB = await b.pid();
        const resB = await racePost(a, b, pidB, revA, revB, userId);
        assert(!resB.ok, 'second reversal unexpectedly committed');
        const posted = await admin.q(
          `SELECT count(*)::int AS n FROM transactions
           WHERE user_id = $1 AND original_transaction_id = $2 AND type = 'REVERSAL' AND status = 'POSTED'`,
          [userId, orig]);
        assert(posted[0].n === 1, `expected one posted reversal, got ${posted[0].n}`);
      } finally {
        await closeAll(a, b);
      }
    });

    // ---------- 2. simultaneous linked refunds ----------
    await check('two simultaneous linked refunds on one purchase: the per-category cap rejects the second', async () => {
      const { userId, account, category, txid: orig } = await seedExpense('bob', 1000);
      const refA = uid(), refB = uid();
      const postings = [
        { ledger: account.la, amount: 600 },
        { ledger: category.la, amount: -600 },
      ];
      await draftTx(refA, { userId, type: 'REFUND', originalId: orig, postings });
      await draftTx(refB, { userId, type: 'REFUND', originalId: orig, postings });

      const a = await open(), b = await open();
      try {
        const pidB = await b.pid();
        const resB = await racePost(a, b, pidB, refA, refB, userId);
        assert(!resB.ok, 'second linked refund unexpectedly committed');
        assert(/exceeds the remaining amount/.test(resB.error.message),
          `unexpected rejection: ${resB.error.message}`);
        const posted = await admin.q(
          `SELECT count(*)::int AS n FROM transactions
           WHERE user_id = $1 AND original_transaction_id = $2 AND type = 'REFUND' AND status = 'POSTED'`,
          [userId, orig]);
        assert(posted[0].n === 1, `expected one posted refund, got ${posted[0].n}`);
      } finally {
        await closeAll(a, b);
      }
    });

    // ---------- 2b. posting vs archiving an account ----------
    await check('posting commits before an archive attempt: archive is rejected for a non-zero balance', async () => {
      const userId = await mkUser('olivia');
      const account = await mkAccount(userId, 'Olivia Cash');
      const category = await mkCategory(userId, 'Olivia Food', 'EXPENSE');
      const draft = uid();
      await draftTx(draft, {
        userId, type: 'EXPENSE',
        postings: [{ ledger: account.la, amount: -250 }, { ledger: category.la, amount: 250 }],
      });

      const p = await open(), a = await open();
      try {
        const pidA = await a.pid();
        await beginAs(p, 'app_user', userId);
        const posted = await p.query(
          `UPDATE transactions SET status = 'POSTED' WHERE id = $1 AND user_id = $2`, [draft, userId]);
        assert(posted.rowCount === 1, 'posting failed');
        await beginAs(a, 'app_user', userId);
        const pA = attempt(a.query(
          `UPDATE accounts SET status = 'ARCHIVED' WHERE id = $1 AND user_id = $2`, [account.id, userId]));
        await waitForLock(admin, pidA);
        await p.query('COMMIT');
        const resA = await pA;
        await a.query('ROLLBACK').catch(() => {});
        assert(!resA.ok && /zero balance/.test(resA.error.message),
          `archive result: ${resA.ok ? 'committed' : resA.error.message}`);
      } finally {
        await closeAll(p, a);
      }
    });

    await check('archive commits before a posting: the waiting posting is rejected as archived', async () => {
      const userId = await mkUser('peter');
      const account = await mkAccount(userId, 'Peter Cash');
      const category = await mkCategory(userId, 'Peter Food', 'EXPENSE');
      const draft = uid();
      await draftTx(draft, {
        userId, type: 'EXPENSE',
        postings: [{ ledger: account.la, amount: -50 }, { ledger: category.la, amount: 50 }],
      });

      const a = await open(), p = await open();
      try {
        const pidP = await p.pid();
        await beginAs(a, 'app_user', userId);
        const archived = await a.query(
          `UPDATE accounts SET status = 'ARCHIVED' WHERE id = $1 AND user_id = $2`, [account.id, userId]);
        assert(archived.rowCount === 1, 'archive failed');
        await beginAs(p, 'app_user', userId);
        const pP = attempt(p.query(
          `UPDATE transactions SET status = 'POSTED' WHERE id = $1 AND user_id = $2`, [draft, userId]));
        await waitForLock(admin, pidP);
        await a.query('COMMIT');
        const resP = await pP;
        await p.query('ROLLBACK').catch(() => {});
        const status = await admin.q(`SELECT status FROM accounts WHERE id = $1`, [account.id]);
        assert(!resP.ok && /archived account/.test(resP.error.message),
          `posting result: ${resP.ok ? 'committed' : resP.error.message}`);
        assert(status[0].status === 'ARCHIVED', `account status ${status[0].status}`);
      } finally {
        await closeAll(a, p);
      }
    });

    // ---------- 3. correction racing a standalone reversal ----------
    await check('a correction racing a standalone reversal: the correction commits, the standalone reversal is rejected', async () => {
      const { userId, account, category, txid: orig } = await seedExpense('carol', 500);
      const standalone = uid();
      await draftTx(standalone, {
        userId, type: 'REVERSAL', originalId: orig,
        postings: [{ ledger: account.la, amount: 500 }, { ledger: category.la, amount: -500 }],
      });
      const corrId = uid(), revId = uid(), replId = uid();

      const a = await open(), b = await open();
      try {
        const pidB = await b.pid();
        await beginAs(a, 'app_user', userId);
        await a.query(
          `INSERT INTO corrections (id, user_id, original_transaction_id, reversal_transaction_id, replacement_transaction_id)
           VALUES ($1, $2, $3, $4, $5)`, [corrId, userId, orig, revId, replId]);
        await a.query(
          `INSERT INTO transactions (id, user_id, type, status, effective_date, original_transaction_id, correction_id, correction_role)
           VALUES ($1, $2, 'REVERSAL', 'DRAFT', '2026-01-15', $3, $4, 'REVERSAL')`,
          [revId, userId, orig, corrId]);
        await a.query(
          `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
           VALUES ($1, $2, $3, 500, 'LKR'), ($1, $2, $4, -500, 'LKR')`,
          [userId, revId, account.la, category.la]);
        await a.query(
          `INSERT INTO transactions (id, user_id, type, status, effective_date, correction_id, correction_role)
           VALUES ($1, $2, 'EXPENSE', 'DRAFT', '2026-01-20', $3, 'REPLACEMENT')`,
          [replId, userId, corrId]);
        await a.query(
          `INSERT INTO postings (user_id, transaction_id, ledger_account_id, amount, currency)
           VALUES ($1, $2, $3, -500, 'LKR'), ($1, $2, $4, 500, 'LKR')`,
          [userId, replId, account.la, category.la]);
        const postedRev = await a.query(
          `UPDATE transactions SET status = 'POSTED' WHERE id = $1 AND user_id = $2`, [revId, userId]);
        assert(postedRev.rowCount === 1, 'correction reversal did not post');

        await beginAs(b, 'app_user', userId);
        const pB = attempt(b.query(
          `UPDATE transactions SET status = 'POSTED' WHERE id = $1 AND user_id = $2`, [standalone, userId]));
        await waitForLock(admin, pidB);

        const postedRepl = await a.query(
          `UPDATE transactions SET status = 'POSTED' WHERE id = $1 AND user_id = $2`, [replId, userId]);
        assert(postedRepl.rowCount === 1, 'correction replacement did not post');
        await a.query('COMMIT');

        const resB = await pB;
        if (resB.ok) await b.query('COMMIT').catch(() => {});
        else await b.query('ROLLBACK').catch(() => {});
        assert(!resB.ok, 'standalone reversal committed against a correction');

        const posted = await admin.q(
          `SELECT count(*)::int AS n FROM transactions
           WHERE user_id = $1 AND original_transaction_id = $2 AND type = 'REVERSAL' AND status = 'POSTED'`,
          [userId, orig]);
        assert(posted[0].n === 1, `expected one posted reversal, got ${posted[0].n}`);
        const corr = await admin.q(
          `SELECT count(*)::int AS n FROM corrections WHERE user_id = $1 AND original_transaction_id = $2`,
          [userId, orig]);
        assert(corr[0].n === 1, 'correction row missing');
      } finally {
        await closeAll(a, b);
      }
    });

    // ---------- 4. duplicate idempotency key ----------
    await check('two concurrent requests with one idempotency key: one insert wins, the duplicate gets a unique violation', async () => {
      const userId = await mkUser('dave');
      const key = `race-${uid()}`;
      const a = await open(), b = await open();
      try {
        const pidB = await b.pid();
        await beginAs(a, 'app_user', userId);
        await a.query(
          `INSERT INTO idempotency_keys (user_id, scope, key, request_hash, response_status, resource_id, response_body)
           VALUES ($1, 'transactions.create', $2, $3, 201, NULL, '{}'::jsonb)`,
          [userId, key, Buffer.from('h1')]);

        await beginAs(b, 'app_user', userId);
        const pB = attempt(b.query(
          `INSERT INTO idempotency_keys (user_id, scope, key, request_hash, response_status, resource_id, response_body)
           VALUES ($1, 'transactions.create', $2, $3, 201, NULL, '{}'::jsonb)`,
          [userId, key, Buffer.from('h2')]));
        await waitForLock(admin, pidB);
        await a.query('COMMIT');

        const resB = await pB;
        assert(!resB.ok, 'duplicate idempotency insert succeeded');
        assert(resB.error.code === '23505', `expected unique violation, got ${resB.error.code}`);
        await b.query('ROLLBACK').catch(() => {});

        const rows = await admin.q(
          `SELECT request_hash, response_status FROM idempotency_keys
           WHERE user_id = $1 AND scope = 'transactions.create' AND key = $2`, [userId, key]);
        assert(rows.length === 1 && rows[0].response_status === 201 &&
          Buffer.compare(rows[0].request_hash, Buffer.from('h1')) === 0,
          `stored idempotency row mismatch: ${JSON.stringify(rows)}`);
      } finally {
        await closeAll(a, b);
      }
    });

    async function seedDeviceReset(username) {
      const userId = await mkUser(username);
      const deviceId = uid();
      await admin.q(
        `INSERT INTO trusted_devices (id, user_id, name, platform, token_hash, expires_at)
         VALUES ($1, $2, 'Laptop', 'Firefox', $3, now() + interval '90 days')`,
        [deviceId, userId, Buffer.from(`dev-${deviceId}`)]);
      const sessId = uid();
      await admin.q(
        `INSERT INTO sessions (id, user_id, device_id, token_hash, csrf_token_hash, created_at, expires_at, absolute_expires_at, reauthenticated_at)
         VALUES ($1, $2, $3, $4, $5, now() - interval '4 days', now() + interval '7 days', now() + interval '30 days', now())`,
        [sessId, userId, deviceId, Buffer.from(`ses-${sessId}`), Buffer.from(`csrf-${sessId}`)]);
      await admin.q(
        `INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1, $2)`,
        [userId, Buffer.from(`code-${userId}`)]);
      const req = uid();
      await admin.q(
        `INSERT INTO device_reset_requests (id, user_id, device_id, created_at, effective_at, expires_at)
         VALUES ($1, $2, $3, now() - interval '3 days', now() - interval '1 day', now() + interval '6 days')`,
        [req, userId, deviceId]);
      return { userId, deviceId, sessId, req };
    }

    // ---------- 5. simultaneous device-reset completion ----------
    await check('two simultaneous device-reset completions: exactly one completes and revokes sessions, devices and codes', async () => {
      const { userId, req } = await seedDeviceReset('erin');
      const a = await open(), b = await open();
      const completeSql = `UPDATE device_reset_requests SET status = 'COMPLETED', completed_at = now()
                           WHERE id = $1 AND status = 'PENDING' RETURNING id`;
      const revoke = async (c) => {
        await c.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
        await c.query(`UPDATE trusted_devices SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
        await c.query(`UPDATE recovery_codes SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND used_at IS NULL`, [userId]);
      };
      try {
        await beginAs(a, 'app_auth', userId);
        const ra = await a.query(completeSql, [req]);
        assert(ra.rowCount === 1, 'first completion updated no row');

        await beginAs(b, 'app_auth', userId);
        const pidB = await b.pid();
        const pB = attempt(b.query(completeSql, [req]));
        await waitForLock(admin, pidB);

        await revoke(a);
        await a.query('COMMIT');
        const resB = await pB;
        assert(resB.ok, `second completion errored: ${resB.error && resB.error.message}`);
        assert(resB.value.rowCount === 0, `second completion updated ${resB.value.rowCount} rows`);
        await revoke(b);
        await b.query('COMMIT');

        const state = await admin.q(
          `SELECT d.status,
                  (SELECT count(*)::int FROM sessions s WHERE s.user_id = d.user_id AND s.revoked_at IS NULL) AS sessions,
                  (SELECT count(*)::int FROM trusted_devices t WHERE t.user_id = d.user_id AND t.revoked_at IS NULL) AS devices,
                  (SELECT count(*)::int FROM recovery_codes r WHERE r.user_id = d.user_id AND r.revoked_at IS NULL) AS codes
           FROM device_reset_requests d WHERE d.id = $1`, [req]);
        assert(state[0].status === 'COMPLETED' && state[0].sessions === 0 && state[0].devices === 0 && state[0].codes === 0,
          `unexpected state: ${JSON.stringify(state[0])}`);
      } finally {
        await closeAll(a, b);
      }
    });

    await check('device-reset completion racing cancellation: the completion wins and the cancellation touches no row', async () => {
      const { userId, sessId, req } = await seedDeviceReset('frank');
      const a = await open(), b = await open();
      try {
        await beginAs(a, 'app_auth', userId);
        const ra = await a.query(
          `UPDATE device_reset_requests SET status = 'COMPLETED', completed_at = now()
           WHERE id = $1 AND status = 'PENDING' RETURNING id`, [req]);
        assert(ra.rowCount === 1, 'completion updated no row');

        await beginAs(b, 'app_auth', userId);
        const pidB = await b.pid();
        const pB = attempt(b.query(
          `UPDATE device_reset_requests
           SET status = 'CANCELLED', cancelled_at = now(), cancel_reason = 'REAUTH_SESSION', cancelled_by_session_id = $2
           WHERE id = $1 AND status = 'PENDING' RETURNING id`, [req, sessId]));
        await waitForLock(admin, pidB);

        await a.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
        await a.query('COMMIT');

        const resB = await pB;
        assert(resB.ok, `cancellation errored instead of touching no row: ${resB.error && resB.error.message}`);
        assert(resB.value.rowCount === 0, `cancellation updated ${resB.value.rowCount} rows`);
        await b.query('COMMIT');

        const state = await admin.q(
          `SELECT status, completed_at IS NOT NULL AS completed FROM device_reset_requests WHERE id = $1`, [req]);
        assert(state[0].status === 'COMPLETED' && state[0].completed === true,
          `unexpected state: ${JSON.stringify(state[0])}`);
      } finally {
        await closeAll(a, b);
      }
    });

    // ---------- 6. deletion cancellation racing the lifecycle worker ----------
    async function mkDeletingUser(username) {
      const id = uid();
      await admin.q(
        `INSERT INTO users (id, username, password_hash, reporting_currency, adult_attested_at, terms_version, privacy_notice_version,
                            deletion_requested_at, deletion_effective_at)
         VALUES ($1, $2, 'hash', 'LKR', now(), '2026-12-26', '2026-12-26',
                 now() - interval '31 days', now() - interval '1 day')`,
        [id, username]);
      return id;
    }
    const DUE_SCAN = `SELECT id FROM users
                      WHERE id = $1 AND deletion_requested_at IS NOT NULL
                        AND deletion_effective_at <= clock_timestamp()
                      FOR UPDATE SKIP LOCKED`;
    const CANCEL_SQL = `UPDATE users SET deletion_requested_at = NULL, deletion_effective_at = NULL WHERE id = $1`;

    await check('worker locks a due deletion row and inserts the job; a cancellation waiting on that lock is refused', async () => {
      const userId = await mkDeletingUser('grace');
      const w = await open(), u = await open();
      try {
        const pidU = await u.pid();
        await beginAs(w, 'lifecycle_worker');
        const due = await w.query(DUE_SCAN, [userId]);
        assert(due.rowCount === 1, 'worker did not lock the due row');
        const job = await w.query(
          `INSERT INTO erasure_jobs (user_id, state, requested_at) VALUES ($1, 'JOURNAL_PENDING', now()) RETURNING user_id`, [userId]);
        assert(job.rowCount === 1, 'worker could not insert the pending job');

        await beginAs(u, 'app_auth', userId);
        const pU = attempt(u.query(CANCEL_SQL, [userId]));
        await waitForLock(admin, pidU);
        await w.query('COMMIT');

        const resU = await pU;
        assert(!resU.ok && /deletion grace period has ended/.test(resU.error.message),
          `cancellation result: ${resU.ok ? 'committed' : resU.error.message}`);
        await u.query('ROLLBACK').catch(() => {});

        const state = await admin.q(
          `SELECT (u.deletion_effective_at IS NOT NULL) AS pending,
                  (SELECT count(*)::int FROM erasure_jobs j WHERE j.user_id = u.id) AS jobs
           FROM users u WHERE u.id = $1`, [userId]);
        assert(state[0].pending === true && state[0].jobs === 1, `unexpected state: ${JSON.stringify(state[0])}`);
      } finally {
        await closeAll(w, u);
      }
    });

    await check('worker locks a due deletion row then rolls back: the waiting cancellation is still refused by the current-clock check', async () => {
      const userId = await mkDeletingUser('heidi');
      const w = await open(), u = await open();
      try {
        const pidU = await u.pid();
        await beginAs(w, 'lifecycle_worker');
        const due = await w.query(DUE_SCAN, [userId]);
        assert(due.rowCount === 1, 'worker did not lock the due row');

        await beginAs(u, 'app_auth', userId);
        const pU = attempt(u.query(CANCEL_SQL, [userId]));
        await waitForLock(admin, pidU);
        await w.query('ROLLBACK');

        const resU = await pU;
        assert(!resU.ok && /deletion grace period has ended/.test(resU.error.message),
          `cancellation result: ${resU.ok ? 'committed' : resU.error.message}`);
        await u.query('ROLLBACK').catch(() => {});

        const state = await admin.q(
          `SELECT (u.deletion_effective_at IS NOT NULL) AS pending,
                  (SELECT count(*)::int FROM erasure_jobs j WHERE j.user_id = u.id) AS jobs
           FROM users u WHERE u.id = $1`, [userId]);
        assert(state[0].pending === true && state[0].jobs === 0, `unexpected state: ${JSON.stringify(state[0])}`);
      } finally {
        await closeAll(w, u);
      }
    });

    await check('cancellation committed before the grace ends prevents the later worker scan from creating a job', async () => {
      const userId = uid();
      await admin.q(
        `INSERT INTO users (id, username, password_hash, reporting_currency, adult_attested_at, terms_version, privacy_notice_version,
                            deletion_requested_at, deletion_effective_at)
         VALUES ($1, 'ivan', 'hash', 'LKR', now(), '2026-12-26', '2026-12-26',
                 now() - interval '30 days' + interval '1 second', now() + interval '1 second')`, [userId]);
      const u = await open(), w = await open();
      try {
        await beginAs(u, 'app_auth', userId);
        const upd = await u.query(CANCEL_SQL, [userId]);
        assert(upd.rowCount === 1, 'cancellation before the grace ended did not update the row');
        await u.query('COMMIT');

        await admin.query(`SELECT pg_sleep(1.3)`);

        await beginAs(w, 'lifecycle_worker');
        const due = await w.query(DUE_SCAN, [userId]);
        assert(due.rowCount === 0, 'cancelled user was still selected as due');
        await w.query('COMMIT');

        const jobs = await admin.q(`SELECT count(*)::int AS n FROM erasure_jobs WHERE user_id = $1`, [userId]);
        assert(jobs[0].n === 0, 'job created for a cancelled user');
      } finally {
        await closeAll(u, w);
      }
    });

    await check('two workers scanning due deletions never claim the same user row', async () => {
      const userId = await mkDeletingUser('judy');
      const w1 = await open(), w2 = await open();
      try {
        await beginAs(w1, 'lifecycle_worker');
        const d1 = await w1.query(DUE_SCAN, [userId]);
        assert(d1.rowCount === 1, 'first worker did not lock the due row');
        await beginAs(w2, 'lifecycle_worker');
        const d2 = await w2.query(DUE_SCAN, [userId]);
        assert(d2.rowCount === 0, 'second worker claimed the same due row');
        await w1.query('ROLLBACK');
        await w2.query('COMMIT');
      } finally {
        await closeAll(w1, w2);
      }
    });

    async function seedErasedJob(username) {
      const userId = await mkUser(username);
      await admin.q(
        `INSERT INTO erasure_jobs (user_id, state, requested_at) VALUES ($1, 'JOURNAL_PENDING', now())`, [userId]);
      await admin.q(
        `UPDATE erasure_jobs SET state = 'JOURNALED', journal_written_at = now(), journal_version = $2 WHERE user_id = $1`,
        [userId, `v-${username}`]);
      const e = await open();
      try {
        await beginAs(e, 'eraser');
        const r = await e.query(`SELECT erase_user_data($1) AS removed`, [userId]);
        assert(r.rows[0].removed === true, `erasure returned ${JSON.stringify(r.rows[0])}`);
        await e.query('COMMIT');
      } finally {
        await closeAll(e);
      }
      return userId;
    }

    // ---------- 7. erasure purge racing acknowledgement ----------
    await check('journal acknowledgement racing a purge: acknowledgement commits and the purge cannot remove the fresh job', async () => {
      const userId = await seedErasedJob('karl');
      const a = await open(), b = await open();
      try {
        const pidB = await b.pid();
        await beginAs(a, 'lifecycle_worker');
        const ack = await a.query(
          `UPDATE erasure_jobs SET state = 'COMPLETE', journal_acked_at = now(), updated_at = now()
           WHERE user_id = $1`, [userId]);
        assert(ack.rowCount === 1, 'acknowledgement updated no row');

        await beginAs(b, 'lifecycle_worker');
        const pB = attempt(b.query(`DELETE FROM erasure_jobs WHERE user_id = $1`, [userId]));
        await waitForLock(admin, pidB);
        await a.query('COMMIT');

        const resB = await pB;
        if (resB.ok) {
          assert(resB.value.rowCount === 0, `fresh acknowledged job was purged (${resB.value.rowCount} rows)`);
          await b.query('COMMIT').catch(() => {});
        } else {
          assert(/only lifecycle_worker may purge a completed erasure job older than 35 days/.test(resB.error.message),
            `unexpected purge error: ${resB.error.message}`);
          await b.query('ROLLBACK').catch(() => {});
        }

        const rows = await admin.q(
          `SELECT state, journal_acked_at FROM erasure_jobs WHERE user_id = $1`, [userId]);
        assert(rows.length === 1 && rows[0].state === 'COMPLETE' && rows[0].journal_acked_at !== null,
          `unexpected job state: ${JSON.stringify(rows)}`);
      } finally {
        await closeAll(a, b);
      }
    });

    await check('two workers purging the same 35-day-old acknowledged job: one deletes it, the other deletes zero rows', async () => {
      const userId = await seedErasedJob('linda');
      await admin.q(
        `UPDATE erasure_jobs SET state = 'COMPLETE', journal_acked_at = now() - interval '36 days', updated_at = now()
         WHERE user_id = $1`, [userId]);
      const a = await open(), b = await open();
      try {
        const pidB = await b.pid();
        await beginAs(a, 'lifecycle_worker');
        const da = await a.query(`DELETE FROM erasure_jobs WHERE user_id = $1`, [userId]);
        assert(da.rowCount === 1, `first purge deleted ${da.rowCount} rows`);

        await beginAs(b, 'lifecycle_worker');
        const pB = attempt(b.query(`DELETE FROM erasure_jobs WHERE user_id = $1`, [userId]));
        await waitForLock(admin, pidB);
        await a.query('COMMIT');

        const resB = await pB;
        assert(resB.ok, `second purge errored: ${resB.error && resB.error.message}`);
        assert(resB.value.rowCount === 0, `second purge deleted ${resB.value.rowCount} rows`);
        await b.query('COMMIT');

        const rows = await admin.q(`SELECT count(*)::int AS n FROM erasure_jobs WHERE user_id = $1`, [userId]);
        assert(rows[0].n === 0, 'job still exists after purge');
      } finally {
        await closeAll(a, b);
      }
    });

    // ---------- 8. transaction-local RLS context and role boundaries on separate sessions ----------
    await check('per-transaction RLS context does not leak to the next transaction on a reused connection', async () => {
      const m1 = await mkUser('mallory');
      const m2 = await mkUser('nancy');
      await mkAccount(m1, 'Mallory Cash');
      await mkAccount(m2, 'Nancy Cash');

      const c = await open(), c2 = await open();
      try {
        await beginAs(c, 'app_user', m1);
        const seenM1 = await c.q(`SELECT count(*)::int AS n, min(user_id::text) AS only_user FROM accounts`);
        assert(seenM1[0].n === 1 && seenM1[0].only_user === m1, `Mallory saw ${JSON.stringify(seenM1[0])}`);

        // A second real connection for Nancy at the same time sees only her own row.
        await beginAs(c2, 'app_user', m2);
        const seenM2 = await c2.q(`SELECT count(*)::int AS n, min(user_id::text) AS only_user FROM accounts`);
        assert(seenM2[0].n === 1 && seenM2[0].only_user === m2, `Nancy saw ${JSON.stringify(seenM2[0])}`);
        await c.query('COMMIT');
        await c2.query('COMMIT');

        // Same connection, new transaction, no app.user_id set: RLS must return nothing.
        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE app_user');
        const setting = await c.q(`SELECT current_setting('app.user_id', true) AS value`);
        const seenBlank = await c.q(`SELECT count(*)::int AS n FROM accounts`);
        assert((setting[0].value === null || setting[0].value === '') && seenBlank[0].n === 0,
          `context leaked across transactions: ${JSON.stringify({ setting: setting[0], seenBlank: seenBlank[0] })}`);
        await c.query('COMMIT');
      } finally {
        await closeAll(c, c2);
      }
    });

    await check('request roles are NOLOGIN and non-superuser, cannot assume each other, and only app_user is subject to RLS', async () => {
      const roles = ['app_user', 'app_auth', 'lifecycle_worker', 'eraser', 'audit_maintenance'];
      const rows = await admin.q(
        `SELECT rolname, rolsuper, rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`, [roles]);
      assert(rows.length === roles.length, `missing roles: ${JSON.stringify(rows)}`);
      for (const r of rows) {
        assert(r.rolsuper === false, `${r.rolname} is superuser`);
        assert(r.rolcanlogin === false, `${r.rolname} can log in`);
        const expectedBypass = r.rolname !== 'app_user';
        assert(r.rolbypassrls === expectedBypass,
          `${r.rolname} bypassrls=${r.rolbypassrls}, expected ${expectedBypass}`);
      }
      for (const source of roles) {
        for (const target of roles) {
          if (source === target) continue;
          const member = await admin.q(`SELECT pg_has_role($1, $2, 'MEMBER') AS m`, [source, target]);
          assert(member[0].m === false, `${source} is a member of ${target}`);
        }
      }

      // A non-superuser login role that is a member of app_user only, mirroring production
      // credentials. (The postgres superuser used for setup can always SET ROLE, so it
      // cannot prove least privilege.)
      const loginRole = 'seer_test_login';
      const mallory = (await admin.q(`SELECT id FROM users WHERE username = 'mallory'`))[0].id;
      await admin.query(`CREATE ROLE ${loginRole} LOGIN PASSWORD 'test'`);
      await admin.query(`GRANT app_user TO ${loginRole}`);
      const loginUrl = new URL(url);
      loginUrl.username = loginRole;
      loginUrl.password = 'test';
      const c = new Client({ connectionString: loginUrl.toString() });
      await c.connect();
      c.q = async (sql, params) => (await c.query(sql, params)).rows;
      try {
        // Membership grants the table privilege, but without app.user_id the RLS policy
        // exposes no rows even before SET ROLE is issued.
        const noContext = await c.q(`SELECT count(*)::int AS n FROM accounts`);
        assert(noContext[0].n === 0, `login role without app.user_id saw ${noContext[0].n} accounts`);

        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE app_user');
        await c.query(`SET LOCAL app.user_id = '${mallory}'`);
        const own = await c.q(`SELECT count(*)::int AS n FROM accounts`);
        assert(own[0].n === 1, `login role assuming app_user saw ${own[0].n} accounts, expected 1`);
        await c.query('COMMIT');

        for (const target of ['app_auth', 'lifecycle_worker', 'eraser', 'audit_maintenance']) {
          await c.query('BEGIN');
          await c.query('SET LOCAL ROLE app_user');
          let denied = false;
          try {
            await c.query(SET_LOCAL_ROLE_SQL[target]);
          } catch {
            denied = true;
          }
          await c.query('ROLLBACK');
          assert(denied, `app_user login could SET ROLE ${target}`);
        }
      } finally {
        await c.end();
        await admin.query(`REVOKE app_user FROM ${loginRole}`);
        await admin.query(`DROP ROLE ${loginRole}`);
      }
    });
  } finally {
    await closeAll(admin);
  }

  console.log(`\nRESULT passed=${passed} failed=${failed}`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
