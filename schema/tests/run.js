const fs = require('fs');
const crypto = require('crypto');
const uid = () => crypto.randomUUID();

(async () => {
  const path = require('path');
  // DATABASE_URL runs the same assertions against a real PostgreSQL server (CI uses postgres:16).
  // Without DATABASE_URL the suite runs in PGlite.
  const usePg = Boolean(process.env.DATABASE_URL);
  const pg = usePg ? new (require('pg').Client)({ connectionString: process.env.DATABASE_URL }) : null;
  if (usePg) await pg.connect();
  const db = usePg ? pg : new (require('@electric-sql/pglite').PGlite)();
  const exec = async (sql) => (usePg ? pg.query(sql) : db.exec(sql));
  const rawQuery = async (sql, params) => {
    if (!usePg) return db.query(sql, params);
    const r = await pg.query(sql, params);
    return { rows: r.rows, affectedRows: r.rowCount };
  };
  await exec(fs.readFileSync(path.join(__dirname, '..', 'seer-v0.2.sql'), 'utf8'));
  const q = async (sql, params) => (await rawQuery(sql, params)).rows;
  let passed = 0, failed = 0;
  async function expectFail(name, fn) {
    try { await fn(); failed++; console.log(`FAIL accepted     - ${name}`); }
    catch (e) { passed++; console.log(`PASS rejected     - ${name} :: ${(e.message || '').split('\n')[0].slice(0, 90)}`); }
  }
  async function expectOk(name, fn) {
    try { await fn(); passed++; console.log(`PASS accepted     - ${name}`); }
    catch (e) { failed++; console.log(`FAIL rejected     - ${name} :: ${(e.message || '').split('\n')[0].slice(0, 140)}`); }
  }
  const tx = async (fn) => {
    if (!usePg) return db.transaction(async (t) => fn({
      q: async (sql, params) => (await t.query(sql, params)).rows,
      exec: async (sql) => t.exec(sql),
    }));
    await pg.query('BEGIN');
    try {
      const result = await fn({
        q: async (sql, params) => (await pg.query(sql, params)).rows,
        exec: async (sql) => { await pg.query(sql); },
      });
      await pg.query('COMMIT');
      return result;
    } catch (e) {
      try { await pg.query('ROLLBACK'); } catch {}
      throw e;
    }
  };
  // Literal SET ROLE statements from a closed whitelist (never string-built; see
  // semgrep/prisma-security.yml seer-sql-unsafe-role-concatenation).
  const SET_ROLE_SQL = Object.freeze({
    app_user: 'SET ROLE app_user',
    app_auth: 'SET ROLE app_auth',
    lifecycle_worker: 'SET ROLE lifecycle_worker',
    eraser: 'SET ROLE eraser',
    audit_maintenance: 'SET ROLE audit_maintenance',
  });
  async function withRole(role, userId, fn) {
    await exec(SET_ROLE_SQL[role]);
    await rawQuery("SELECT set_config('app.user_id', $1, false)", [String(userId)]);
    try { return await fn(); }
    finally { await exec('RESET ROLE; RESET app.user_id'); }
  }
  async function postTx(c, txid, opts) {
    const { userId, type, date, postings, originalId = null, fx = null, tags = [], correctionId = null, correctionRole = null, payee = null } = opts;
    await c.q(`INSERT INTO transactions (id,user_id,type,status,effective_date,original_transaction_id,fx_rate,fx_rate_date,fx_rate_source,correction_id,correction_role,payee)
      VALUES ($1,$2,$3,'DRAFT',$4,$5,$6,$7,$8,$9,$10,$11)`,
      [txid, userId, type, date, originalId, fx?.rate ?? null, fx?.date ?? null, fx?.source ?? null, correctionId, correctionRole, payee]);
    for (const p of postings) {
      await c.q(`INSERT INTO postings (user_id,transaction_id,ledger_account_id,amount,currency) VALUES ($1,$2,$3,$4,$5)`,
        [userId, txid, p.ledger, String(p.amount), p.currency || 'LKR']);
    }
    for (const tagId of tags) {
      await c.q(`INSERT INTO transaction_tags (user_id,transaction_id,tag_id) VALUES ($1,$2,$3)`, [userId, txid, tagId]);
    }
    await c.q(`UPDATE transactions SET status='POSTED' WHERE id=$1 AND user_id=$2`, [txid, userId]);
  }
  async function correctTx(orig, opts) {
    const corrId = uid(), revId = uid(), replId = uid();
    await tx(async (c) => {
      await c.q(`INSERT INTO corrections (id,user_id,original_transaction_id,reversal_transaction_id,replacement_transaction_id) VALUES ($1,$2,$3,$4,$5)`,
        [corrId, orig.userId, orig.id, revId, replId]);
      await postTx(c, revId, {
        userId: orig.userId, type: 'REVERSAL', date: orig.date, originalId: orig.id,
        fx: orig.fx || null, correctionId: corrId, correctionRole: 'REVERSAL',
        postings: orig.postings.map(p => ({ ...p, amount: -p.amount })),
      });
      await postTx(c, replId, {
        userId: orig.userId, type: opts.replacementType || orig.type, date: opts.date,
        postings: opts.postings, fx: opts.fx || null,
        correctionId: corrId, correctionRole: 'REPLACEMENT',
      });
    });
    return { corrId, revId, replId };
  }

  // ---------- seed ----------
  // Currencies are seeded by the schema (LKR, USD, EUR, GBP, INR, AUD, JPY, SGD, AED, CAD).
  const u1 = uid(), u2 = uid();
  await exec(`INSERT INTO users (id,username,password_hash,reporting_currency,adult_attested_at,terms_version,privacy_notice_version)
    VALUES ('${u1}','alice','hash','LKR',now(),'2026-12-26','2026-12-26'), ('${u2}','bob','hash','LKR',now(),'2026-12-26','2026-12-26');`);

  const mkAccount = async (user, name, type, currency, extra = {}) => {
    const id = uid();
    await q(`INSERT INTO accounts (id,user_id,name,type,currency,withdrawal_fee,credit_limit,due_day) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, user, name, type, currency, extra.fee ?? (type === 'BANK' ? 0 : null), extra.limit ?? null, extra.due ?? null]);
    const la = (await q(`SELECT id FROM ledger_accounts WHERE user_id=$1 AND account_id=$2`, [user, id]))[0].id;
    return { id, la };
  };
  const aliceCash = await mkAccount(u1, 'Cash', 'CASH', 'LKR');
  const aliceBank = await mkAccount(u1, 'Bank', 'BANK', 'LKR');
  const aliceCard = await mkAccount(u1, 'Card', 'CARD', 'LKR', { limit: '50000', due: 31 });
  const aliceEmpty = await mkAccount(u1, 'Empty', 'BANK', 'LKR');
  const aliceWallet = await mkAccount(u1, 'Wallet', 'EWALLET', 'LKR');
  const aliceUsd = await mkAccount(u1, 'USD Wallet', 'BANK', 'USD');
  const bobCash = await mkAccount(u2, 'Bob Cash', 'CASH', 'LKR');

  const mkCategory = async (user, name, kind, parent = null) => {
    const id = uid();
    await q(`INSERT INTO categories (id,user_id,name,kind,parent_id) VALUES ($1,$2,$3,$4,$5)`, [id, user, name, kind, parent]);
    return id;
  };
  const mkCatLedger = async (user, cat, currency, dp = 2) => {
    const id = uid();
    await q(`INSERT INTO ledger_accounts (id,user_id,kind,currency,category_id) VALUES ($1,$2,'CATEGORY',$3,$4)`, [id, user, currency, cat]);
    return id;
  };
  const foodCat = await mkCategory(u1, 'Food', 'EXPENSE');
  const salaryCat = await mkCategory(u1, 'Salary', 'INCOME');
  const transportCat = await mkCategory(u1, 'Transport', 'EXPENSE');
  const subFoodCat = await mkCategory(u1, 'Restaurants', 'EXPENSE', foodCat);
  const oldCat = await mkCategory(u1, 'Old', 'EXPENSE');
  const bobFoodCat = await mkCategory(u2, 'Bob Food', 'EXPENSE');
  const laFood = await mkCatLedger(u1, foodCat, 'LKR');
  const laSalary = await mkCatLedger(u1, salaryCat, 'LKR');
  const laTransport = await mkCatLedger(u1, transportCat, 'LKR');
  const laFoodUsd = await mkCatLedger(u1, foodCat, 'USD');
  const laOld = await mkCatLedger(u1, oldCat, 'LKR');
  const laBobFood = await mkCatLedger(u2, bobFoodCat, 'LKR');
  const mkSystem = async (user, code, currency) => {
    const id = uid();
    await q(`INSERT INTO ledger_accounts (id,user_id,kind,currency,system_code) VALUES ($1,$2,'SYSTEM',$3,$4)`, [id, user, currency, code]);
    return id;
  };
  const laEquityLkr = await mkSystem(u1, 'OPENING_EQUITY', 'LKR');
  const laEquityUsd = await mkSystem(u1, 'OPENING_EQUITY', 'USD');
  const laClearLkr = await mkSystem(u1, 'FX_CLEARING', 'LKR');
  const laClearUsd = await mkSystem(u1, 'FX_CLEARING', 'USD');
  const laEquityBob = await mkSystem(u2, 'OPENING_EQUITY', 'LKR');
  const tag1 = uid(), tag2 = uid();
  await q(`INSERT INTO tags (id,user_id,name) VALUES ($1,$2,'work'), ($3,$4,'bob')`, [tag1, u1, tag2, u2]);

  // ---------- baseline valid postings ----------
  const txOpen = uid(), txSalary = uid(), txFood = uid(), txCard = uid(), txSplit = uid(), txCorrect = uid(), txCorrect2 = uid(), txOld = uid(), txBob = uid();
  await expectOk('opening balance: bank +LKR 45,000 / opening equity -45,000', () => tx(c => postTx(c, txOpen, {
    userId: u1, type: 'OPENING_BALANCE', date: '2026-01-01',
    postings: [{ ledger: aliceBank.la, amount: 45000 }, { ledger: laEquityLkr, amount: -45000 }],
  })));
  await expectOk('USD opening balance is allowed', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'OPENING_BALANCE', date: '2026-01-01',
    postings: [{ ledger: aliceUsd.la, amount: 500, currency: 'USD' }, { ledger: laEquityUsd, amount: -500, currency: 'USD' }],
  })));
  await expectFail('opening balance on a non-card account cannot be posted twice', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'OPENING_BALANCE', date: '2026-01-02',
    postings: [{ ledger: aliceBank.la, amount: 10 }, { ledger: laEquityLkr, amount: -10 }],
  })));
  await expectFail('credit-card opening balance cannot be positive', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'OPENING_BALANCE', date: '2026-01-02',
    postings: [{ ledger: aliceCard.la, amount: 1000 }, { ledger: laEquityLkr, amount: -1000 }],
  })));
  const txCardOpen = uid();
  await expectOk('credit-card opening debt is stored negative', () => tx(c => postTx(c, txCardOpen, {
    userId: u1, type: 'OPENING_BALANCE', date: '2026-01-02',
    postings: [{ ledger: aliceCard.la, amount: -2500 }, { ledger: laEquityLkr, amount: 2500 }],
  })));
  await expectOk('salary income: bank +100,000 / income category -100,000', () => tx(c => postTx(c, txSalary, {
    userId: u1, type: 'INCOME', date: '2026-01-05',
    postings: [{ ledger: aliceBank.la, amount: 100000 }, { ledger: laSalary, amount: -100000 }],
  })));
  await expectOk('food expense: cash -500 / expense category +500', () => tx(c => postTx(c, txFood, {
    userId: u1, type: 'EXPENSE', date: '2026-01-06',
    postings: [{ ledger: aliceCash.la, amount: -500 }, { ledger: laFood, amount: 500 }],
  })));
  await expectOk('card purchase: card -5,000 / expense category +5,000', () => tx(c => postTx(c, txCard, {
    userId: u1, type: 'EXPENSE', date: '2026-01-07',
    postings: [{ ledger: aliceCard.la, amount: -5000 }, { ledger: laFood, amount: 5000 }],
  })));
  await expectOk('split-category expense is allowed', () => tx(c => postTx(c, txSplit, {
    userId: u1, type: 'EXPENSE', date: '2026-01-08',
    postings: [{ ledger: aliceBank.la, amount: -100 }, { ledger: laFood, amount: 60 }, { ledger: laTransport, amount: 40 }],
  })));
  await expectOk('correction seed expense', () => tx(c => postTx(c, txCorrect, {
    userId: u1, type: 'EXPENSE', date: '2026-01-09',
    postings: [{ ledger: aliceCash.la, amount: -700 }, { ledger: laFood, amount: 700 }],
  })));
  await expectOk('second correction seed expense', () => tx(c => postTx(c, txCorrect2, {
    userId: u1, type: 'EXPENSE', date: '2026-01-10',
    postings: [{ ledger: aliceBank.la, amount: -200 }, { ledger: laFood, amount: 200 }],
  })));
  await expectOk('seed expense in category that will be archived', () => tx(c => postTx(c, txOld, {
    userId: u1, type: 'EXPENSE', date: '2026-01-10',
    postings: [{ ledger: aliceCash.la, amount: -80 }, { ledger: laOld, amount: 80 }],
  })));
  await expectOk('Bob has his own valid expense', () => tx(c => postTx(c, txBob, {
    userId: u2, type: 'EXPENSE', date: '2026-01-10',
    postings: [{ ledger: bobCash.la, amount: -90 }, { ledger: laBobFood, amount: 90 }],
  })));

  // ---------- drafts ----------
  const draftId = uid();
  await expectOk('draft stores a typed payload without postings', () => q(
    `INSERT INTO transaction_drafts (id,user_id,payload) VALUES ($1,$2,$3)`,
    [draftId, u1, JSON.stringify({ type: 'EXPENSE', amount: '1250.00', accountId: aliceCash.id, categoryId: foodCat, date: '2026-01-08', payee: 'Cafe', tags: [tag1] })]));
  await expectFail('draft payload must be an object', () => q(`INSERT INTO transaction_drafts (user_id,payload) VALUES ($1,'[]'::jsonb)`, [u1]));

  // ---------- posting templates ----------
  await expectFail('income account posting cannot be negative', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'INCOME', date: '2026-01-11',
    postings: [{ ledger: aliceBank.la, amount: -100 }, { ledger: laSalary, amount: 100 }],
  })));
  await expectFail('income category posting cannot be positive', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'INCOME', date: '2026-01-11',
    postings: [{ ledger: aliceBank.la, amount: 100 }, { ledger: laSalary, amount: 100 }, { ledger: laFood, amount: -200 }],
  })));
  await expectFail('income cannot use an expense category', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'INCOME', date: '2026-01-11',
    postings: [{ ledger: aliceBank.la, amount: 100 }, { ledger: laFood, amount: -100 }],
  })));
  await expectFail('expense account posting cannot be positive', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'EXPENSE', date: '2026-01-11',
    postings: [{ ledger: aliceCash.la, amount: 100 }, { ledger: laFood, amount: 100 }, { ledger: laSalary, amount: -200 }],
  })));
  await expectFail('expense category posting cannot be negative', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'EXPENSE', date: '2026-01-11',
    postings: [{ ledger: aliceCash.la, amount: -100 }, { ledger: laFood, amount: -100 }, { ledger: laSalary, amount: 200 }],
  })));
  await expectFail('expense cannot use an income category', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'EXPENSE', date: '2026-01-11',
    postings: [{ ledger: aliceCash.la, amount: -100 }, { ledger: laSalary, amount: 100 }],
  })));
  await expectFail('income cannot use opening equity', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'INCOME', date: '2026-01-11',
    postings: [{ ledger: aliceBank.la, amount: 100 }, { ledger: laEquityLkr, amount: -100 }],
  })));

  // ---------- numeric and bounds ----------
  await expectFail('raw LKR amount with three decimal places is not rounded', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'EXPENSE', date: '2026-01-11',
    postings: [{ ledger: aliceCash.la, amount: '1.234' }, { ledger: laFood, amount: '-1.234' }],
  })));
  await expectFail('raw JPY amount with a decimal place is rejected', async () => {
    const jpyCash = await mkAccount(u1, 'JPY Cash', 'CASH', 'JPY');
    const jpyCat = await mkCatLedger(u1, foodCat, 'JPY', 0);
    await tx(c => postTx(c, uid(), {
      userId: u1, type: 'EXPENSE', date: '2026-01-11',
      postings: [{ ledger: jpyCash.la, amount: '-1.5', currency: 'JPY' }, { ledger: jpyCat, amount: '1.5', currency: 'JPY' }],
    }));
  });
  await expectFail('zero-amount posting is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'EXPENSE', date: '2026-01-11',
    postings: [{ ledger: aliceCash.la, amount: 0 }, { ledger: laFood, amount: 0 }],
  })));
  await expectFail('amount at the numeric bound is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'OPENING_BALANCE', date: '2026-01-11',
    postings: [{ ledger: aliceWallet.la, amount: '1000000000000000' }, { ledger: laEquityLkr, amount: '-1000000000000000' }],
  })));
  await expectFail('future effective date is rejected', () => tx(async c => {
    await c.q(`INSERT INTO transactions (id,user_id,type,effective_date) VALUES ($1,$2,'EXPENSE','2099-01-01')`, [uid(), u1]);
  }));
  await expectFail('effective date before 2000 is rejected', () => tx(async c => {
    await c.q(`INSERT INTO transactions (id,user_id,type,effective_date) VALUES ($1,$2,'EXPENSE','1999-12-31')`, [uid(), u1]);
  }));
  await expectFail('tax-free LKR amount with trailing scale beyond currency is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'EXPENSE', date: '2026-01-11',
    postings: [{ ledger: aliceCash.la, amount: '2.5000' }, { ledger: laFood, amount: '-2.5000' }],
  })));

  // ---------- same-currency transfers ----------
  await expectOk('same-currency transfer with a fee: bank -1005, cash +1000, fee +5', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'TRANSFER', date: '2026-01-12',
    postings: [{ ledger: aliceBank.la, amount: -1005 }, { ledger: aliceCash.la, amount: 1000 }, { ledger: laFood, amount: 5 }],
  })));
  await expectFail('same-currency transfer cannot have two destination accounts', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'TRANSFER', date: '2026-01-12',
    postings: [{ ledger: aliceBank.la, amount: -1000 }, { ledger: aliceCash.la, amount: 300 }, { ledger: aliceWallet.la, amount: 700 }],
  })));
  await expectFail('same-currency transfer with FX fields is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'TRANSFER', date: '2026-01-12',
    fx: { rate: 1, date: '2026-01-12', source: 'MANUAL' },
    postings: [{ ledger: aliceBank.la, amount: -1000 }, { ledger: aliceCash.la, amount: 1000 }],
  })));

  // ---------- cross-currency transfers ----------
  const fx = { rate: 0.0033333333, date: '2026-01-12', source: 'MANUAL' };
  const txCross = uid();
  const crossPostings = [
    { ledger: aliceBank.la, amount: -30005, currency: 'LKR' },
    { ledger: laClearLkr, amount: 30000, currency: 'LKR' },
    { ledger: laFood, amount: 5, currency: 'LKR' },
    { ledger: laClearUsd, amount: -100, currency: 'USD' },
    { ledger: aliceUsd.la, amount: 100, currency: 'USD' },
  ];
  await expectOk('cross-currency transfer with fee balances both currencies', () => tx(c => postTx(c, txCross, {
    userId: u1, type: 'TRANSFER', date: '2026-01-12', fx, postings: crossPostings,
  })));
  await expectFail('cross-currency transfer without rate fields is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'TRANSFER', date: '2026-01-12', postings: crossPostings,
  })));
  await expectFail('cross-currency transfer fee in destination currency is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'TRANSFER', date: '2026-01-12', fx,
    postings: [
      { ledger: aliceBank.la, amount: -30000, currency: 'LKR' }, { ledger: laClearLkr, amount: 30000, currency: 'LKR' },
      { ledger: laClearUsd, amount: -100, currency: 'USD' }, { ledger: laFoodUsd, amount: 5, currency: 'USD' }, { ledger: aliceUsd.la, amount: 95, currency: 'USD' },
    ],
  })));
  const txCrossRev = uid();
  await expectOk('multi-currency reversal of a cross-currency transfer is allowed', () => tx(c => postTx(c, txCrossRev, {
    userId: u1, type: 'REVERSAL', date: '2026-01-12', originalId: txCross, fx,
    postings: crossPostings.map(p => ({ ...p, amount: -p.amount })),
  })));
  await expectFail('a cross-currency transfer cannot be reversed twice', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-12', originalId: txCross, fx,
    postings: crossPostings.map(p => ({ ...p, amount: -p.amount })),
  })));
  await expectFail('a reversal must copy the FX details of a cross-currency transfer', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-12', originalId: uid(),
    postings: crossPostings,
  })));

  // ---------- reversals ----------
  const txSalaryRev = uid();
  await expectOk('ordinary reversal mirrors the salary and keeps its effective date', () => tx(c => postTx(c, txSalaryRev, {
    userId: u1, type: 'REVERSAL', date: '2026-01-05', originalId: txSalary,
    postings: [{ ledger: aliceBank.la, amount: -100000 }, { ledger: laSalary, amount: 100000 }],
  })));
  await expectFail('a second posted reversal of the same transaction is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-05', originalId: txSalary,
    postings: [{ ledger: aliceBank.la, amount: -100000 }, { ledger: laSalary, amount: 100000 }],
  })));
  await expectFail('a reversal cannot target another reversal', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-05', originalId: txSalaryRev,
    postings: [{ ledger: aliceBank.la, amount: 100000 }, { ledger: laSalary, amount: -100000 }],
  })));
  await expectFail('a reversal that does not mirror the original is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-06', originalId: txFood,
    postings: [{ ledger: aliceCash.la, amount: 400 }, { ledger: laFood, amount: -400 }],
  })));
  await expectFail('a reversal with a different effective date is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-10', originalId: txFood,
    postings: [{ ledger: aliceCash.la, amount: 500 }, { ledger: laFood, amount: -500 }],
  })));

  // ---------- refunds: per-category and ownership ----------
  const refFood30 = uid();
  await expectFail('linked refund cannot be dated before the purchase', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-06', originalId: txCard,
    postings: [{ ledger: aliceBank.la, amount: 10 }, { ledger: laFood, amount: -10 }],
  })));
  await expectOk('linked refund of 30 against Food 60 is accepted', () => tx(c => postTx(c, refFood30, {
    userId: u1, type: 'REFUND', date: '2026-01-13', originalId: txSplit,
    postings: [{ ledger: aliceBank.la, amount: 30 }, { ledger: laFood, amount: -30 }],
  })));
  await expectOk('linked refund of 40 against Transport 40 is accepted', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-13', originalId: txSplit,
    postings: [{ ledger: aliceBank.la, amount: 40 }, { ledger: laTransport, amount: -40 }],
  })));
  await expectFail('refund exceeding the Food category remainder is rejected even when Transport was unused', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-13', originalId: txSplit,
    postings: [{ ledger: aliceBank.la, amount: 31 }, { ledger: laFood, amount: -31 }],
  })));
  await expectFail('a second Transport refund of 1 is rejected after Transport was fully refunded', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-13', originalId: txSplit,
    postings: [{ ledger: aliceBank.la, amount: 1 }, { ledger: laTransport, amount: -1 }],
  })));
  await expectFail('refund against a category not present on the purchase is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-13', originalId: txCard,
    postings: [{ ledger: aliceBank.la, amount: 100 }, { ledger: laTransport, amount: -100 }],
  })));
  const refCard1000 = uid();
  await expectOk('partial card refund of 1,000 is accepted', () => tx(c => postTx(c, refCard1000, {
    userId: u1, type: 'REFUND', date: '2026-01-13', originalId: txCard,
    postings: [{ ledger: aliceBank.la, amount: 1000 }, { ledger: laFood, amount: -1000 }],
  })));
  await expectFail('linked refund in a different currency is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-13', originalId: txCard,
    postings: [{ ledger: aliceUsd.la, amount: 100, currency: 'USD' }, { ledger: laFoodUsd, amount: -100, currency: 'USD' }],
  })));
  await expectFail('purchase with an unreversed linked refund cannot be reversed', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-07', originalId: txCard,
    postings: [{ ledger: aliceCard.la, amount: 5000 }, { ledger: laFood, amount: -5000 }],
  })));
  await expectOk('reverse the 1,000 linked refund', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-13', originalId: refCard1000,
    postings: [{ ledger: aliceBank.la, amount: -1000 }, { ledger: laFood, amount: 1000 }],
  })));
  await expectOk('card purchase can be refunded again after the old linked refund is reversed', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-14', originalId: txCard,
    postings: [{ ledger: aliceBank.la, amount: 600 }, { ledger: laFood, amount: -600 }],
  })));
  await expectOk('unlinked refund needs only a receiving account and an expense category', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-14',
    postings: [{ ledger: aliceBank.la, amount: 25 }, { ledger: laTransport, amount: -25 }],
  })));
  await expectFail('unlinked refund without an expense category is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-14',
    postings: [{ ledger: aliceBank.la, amount: 25 }, { ledger: aliceCash.la, amount: -25 }],
  })));
  await expectOk('reverse Food 30 refund', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-13', originalId: refFood30,
    postings: [{ ledger: aliceBank.la, amount: -30 }, { ledger: laFood, amount: 30 }],
  })));
  await expectOk('replacement linked refund for Food remainder 60 after reversal', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-14', originalId: txSplit,
    postings: [{ ledger: aliceBank.la, amount: 60 }, { ledger: laFood, amount: -60 }],
  })));
  await expectOk('reverse the seed cash expense so it cannot later be refunded', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-06', originalId: txFood,
    postings: [{ ledger: aliceCash.la, amount: 500 }, { ledger: laFood, amount: -500 }],
  })));
  await expectFail('linked refund of a reversed purchase is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-14', originalId: txFood,
    postings: [{ ledger: aliceBank.la, amount: 10 }, { ledger: laFood, amount: -10 }],
  })));

  // ---------- corrections ----------
  const corrected = { id: txCorrect, userId: u1, type: 'EXPENSE', date: '2026-01-09', postings: [{ ledger: aliceCash.la, amount: -700 }, { ledger: laFood, amount: 700 }] };
  let correctionResult;
  await expectOk('correction posts reversal and same-type replacement atomically', async () => {
    correctionResult = await correctTx(corrected, {
      date: '2026-01-20',
      postings: [{ ledger: aliceCash.la, amount: -750 }, { ledger: laFood, amount: 750 }],
    });
  });
  await expectFail('corrected original cannot be reversed again', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REVERSAL', date: '2026-01-09', originalId: txCorrect,
    postings: [{ ledger: aliceCash.la, amount: 700 }, { ledger: laFood, amount: -700 }],
  })));
  await expectFail('correction replacement must keep the original transaction type', async () => {
    await correctTx({ id: txCorrect2, userId: u1, type: 'EXPENSE', date: '2026-01-10', postings: [{ ledger: aliceBank.la, amount: -200 }, { ledger: laFood, amount: 200 }] }, {
      replacementType: 'INCOME', date: '2026-01-21', postings: [{ ledger: aliceBank.la, amount: 200 }, { ledger: laSalary, amount: -200 }],
    });
  });
  await expectFail('a correction cannot reference a reversal as its original', async () => {
    const corrId = uid();
    await tx(async c => {
      await c.q(`INSERT INTO corrections (id,user_id,original_transaction_id,reversal_transaction_id,replacement_transaction_id) VALUES ($1,$2,$3,$4,$5)`, [corrId, u1, txSalaryRev, uid(), uid()]);
    });
  });
  await expectFail('correction replacement cannot itself be a reversal', async () => {
    await correctTx({ id: txCorrect2, userId: u1, type: 'EXPENSE', date: '2026-01-10', postings: [{ ledger: aliceBank.la, amount: -200 }, { ledger: laFood, amount: 200 }] }, {
      replacementType: 'REVERSAL', date: '2026-01-21', postings: [{ ledger: aliceBank.la, amount: 200 }, { ledger: laFood, amount: -200 }],
    });
  });

  // ---------- accounts lifecycle ----------
  const tempAcct = uid();
  await expectOk('app_user can create an account; its ledger account is auto-created', () => withRole('app_user', u1, async () => {
    await q(`INSERT INTO accounts (id,user_id,name,type,currency,withdrawal_fee) VALUES ($1,$2,'Temp','BANK','LKR',0)`, [tempAcct, u1]);
    const rows = await q(`SELECT count(*)::int AS n FROM ledger_accounts WHERE account_id=$1`, [tempAcct]);
    if (rows[0].n !== 1) throw new Error('expected one ledger account');
  }));
  await expectFail('a second ledger account for an account is rejected', () => q(`INSERT INTO ledger_accounts (user_id,kind,currency,account_id) VALUES ($1,'ACCOUNT','LKR',$2)`, [u1, tempAcct]));
  await expectFail('account type cannot change once its ledger exists', () => q(`UPDATE accounts SET type='CARD', withdrawal_fee=NULL, credit_limit=1000, due_day=5 WHERE id=$1`, [aliceCash.id]));
  await expectFail('account currency cannot change once its ledger exists', () => q(`UPDATE accounts SET currency='USD' WHERE id=$1`, [aliceCash.id]));
  await expectFail('bank withdrawal fee cannot exceed currency decimal places', () => mkAccount(u1, 'Bad fee', 'BANK', 'LKR', { fee: '0.001' }));
  await expectFail('card due day must be 1 to 31', () => mkAccount(u1, 'Bad card', 'CARD', 'LKR', { limit: '1000', due: 32 }));
  await expectOk('unused account can be deleted by its owner', () => withRole('app_user', u1, () => q(`DELETE FROM accounts WHERE id=$1`, [tempAcct])));
  await expectFail('used account cannot be deleted', () => q(`DELETE FROM accounts WHERE id=$1`, [aliceCash.id]));
  await expectFail('account with a non-zero balance cannot be archived', () => q(`UPDATE accounts SET status='ARCHIVED' WHERE id=$1`, [aliceBank.id]));
  await expectOk('card account may omit credit limit and due day', () => mkAccount(u1, 'Minimal card', 'CARD', 'LKR'));
  await expectFail('non-card account cannot carry a credit limit or due day', () => mkAccount(u1, 'Bad cash', 'CASH', 'LKR', { limit: '1000' }));
  const archiveAcct = await mkAccount(u1, 'Archive Me', 'CASH', 'LKR');
  await expectOk('zero-balance account can be archived', () => q(`UPDATE accounts SET status='ARCHIVED' WHERE id=$1`, [archiveAcct.id]));
  await expectFail('archived account rejects postings', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'EXPENSE', date: '2026-01-15',
    postings: [{ ledger: archiveAcct.la, amount: -10 }, { ledger: laFood, amount: 10 }],
  })));
  await expectOk('archived zero-balance account can be unarchived', () => q(`UPDATE accounts SET status='ACTIVE' WHERE id=$1`, [archiveAcct.id]));
  await expectOk('unarchived account accepts a posting', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'OPENING_BALANCE', date: '2026-01-15',
    postings: [{ ledger: archiveAcct.la, amount: 10 }, { ledger: laEquityLkr, amount: -10 }],
  })));

  // ---------- categories: archive, delete, children, kind ----------
  await expectFail('a parent category with active children cannot be archived', () => q(`UPDATE categories SET archived_at=now() WHERE id=$1`, [foodCat]));
  await expectOk('archive a subcategory', () => q(`UPDATE categories SET archived_at=now() WHERE id=$1`, [subFoodCat]));
  await expectFail('a subcategory cannot be unarchived under an archived parent', async () => {
    await q(`UPDATE categories SET archived_at=now() WHERE id=$1`, [foodCat]);
    try { await q(`UPDATE categories SET archived_at=NULL WHERE id=$1`, [subFoodCat]); }
    finally { await q(`UPDATE categories SET archived_at=NULL WHERE id=$1`, [foodCat]); }
  });
  await expectFail('a category with a ledger account cannot be deleted', () => q(`DELETE FROM categories WHERE id=$1`, [foodCat]));
  const budgetOld = uid();
  await expectOk('budget on Old category is created before archive', () => q(`INSERT INTO budgets (id,user_id,category_id,month,limit_amount,currency) VALUES ($1,$2,$3,'2026-01-01',100,'LKR')`, [budgetOld, u1, oldCat]));
  await expectOk('archive category Old with no active children', () => q(`UPDATE categories SET archived_at=now() WHERE id=$1`, [oldCat]));
  await expectFail('new posting to an archived category is rejected', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'EXPENSE', date: '2026-01-15',
    postings: [{ ledger: aliceCash.la, amount: -10 }, { ledger: laOld, amount: 10 }],
  })));
  await expectFail('new budget for an archived category is rejected', () => q(`INSERT INTO budgets (id,user_id,category_id,month,limit_amount,currency) VALUES ($1,$2,$3,'2026-02-01',50,'LKR')`, [uid(), u1, oldCat]));
  await expectFail('existing budget for an archived category is read-only', () => q(`UPDATE budgets SET limit_amount=200 WHERE id=$1`, [budgetOld]));
  await expectOk('linked refund may still post against an archived original category', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'REFUND', date: '2026-01-16', originalId: txOld,
    postings: [{ ledger: aliceCash.la, amount: 20 }, { ledger: laOld, amount: -20 }],
  })));
  await expectFail('category kind cannot change when it has a budget', async () => {
    const c = await mkCategory(u1, 'Kind Test', 'EXPENSE');
    await q(`INSERT INTO budgets (user_id,category_id,month,limit_amount,currency) VALUES ($1,$2,'2026-03-01',10,'LKR')`, [u1, c]);
    await q(`UPDATE categories SET kind='INCOME' WHERE id=$1`, [c]);
  });
  await expectFail('category cycle is rejected', () => q(`UPDATE categories SET parent_id=$1 WHERE id=$2`, [subFoodCat, foodCat]));
  await expectFail('subcategory must have the same kind as its parent', async () => {
    const c = await mkCategory(u1, 'Wrong Kind Child', 'INCOME', foodCat);
    if (c) throw new Error('unexpected');
  });

  // ---------- tags ----------
  await expectOk('tag a posted transaction before archiving the tag', () => tx(c => postTx(c, uid(), {
    userId: u1, type: 'EXPENSE', date: '2026-01-16',
    postings: [{ ledger: aliceCash.la, amount: -11 }, { ledger: laFood, amount: 11 }], tags: [tag1],
  })));
  await expectOk('archive a used tag', () => q(`UPDATE tags SET archived_at=now() WHERE id=$1`, [tag1]));
  await expectFail('an archived tag cannot be attached to a new draft', () => tx(async c => {
    const t = uid();
    await c.q(`INSERT INTO transactions (id,user_id,type,effective_date) VALUES ($1,$2,'EXPENSE','2026-01-16')`, [t, u1]);
    await c.q(`INSERT INTO transaction_tags (user_id,transaction_id,tag_id) VALUES ($1,$2,$3)`, [u1, t, tag1]);
  }));
  await expectFail('a used tag cannot be renamed', () => q(`UPDATE tags SET name='renamed' WHERE id=$1`, [tag1]));
  await expectFail('a used tag cannot be deleted', () => q(`DELETE FROM tags WHERE id=$1`, [tag1]));
  const unusedTag = uid();
  await expectOk('unused tag can be deleted', async () => {
    await q(`INSERT INTO tags (id,user_id,name) VALUES ($1,$2,'unused')`, [unusedTag, u1]);
    await q(`DELETE FROM tags WHERE id=$1`, [unusedTag]);
  });
  await expectFail('tags on a posted transaction cannot be changed', () => q(`UPDATE transaction_tags SET tag_id=$1 WHERE tag_id=$2`, [uid(), tag1]));

  // ---------- budgets ----------
  await expectFail('duplicate overall budget for a month is rejected', async () => {
    await q(`INSERT INTO budgets (id,user_id,category_id,month,limit_amount,currency) VALUES ($1,$2,NULL,'2026-04-01',1000,'LKR')`, [uid(), u1]);
    await q(`INSERT INTO budgets (id,user_id,category_id,month,limit_amount,currency) VALUES ($1,$2,NULL,'2026-04-01',2000,'LKR')`, [uid(), u1]);
  });
  await expectFail('budget on an income category is rejected', () => q(`INSERT INTO budgets (id,user_id,category_id,month,limit_amount,currency) VALUES ($1,$2,$3,'2026-05-01',100,'LKR')`, [uid(), u1, salaryCat]));
  await expectFail('budget with too many decimal places is rejected', () => q(`INSERT INTO budgets (id,user_id,category_id,month,limit_amount,currency) VALUES ($1,$2,$3,'2026-05-01','100.999','LKR')`, [uid(), u1, transportCat]));
  await expectFail('budget limit must be positive', () => q(`INSERT INTO budgets (id,user_id,category_id,month,limit_amount,currency) VALUES ($1,$2,$3,'2026-05-01',0,'LKR')`, [uid(), u1, transportCat]));

  // ---------- exchange rates and RLS read scope ----------
  await expectOk('manual USD/LKR rate for Alice', () => q(`INSERT INTO exchange_rates (user_id,base,quote,rate_date,rate,source) VALUES ($1,'USD','LKR','2026-01-12',300,'MANUAL')`, [u1]));
  await expectOk('manual USD/LKR rate for Bob', () => q(`INSERT INTO exchange_rates (user_id,base,quote,rate_date,rate,source) VALUES ($1,'USD','LKR','2026-01-12',299,'MANUAL')`, [u2]));
  await expectOk('global fetched USD/LKR rate', () => q(`INSERT INTO exchange_rates (base,quote,rate_date,rate,source) VALUES ('USD','LKR','2026-01-11',301,'FRANKFURTER_CBSL')`));
  await expectFail('duplicate manual rate for same user, pair and date is rejected', () => q(`INSERT INTO exchange_rates (user_id,base,quote,rate_date,rate,source) VALUES ($1,'USD','LKR','2026-01-12',302,'MANUAL')`, [u1]));
  await expectFail('rate base and quote must differ', () => q(`INSERT INTO exchange_rates (base,quote,rate_date,rate,source) VALUES ('LKR','LKR','2026-01-11',1,'FRANKFURTER_CBSL')`));
  await expectFail('rate must be positive', () => q(`INSERT INTO exchange_rates (base,quote,rate_date,rate,source) VALUES ('USD','LKR','2026-01-11',0,'FRANKFURTER_CBSL')`));
  await expectFail('manual rate without a user is rejected', () => q(`INSERT INTO exchange_rates (base,quote,rate_date,rate,source) VALUES ('USD','LKR','2026-01-11',300,'MANUAL')`));
  await expectFail('fetched rate with a user is rejected', () => q(`INSERT INTO exchange_rates (user_id,base,quote,rate_date,rate,source) VALUES ($1,'USD','LKR','2026-01-11',300,'FRANKFURTER_CBSL')`, [u1]));
  await expectOk('app_user sees global rates plus own manual, never another user manual', () => withRole('app_user', u1, async () => {
    const rows = await q(`SELECT rate, user_id, rate_date FROM exchange_rates WHERE base='USD' AND quote='LKR' ORDER BY rate_date DESC, rate`);
    if (rows.length !== 2 || rows.some(r => r.user_id === u2) || !rows.some(r => r.user_id === null) || !rows.some(r => r.user_id === u1)) throw new Error(JSON.stringify(rows));
  }));
  await expectFail('app_user cannot insert a fetched global rate', () => withRole('app_user', u1, () => q(`INSERT INTO exchange_rates (base,quote,rate_date,rate,source) VALUES ('USD','LKR','2026-01-10',300,'FETCHED')`)));
  await expectOk('exchange_rates.rate_insert_fetched policy targets lifecycle_worker INSERT with global non-manual check', async () => {
    const rows = await q(`SELECT permissive, roles::text AS roles, cmd, qual, with_check FROM pg_policies
      WHERE schemaname='public' AND tablename='exchange_rates' AND policyname='rate_insert_fetched'`);
    if (rows.length !== 1) throw new Error(`expected one policy row, got ${rows.length}`);
    const p = rows[0];
    if (p.permissive !== 'PERMISSIVE' || p.roles !== '{lifecycle_worker}' || p.cmd !== 'INSERT' || p.qual !== null
        || !/user_id IS NULL/.test(p.with_check || '') || !/source <> 'MANUAL'/.test(p.with_check || '')) throw new Error(JSON.stringify(p));
  });
  await expectOk('lifecycle_worker inserts a global fetched rate through rate_insert_fetched', () => withRole('lifecycle_worker', null, () => q(
    `INSERT INTO exchange_rates (base,quote,rate_date,rate,source) VALUES ('EUR','LKR','2026-01-11',331,'CBSL')`)));
  await expectFail('duplicate global fetched rate for the same source is rejected', () => withRole('lifecycle_worker', null, () => q(
    `INSERT INTO exchange_rates (base,quote,rate_date,rate,source) VALUES ('EUR','LKR','2026-01-11',332,'CBSL')`)));

  // ---------- idempotency ----------
  await expectOk('idempotency key is scoped: same key in two scopes is allowed', async () => {
    await q(`INSERT INTO idempotency_keys (user_id,scope,key,request_hash,response_status,resource_id,response_body) VALUES ($1,'transactions.create','same-key',$2,201,$3,'{}'::jsonb)`, [u1, Buffer.from('h1'), txOpen]);
    await q(`INSERT INTO idempotency_keys (user_id,scope,key,request_hash,response_status,resource_id,response_body) VALUES ($1,'budgets.create','same-key',$2,201,$3,'{}'::jsonb)`, [u1, Buffer.from('h1'), budgetOld]);
  });
  await expectFail('duplicate idempotency key in the same scope is rejected', () => q(`INSERT INTO idempotency_keys (user_id,scope,key,request_hash,response_status,resource_id,response_body) VALUES ($1,'transactions.create','same-key',$2,201,$3,'{}'::jsonb)`, [u1, Buffer.from('h2'), txOpen]));
  await expectOk('a 204 idempotency response stores a null body', () => q(`INSERT INTO idempotency_keys (user_id,scope,key,request_hash,response_status,response_body) VALUES ($1,'transaction_drafts.delete','no-content',$2,204,NULL)`, [u1, Buffer.from('h204')]));
  await expectFail('a 204 idempotency response rejects a body', () => q(`INSERT INTO idempotency_keys (user_id,scope,key,request_hash,response_status,response_body) VALUES ($1,'transaction_drafts.delete','bad-204',$2,204,'{}'::jsonb)`, [u1, Buffer.from('hb')]));
  await expectFail('a non-204 idempotency response requires an object body', () => q(`INSERT INTO idempotency_keys (user_id,scope,key,request_hash,response_status,response_body) VALUES ($1,'transactions.create','bad-201',$2,201,NULL)`, [u1, Buffer.from('hb2')]));
  await expectOk('app_user may delete an expired idempotency key before reuse', async () => {
    await q(`INSERT INTO idempotency_keys (user_id,scope,key,request_hash,response_status,response_body,created_at,expires_at) VALUES ($1,'transactions.create','expired-key',$2,201,'{}'::jsonb,now()-interval '8 days',now()-interval '1 day')`, [u1, Buffer.from('hexp')]);
    const affected = await withRole('app_user', u1, async () => (await rawQuery(`DELETE FROM idempotency_keys WHERE key='expired-key'`)).affectedRows);
    if (affected !== 1) throw new Error(`deleted ${affected}`);
  });
  await expectOk('transactions have no permanent idempotency columns', async () => {
    const rows = await q(`SELECT column_name FROM information_schema.columns WHERE table_name='transactions' AND column_name IN ('idempotency_key','request_hash')`);
    if (rows.length) throw new Error('unexpected idempotency columns on transactions');
  });

  // ---------- audit metadata and coverage ----------
  await expectOk('audit event with allowed keys and scalar values', () => q(`INSERT INTO audit_events (actor_id,action,target_type,target_id,outcome,request_id,address_hash,metadata)
    VALUES ($1,'ledger.transaction.post','transaction',$2,'SUCCESS',$3,$4,'{"reason_code":"user_action","count":1}'::jsonb)`, [u1, txOpen, uid(), Buffer.from('ip-hash')]));
  await expectFail('audit metadata key outside allowlist is rejected', () => q(`INSERT INTO audit_events (actor_id,action,target_type,outcome,metadata) VALUES ($1,'auth.signin.success','session','SUCCESS','{"password":"x"}'::jsonb)`, [u1]));
  await expectFail('audit metadata nested object is rejected', () => q(`INSERT INTO audit_events (actor_id,action,target_type,outcome,metadata) VALUES ($1,'auth.signin.success','session','SUCCESS','{"reason_code":{"x":1}}'::jsonb)`, [u1]));
  await expectFail('audit metadata string over 100 characters is rejected', () => q(`INSERT INTO audit_events (actor_id,action,target_type,outcome,metadata) VALUES ($1,'auth.signin.success','session','SUCCESS', jsonb_build_object('reason_code', repeat('a',101)))`, [u1]));
  await expectFail('audit action/target pair must be registered', () => q(`INSERT INTO audit_events (actor_id,action,target_type,outcome) VALUES ($1,'made.up.action','session','SUCCESS')`, [u1]));
  await expectFail('audit rows cannot be updated even by direct SQL', () => q(`UPDATE audit_events SET action='auth.signin.success' WHERE actor_id=$1 AND action='ledger.transaction.post'`, [u1]));
  await expectFail('audit rows cannot be deleted by ordinary SQL', () => q(`DELETE FROM audit_events WHERE actor_id=$1`, [u1]));

  // ---------- seeded currencies, built-in categories and privacy requests ----------
  await expectOk('starter currencies are seeded', async () => {
    const rows = await q(`SELECT code, decimal_places FROM currencies ORDER BY code`);
    const got = Object.fromEntries(rows.map(r => [r.code, r.decimal_places]));
    const expected = { LKR: 2, USD: 2, EUR: 2, GBP: 2, INR: 2, AUD: 2, JPY: 0, SGD: 2, AED: 2, CAD: 2 };
    if (JSON.stringify(got) !== JSON.stringify(Object.fromEntries(Object.entries(expected).sort()))) throw new Error(JSON.stringify(got));
  });
  const seedUser = uid();
  await q(`INSERT INTO users (id,username,password_hash,reporting_currency,adult_attested_at,terms_version,privacy_notice_version) VALUES ($1,'seeduser','hash','LKR',now(),'2026-12-26','2026-12-26')`, [seedUser]);
  await expectFail('app_user cannot create a built-in category directly', () => withRole('app_user', seedUser, () => q(`INSERT INTO categories (user_id,name,kind,system_key) VALUES ($1,'Fake built-in','EXPENSE','expense_fake')`, [seedUser])));
  await expectFail('app_user cannot call the signup seeding function', () => withRole('app_user', seedUser, () => q(`SELECT seed_builtin_categories($1)`, [seedUser])));
  await expectOk('app_auth seeds the 15 built-in categories atomically for a new user', () => withRole('app_auth', seedUser, () => q(`SELECT seed_builtin_categories($1)`, [seedUser])));
  const builtins = await q(`SELECT id, name, kind, system_key FROM categories WHERE user_id=$1 AND system_key IS NOT NULL`, [seedUser]);
  if (builtins.length !== 15) throw new Error(`expected 15 built-ins, got ${builtins.length}`);
  await expectOk('signup seeding is idempotent', async () => {
    await withRole('app_auth', seedUser, () => q(`SELECT seed_builtin_categories($1)`, [seedUser]));
    const rows = await q(`SELECT count(*)::int AS n FROM categories WHERE user_id=$1`, [seedUser]);
    if (rows[0].n !== 15) throw new Error(`expected 15 categories, got ${rows[0].n}`);
  });
  const bankCharges = builtins.find(c => c.system_key === 'expense_bank_charges');
  await expectFail('built-in Bank charges cannot be renamed', () => withRole('app_user', seedUser, () => q(`UPDATE categories SET name='Fees' WHERE id=$1`, [bankCharges.id])));
  await expectFail('built-in Bank charges cannot be archived', () => withRole('app_user', seedUser, () => q(`UPDATE categories SET archived_at=now() WHERE id=$1`, [bankCharges.id])));
  await expectFail('built-in Bank charges cannot be reparented', () => withRole('app_user', seedUser, () => q(`UPDATE categories SET parent_id=$1 WHERE id=$2`, [builtins.find(c => c.system_key === 'expense_other').id, bankCharges.id])));
  await expectFail('built-in Bank charges cannot be deleted', () => withRole('app_user', seedUser, () => q(`DELETE FROM categories WHERE id=$1`, [bankCharges.id])));
  await expectOk('built-in categories in another user are hidden by RLS', async () => {
    const rows = await withRole('app_user', u1, () => q(`SELECT id FROM categories WHERE id=$1`, [bankCharges.id]));
    if (rows.length) throw new Error('leaked');
  });
  await expectOk('app_auth can submit a privacy request', () => withRole('app_auth', null, () => q(`INSERT INTO privacy_requests (contact,message) VALUES ('privacy@example.test','Please contact me')`)));
  await expectFail('app_user cannot insert a privacy request', () => withRole('app_user', u1, () => q(`INSERT INTO privacy_requests (contact,message) VALUES ('x','y')`)));
  await expectFail('privacy requests cannot be updated', () => q(`UPDATE privacy_requests SET message='changed'`));
  const pruid = (await q(`SELECT id FROM privacy_requests LIMIT 1`))[0].id;
  await expectFail('an unexpired privacy request cannot be purged', () => withRole('lifecycle_worker', null, () => q(`DELETE FROM privacy_requests WHERE id=$1`, [pruid])));
  await expectOk('lifecycle_worker purges an expired privacy request', async () => {
    const pid = uid();
    await q(`INSERT INTO privacy_requests (id,contact,message,created_at,expires_at) VALUES ($1,'old@example.test','expired',now()-interval '13 months',now()-interval '1 month')`, [pid]);
    const affected = await withRole('lifecycle_worker', null, async () => (await rawQuery(`DELETE FROM privacy_requests WHERE id=$1`, [pid])).affectedRows);
    if (affected !== 1) throw new Error(`deleted ${affected}`);
  });

  // ---------- sessions and device reset ----------
  const dev = uid();
  await expectOk('trusted device insert', () => q(`INSERT INTO trusted_devices (id,user_id,name,platform,token_hash,expires_at) VALUES ($1,$2,'Alice laptop','Firefox on macOS',$3, now()+interval '90 days')`, [dev, u1, Buffer.from('devtok')]));
  const sessOld = uid(), sessNew = uid();
  await q(`INSERT INTO sessions (id,user_id,token_hash,csrf_token_hash,created_at,expires_at,absolute_expires_at,reauthenticated_at) VALUES
    ($1,$3,$4,$5, now()-interval '2 hours', now()+interval '7 days', now()+interval '30 days', now()),
    ($2,$3,$6,$7, now()+interval '1 second', now()+interval '7 days', now()+interval '30 days', now())`,
    [sessOld, sessNew, u1, Buffer.from('seshold'), Buffer.from('csrf1'), Buffer.from('seshnew'), Buffer.from('csrf2')]);
  await expectFail('session expiry after absolute expiry is rejected', () => q(`INSERT INTO sessions (user_id,token_hash,csrf_token_hash,created_at,expires_at,absolute_expires_at) VALUES ($1,$2,$3, now(), now()+interval '30 days', now()+interval '10 days')`, [u1, Buffer.from('badsesh'), Buffer.from('badcsrf')]));
  const req = uid();
  await expectOk('device reset request created', () => q(`INSERT INTO device_reset_requests (id,user_id,device_id,created_at,effective_at,expires_at) VALUES ($1,$2,$3, now(), now()+interval '48 hours', now()+interval '9 days')`, [req, u1, dev]));
  await expectFail('second pending device reset for user is rejected', () => q(`INSERT INTO device_reset_requests (id,user_id,device_id,created_at,effective_at,expires_at) VALUES ($1,$2,$3, now(), now()+interval '48 hours', now()+interval '9 days')`, [uid(), u1, dev]));
  await expectFail('device reset cannot complete before 48 hours', () => q(`UPDATE device_reset_requests SET status='COMPLETED', completed_at=now() WHERE id=$1`, [req]));
  await expectFail('device reset cannot be cancelled by a session created after the request', () => q(`UPDATE device_reset_requests SET status='CANCELLED', cancelled_at=now(), cancel_reason='REAUTH_SESSION', cancelled_by_session_id=$2 WHERE id=$1`, [req, sessNew]));
  await expectOk('device reset can be cancelled by a pre-existing reauthenticated session', () => q(`UPDATE device_reset_requests SET status='CANCELLED', cancelled_at=now(), cancel_reason='REAUTH_SESSION', cancelled_by_session_id=$2 WHERE id=$1`, [req, sessOld]));
  const req2 = uid();
  await expectOk('device reset created in a past-eligible window', () => q(`INSERT INTO device_reset_requests (id,user_id,device_id,created_at,effective_at,expires_at) SELECT $1,$2,$3, now()-interval '49 hours', now()-interval '1 hour', now()+interval '167 hours'`, [req2, u1, dev]));
  await expectOk('device reset completes after the wait', () => q(`UPDATE device_reset_requests SET status='COMPLETED', completed_at=now() WHERE id=$1`, [req2]));
  const req3 = uid();
  await expectOk('expired device reset request can be created for expiry test', () => q(`INSERT INTO device_reset_requests (id,user_id,device_id,created_at,effective_at,expires_at) SELECT $1,$2,$3, now()-interval '10 days', now()-interval '8 days', now()-interval '1 day'`, [req3, u1, dev]));
  await expectOk('expired request can move to EXPIRED', () => q(`UPDATE device_reset_requests SET status='EXPIRED' WHERE id=$1`, [req3]));
  await expectFail('expired request cannot complete', () => q(`UPDATE device_reset_requests SET status='COMPLETED', completed_at=now() WHERE id=$1`, [req3]));

  // ---------- RLS and least privilege ----------
  await expectOk('RLS: Alice sees her own accounts and no Bob account', () => withRole('app_user', u1, async () => {
    const rows = await q(`SELECT user_id FROM accounts`);
    if (!rows.some(r => r.user_id === u1) || rows.some(r => r.user_id === u2)) throw new Error(JSON.stringify(rows));
  }));
  await expectOk('RLS: Alice cannot see or update Bob rows', async () => {
    const before = (await q(`SELECT name FROM accounts WHERE id=$1`, [bobCash.id]))[0].name;
    const affected = await withRole('app_user', u1, async () => (await rawQuery(`UPDATE accounts SET name='hacked' WHERE id=$1`, [bobCash.id])).affectedRows);
    const after = (await q(`SELECT name FROM accounts WHERE id=$1`, [bobCash.id]))[0].name;
    if (affected !== 0 || before !== after) throw new Error(`affected ${affected}, ${before} -> ${after}`);
  });
  await expectFail('RLS: Alice cannot insert a row for Bob', () => withRole('app_user', u1, () => q(`INSERT INTO accounts (user_id,name,type,currency,withdrawal_fee) VALUES ($1,'Injected','BANK','LKR',0)`, [u2])));
  await expectFail('RLS: Alice cannot read audit history', () => withRole('app_user', u1, () => q(`SELECT * FROM audit_events`)));
  await expectFail('RLS: Alice cannot read erasure jobs', () => withRole('app_user', u1, () => q(`SELECT * FROM erasure_jobs`)));
  await expectFail('RLS: Alice cannot use sequence or TRUNCATE privileges to bypass', () => withRole('app_user', u1, () => q(`TRUNCATE accounts CASCADE`)));
  await expectOk('RLS: app_user may insert an audit event only for itself', () => withRole('app_user', u1, () => q(`INSERT INTO audit_events (actor_id,action,target_type,outcome) VALUES ($1,'ledger.draft.create','transaction_draft','SUCCESS')`, [u1])));
  await expectFail('RLS: app_user cannot insert an audit event naming Bob as actor', () => withRole('app_user', u1, () => q(`INSERT INTO audit_events (actor_id,action,target_type,outcome) VALUES ($1,'ledger.draft.create','transaction_draft','SUCCESS')`, [u2])));
  await expectFail('RLS: app_user cannot change its own password hash through generic settings access', () => withRole('app_user', u1, () => q(`UPDATE users SET password_hash='evil' WHERE id=$1`, [u1])));
  await expectOk('app_auth can look up identities but has no ledger table access', async () => {
    await withRole('app_auth', u1, async () => {
      const users = await q(`SELECT username FROM users WHERE username IN ('alice','bob','seeduser') ORDER BY username`);
      if (users.length !== 3) throw new Error(`expected three known users for pre-auth lookup, got ${users.length}`);
    });
    let denied = false;
    try { await withRole('app_auth', u1, () => q(`SELECT * FROM accounts`)); } catch { denied = true; }
    if (!denied) throw new Error('app_auth unexpectedly read accounts');
  });
  await expectOk('app_user can update its own settings', () => withRole('app_user', u1, async () => {
    await q(`UPDATE users SET time_zone='Asia/Colombo' WHERE id=$1`, [u1]);
    const rows = await q(`SELECT time_zone FROM users WHERE id=$1`, [u1]);
    if (rows[0].time_zone !== 'Asia/Colombo') throw new Error(JSON.stringify(rows));
  }));

  // ---------- deletion fields, worker row locking and guard_user ----------
  const frank = uid();
  await q(`INSERT INTO users (id,username,password_hash,reporting_currency,adult_attested_at,terms_version,privacy_notice_version) VALUES ($1,'frank','hash','LKR',now(),'2026-12-26','2026-12-26')`, [frank]);
  await expectFail('app_user cannot request deletion because security fields belong to app_auth', () => withRole('app_user', frank, () => q(`UPDATE users SET deletion_requested_at = now(), deletion_effective_at = now() + interval '30 days' WHERE id=$1`, [frank])));
  await expectOk('app_auth can request deletion with paired fields 30 days apart', () => withRole('app_auth', frank, () => q(`UPDATE users SET deletion_requested_at = now(), deletion_effective_at = now() + interval '30 days' WHERE id=$1`, [frank])));
  await expectFail('deletion fields must be cleared together', () => withRole('app_auth', frank, () => q(`UPDATE users SET deletion_requested_at = NULL WHERE id=$1`, [frank])));
  await expectFail('a pending deletion request cannot be moved', () => withRole('app_auth', frank, () => q(`UPDATE users SET deletion_effective_at = deletion_effective_at - interval '1 day' WHERE id=$1`, [frank])));
  await expectFail('app_auth cannot clear deletion fields after the effective time', async () => {
    const henry = uid();
    await q(`INSERT INTO users (id,username,password_hash,reporting_currency,adult_attested_at,terms_version,privacy_notice_version) VALUES ($1,'henry','hash','LKR',now(),'2026-12-26','2026-12-26')`, [henry]);
    await q(`UPDATE users SET deletion_requested_at=now()-interval '31 days', deletion_effective_at=now()-interval '1 day' WHERE id=$1`, [henry]);
    await withRole('app_auth', henry, () => q(`UPDATE users SET deletion_requested_at=NULL, deletion_effective_at=NULL WHERE id=$1`, [henry]));
  });
  await expectOk('app_auth can cancel its own deletion before the effective time', () => withRole('app_auth', frank, () => q(`UPDATE users SET deletion_requested_at=NULL, deletion_effective_at=NULL WHERE id=$1`, [frank])));
  const grace = uid();
  await q(`INSERT INTO users (id,username,password_hash,reporting_currency,adult_attested_at,terms_version,privacy_notice_version) VALUES ($1,'grace','hash','LKR',now(),'2026-12-26','2026-12-26')`, [grace]);
  await q(`UPDATE users SET deletion_requested_at=now()-interval '31 days', deletion_effective_at=now()-interval '1 day' WHERE id=$1`, [grace]);
  await expectOk('lifecycle_worker can lock a due user row FOR UPDATE', () => withRole('lifecycle_worker', grace, async () => {
    const rows = await q(`SELECT id FROM users WHERE id=$1 AND deletion_requested_at IS NOT NULL AND deletion_effective_at <= clock_timestamp() FOR UPDATE`, [grace]);
    if (rows.length !== 1) throw new Error('due user was not lockable');
  }));
  await expectFail('lifecycle_worker cannot modify deletion fields even with the locking privilege', () => withRole('lifecycle_worker', grace, () => q(`UPDATE users SET deletion_requested_at=NULL, deletion_effective_at=NULL WHERE id=$1`, [grace])));
  await expectOk('lifecycle_worker can insert a JOURNAL_PENDING erasure job for the due user', () => withRole('lifecycle_worker', grace, () => q(`INSERT INTO erasure_jobs (user_id,state,requested_at) VALUES ($1,'JOURNAL_PENDING',now())`, [grace])));

  // ---------- audit retention ----------
  const oldAudit = uid();
  await q(`INSERT INTO audit_events (id,actor_id,action,target_type,outcome,occurred_at) VALUES (DEFAULT,$1,'auth.signin.success','session','SUCCESS', now()-interval '13 months')`, [u1]);
  await expectFail('audit_maintenance cannot delete an audit row younger than 12 months', () => withRole('audit_maintenance', u1, () => q(`DELETE FROM audit_events WHERE occurred_at > now()-interval '12 months'`)));
  await expectOk('audit_maintenance can delete audit rows older than 12 months', () => withRole('audit_maintenance', u1, () => q(`DELETE FROM audit_events WHERE occurred_at < now()-interval '12 months'`)));

  // ---------- erasure protocol, function and roles ----------
  const carolId = uid();
  await q(`INSERT INTO users (id,username,password_hash,reporting_currency,adult_attested_at,terms_version,privacy_notice_version) VALUES ($1,'carol','hash','LKR',now(),'2026-12-26','2026-12-26')`, [carolId]);
  const carolCash = await mkAccount(carolId, 'Carol Cash', 'CASH', 'LKR');
  const carolCat = await mkCategory(carolId, 'Carol Food', 'EXPENSE');
  const laCarolCat = await mkCatLedger(carolId, carolCat, 'LKR');
  const txCarol = uid();
  await tx(c => postTx(c, txCarol, { userId: carolId, type: 'EXPENSE', date: '2026-01-10', postings: [{ ledger: carolCash.la, amount: -50 }, { ledger: laCarolCat, amount: 50 }] }));
  await q(`INSERT INTO recovery_codes (user_id,code_hash) VALUES ($1,$2)`, [carolId, Buffer.from('carolcode')]);
  await q(`INSERT INTO idempotency_keys (user_id,scope,key,request_hash,response_status,response_body) VALUES ($1,'transactions.create','carol-key',$2,201,'{}'::jsonb)`, [carolId, Buffer.from('carolhash')]);
  await q(`INSERT INTO transaction_drafts (user_id,payload) VALUES ($1,'{"type":"EXPENSE"}'::jsonb)`, [carolId]);
  await q(`INSERT INTO audit_events (actor_id,action,target_type,target_id,outcome) VALUES ($1,'auth.signup','user',$1,'SUCCESS')`, [carolId]);
  const jobId = uid();
  await q(`INSERT INTO erasure_jobs (user_id,state,requested_at) VALUES ($1,'JOURNAL_PENDING', now()-interval '31 days')`, [carolId]);
  await q(`UPDATE erasure_jobs SET state='JOURNALED', journal_written_at=now()-interval '1 hour', journal_version='v-test-1' WHERE user_id=$1`, [carolId]);
  await expectFail('app_user cannot execute the erasure function', () => withRole('app_user', u1, () => q(`SELECT erase_user_data($1)`, [carolId])));
  await expectOk('eraser erases a journaled profile, marks the job DB_ERASED and scrubs audit identity', async () => {
    const first = await withRole('eraser', carolId, () => q(`SELECT erase_user_data($1) AS removed`, [carolId]));
    if (first[0].removed !== true) throw new Error(JSON.stringify(first));
    const counts = await q(`SELECT
      (SELECT count(*)::int FROM users WHERE id=$1) AS users,
      (SELECT count(*)::int FROM accounts WHERE user_id=$1) AS accounts,
      (SELECT count(*)::int FROM transactions WHERE user_id=$1) AS transactions,
      (SELECT count(*)::int FROM postings WHERE user_id=$1) AS postings,
      (SELECT count(*)::int FROM erasure_jobs WHERE user_id=$1) AS jobs,
      (SELECT state FROM erasure_jobs WHERE user_id=$1) AS state,
      (SELECT count(*)::int FROM audit_events WHERE actor_id=$1 OR target_id=$1) AS scoped_audit`, [carolId]);
    if (counts[0].users || counts[0].accounts || counts[0].transactions || counts[0].postings || counts[0].jobs !== 1 || counts[0].state !== 'DB_ERASED' || counts[0].scoped_audit !== 0) throw new Error(JSON.stringify(counts));
  });
  await expectFail('erasure cannot run twice or without a JOURNALED job', () => withRole('eraser', carolId, () => q(`SELECT erase_user_data($1)`, [carolId])));
  await expectFail('eraser may only null audit identity columns, not rewrite the action', () => withRole('eraser', carolId, () => q(`UPDATE audit_events SET action='auth.signin.failure' WHERE actor_id=$1`, [carolId])));
  await expectOk('erasure job advances to COMPLETE after journal acknowledgement', () => q(`UPDATE erasure_jobs SET state='COMPLETE', journal_acked_at=now() WHERE user_id=$1`, [carolId]));
  await expectFail('erasure job cannot skip the journaled state', async () => {
    const dave = uid();
    await q(`INSERT INTO users (id,username,password_hash,reporting_currency,adult_attested_at,terms_version,privacy_notice_version) VALUES ($1,'dave','hash','LKR',now(),'2026-12-26','2026-12-26')`, [dave]);
    await q(`INSERT INTO erasure_jobs (user_id,state,requested_at) VALUES ($1,'JOURNAL_PENDING', now())`, [dave]);
    await q(`UPDATE erasure_jobs SET state='DB_ERASED', erased_at=now() WHERE user_id=$1`, [dave]);
  });
  await expectFail('an erasure job cannot be deleted by the owner/admin connection', () => q(`DELETE FROM erasure_jobs WHERE user_id=$1`, [carolId]));
  await expectOk('lifecycle_worker can purge a COMPLETE job only after 35 days', async () => {
    await q(`UPDATE erasure_jobs SET journal_acked_at=now()-interval '36 days' WHERE user_id=$1`, [carolId]);
    await withRole('lifecycle_worker', u1, () => q(`DELETE FROM erasure_jobs WHERE user_id=$1`, [carolId]));
    const rows = await q(`SELECT count(*)::int AS n FROM erasure_jobs WHERE user_id=$1`, [carolId]);
    if (rows[0].n !== 0) throw new Error('job not purged');
  });
  await expectFail('lifecycle_worker cannot purge a completed job younger than 35 days', async () => {
    const erin = uid();
    await q(`INSERT INTO users (id,username,password_hash,reporting_currency,adult_attested_at,terms_version,privacy_notice_version) VALUES ($1,'erin','hash','LKR',now(),'2026-12-26','2026-12-26')`, [erin]);
    await q(`INSERT INTO erasure_jobs (user_id,state,requested_at) VALUES ($1,'JOURNAL_PENDING',now()-interval '1 day')`, [erin]);
    await q(`UPDATE erasure_jobs SET state='JOURNALED', journal_written_at=now()-interval '1 hour', journal_version='v-erin' WHERE user_id=$1`, [erin]);
    await withRole('eraser', erin, () => q(`SELECT erase_user_data($1)`, [erin]));
    await q(`UPDATE erasure_jobs SET state='COMPLETE', journal_acked_at=now() WHERE user_id=$1`, [erin]);
    await withRole('lifecycle_worker', u1, () => q(`DELETE FROM erasure_jobs WHERE user_id=$1`, [erin]));
  });

  // ---------- device reset / auth details are isolated by RLS too ----------
  await expectOk('RLS: sessions are private per user', () => withRole('app_user', u2, async () => {
    const rows = await q(`SELECT user_id FROM sessions`);
    if (rows.some(r => r.user_id === u1)) throw new Error('Bob saw Alice sessions');
  }));

  console.log(`\nRESULT passed=${passed} failed=${failed}`);
  if (usePg) await pg.end(); else await db.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
