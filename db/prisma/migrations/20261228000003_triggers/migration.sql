-- Seer V0.2 trigger functions

CREATE OR REPLACE FUNCTION guard_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.username <> OLD.username THEN RAISE EXCEPTION 'username is immutable' USING ERRCODE = 'SE001'; END IF;
    IF NEW.adult_attested_at <> OLD.adult_attested_at
       OR NEW.terms_version <> OLD.terms_version
       OR NEW.privacy_notice_version <> OLD.privacy_notice_version THEN
      RAISE EXCEPTION 'attestation and notice versions are immutable' USING ERRCODE = 'SE002';
    END IF;
    IF current_user = 'lifecycle_worker' THEN
      RAISE EXCEPTION 'lifecycle_worker may lock but not modify user rows' USING ERRCODE = 'SE003';
    END IF;
    IF OLD.deletion_effective_at IS NOT NULL AND OLD.deletion_effective_at <= clock_timestamp()
       AND NEW.deletion_effective_at IS NULL THEN
      RAISE EXCEPTION 'deletion grace period has ended' USING ERRCODE = 'SE004';
    END IF;
    IF OLD.deletion_requested_at IS NOT NULL AND NEW.deletion_requested_at IS NOT NULL
       AND (NEW.deletion_requested_at <> OLD.deletion_requested_at
            OR NEW.deletion_effective_at <> OLD.deletion_effective_at) THEN
      RAISE EXCEPTION 'a deletion request is fixed until it is cancelled' USING ERRCODE = 'SE005';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_user BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION guard_user();

CREATE OR REPLACE FUNCTION create_account_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO ledger_accounts (user_id, kind, currency, account_id)
  VALUES (NEW.user_id, 'ACCOUNT', NEW.currency, NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER accounts_create_ledger AFTER INSERT ON accounts
  FOR EACH ROW EXECUTE FUNCTION create_account_ledger();

CREATE OR REPLACE FUNCTION guard_ledger_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'eraser' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'ledger accounts are immutable' USING ERRCODE = 'SE006'; END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.kind = 'ACCOUNT' AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'ledger accounts are deleted only with their owner or through erasure' USING ERRCODE = 'SE007';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_ledger_account BEFORE UPDATE OR DELETE ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION guard_ledger_account();

CREATE OR REPLACE FUNCTION guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dp smallint;
  acct_balance numeric;
BEGIN
  SELECT decimal_places INTO dp FROM currencies WHERE code = NEW.currency;
  IF NEW.withdrawal_fee IS NOT NULL AND NEW.withdrawal_fee <> round(NEW.withdrawal_fee, dp) THEN
    RAISE EXCEPTION 'withdrawal fee has too many decimal places for %', NEW.currency USING ERRCODE = 'SE008';
  END IF;
  IF NEW.credit_limit IS NOT NULL AND NEW.credit_limit <> round(NEW.credit_limit, dp) THEN
    RAISE EXCEPTION 'credit limit has too many decimal places for %', NEW.currency USING ERRCODE = 'SE009';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'eraser' THEN RETURN OLD; END IF;
    IF EXISTS (SELECT 1 FROM ledger_accounts l JOIN postings p ON p.ledger_account_id = l.id WHERE l.account_id = OLD.id) THEN
      RAISE EXCEPTION 'account with postings cannot be deleted' USING ERRCODE = 'SE010';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.type <> OLD.type OR NEW.currency <> OLD.currency)
       AND EXISTS (SELECT 1 FROM ledger_accounts l WHERE l.account_id = OLD.id) THEN
      RAISE EXCEPTION 'account type and currency are fixed once a ledger account exists' USING ERRCODE = 'SE011';
    END IF;
    IF OLD.status = 'ACTIVE' AND NEW.status = 'ARCHIVED' THEN
      SELECT COALESCE(SUM(p.amount), 0) INTO acct_balance
      FROM ledger_accounts l
      JOIN postings p ON p.ledger_account_id = l.id
      JOIN transactions t ON t.id = p.transaction_id AND t.status = 'POSTED'
      WHERE l.account_id = OLD.id;
      IF acct_balance <> 0 THEN
        RAISE EXCEPTION 'account can be archived only at a zero balance' USING ERRCODE = 'SE012';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_account BEFORE INSERT OR UPDATE OR DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION guard_account();

CREATE OR REPLACE FUNCTION guard_category() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'eraser' THEN RETURN OLD; END IF;
    IF OLD.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'built-in categories cannot be deleted' USING ERRCODE = 'SE013';
    END IF;
    IF EXISTS (SELECT 1 FROM ledger_accounts WHERE category_id = OLD.id)
       OR EXISTS (SELECT 1 FROM categories WHERE user_id = OLD.user_id AND parent_id = OLD.id)
       OR EXISTS (SELECT 1 FROM budgets WHERE user_id = OLD.user_id AND category_id = OLD.id) THEN
      RAISE EXCEPTION 'only an unused category can be deleted; archive it instead' USING ERRCODE = 'SE014';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.system_key IS NOT NULL THEN
    IF NEW.user_id <> OLD.user_id OR NEW.name <> OLD.name OR NEW.kind <> OLD.kind
       OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
       OR NEW.archived_at IS DISTINCT FROM OLD.archived_at
       OR NEW.system_key IS DISTINCT FROM OLD.system_key THEN
      RAISE EXCEPTION 'built-in categories cannot be renamed, archived, reparented or changed' USING ERRCODE = 'SE015';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.system_key IS NOT NULL AND current_user = 'app_user' THEN
    RAISE EXCEPTION 'built-in categories are created only by signup seeding' USING ERRCODE = 'SE016';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.system_key IS DISTINCT FROM OLD.system_key THEN
    RAISE EXCEPTION 'category system key is immutable' USING ERRCODE = 'SE017';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.kind <> OLD.kind THEN
    IF EXISTS (SELECT 1 FROM ledger_accounts WHERE category_id = OLD.id)
       OR EXISTS (SELECT 1 FROM categories WHERE user_id = OLD.user_id AND parent_id = OLD.id)
       OR EXISTS (SELECT 1 FROM budgets WHERE user_id = OLD.user_id AND category_id = OLD.id) THEN
      RAISE EXCEPTION 'category kind is fixed once used, budgeted or with children' USING ERRCODE = 'SE018';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
    SELECT kind, archived_at INTO parent FROM categories
      WHERE user_id = NEW.user_id AND id = NEW.parent_id;
    IF FOUND AND parent.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'cannot unarchive a subcategory under an archived parent' USING ERRCODE = 'SE019';
    END IF;
  END IF;
  IF NEW.archived_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.archived_at IS NULL) THEN
    IF EXISTS (SELECT 1 FROM categories WHERE user_id = NEW.user_id AND parent_id = NEW.id AND archived_at IS NULL) THEN
      RAISE EXCEPTION 'archive subcategories before archiving their parent' USING ERRCODE = 'SE020';
    END IF;
  END IF;
  IF NEW.parent_id IS NOT NULL THEN
    IF NEW.parent_id = NEW.id THEN RAISE EXCEPTION 'category cannot be its own parent' USING ERRCODE = 'SE021'; END IF;
    SELECT kind, archived_at INTO parent FROM categories WHERE user_id = NEW.user_id AND id = NEW.parent_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'parent category not found for user' USING ERRCODE = 'SE022'; END IF;
    IF parent.kind <> NEW.kind THEN RAISE EXCEPTION 'subcategory must have the same kind as its parent' USING ERRCODE = 'SE023'; END IF;
    IF parent.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
      RAISE EXCEPTION 'cannot place an active category under an archived parent' USING ERRCODE = 'SE024';
    END IF;
    IF EXISTS (
      WITH RECURSIVE ancestors(id) AS (
        SELECT NEW.parent_id
        UNION
        SELECT c.parent_id FROM categories c JOIN ancestors a ON c.id = a.id
        WHERE c.user_id = NEW.user_id AND c.parent_id IS NOT NULL
      )
      SELECT 1 FROM ancestors WHERE id = NEW.id
    ) THEN
      RAISE EXCEPTION 'category cycle detected' USING ERRCODE = 'SE025';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_category BEFORE INSERT OR UPDATE OR DELETE ON categories
  FOR EACH ROW EXECUTE FUNCTION guard_category();

CREATE OR REPLACE FUNCTION guard_tag() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'eraser' THEN RETURN OLD; END IF;
    IF EXISTS (SELECT 1 FROM transaction_tags WHERE tag_id = OLD.id) THEN
      RAISE EXCEPTION 'a used tag can be archived but not deleted' USING ERRCODE = 'SE026';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id <> OLD.user_id THEN RAISE EXCEPTION 'tag owner is immutable' USING ERRCODE = 'SE027'; END IF;
    IF NEW.name <> OLD.name AND EXISTS (SELECT 1 FROM transaction_tags WHERE tag_id = OLD.id) THEN
      RAISE EXCEPTION 'a used tag cannot be renamed' USING ERRCODE = 'SE028';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'a tag starts active' USING ERRCODE = 'SE029';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_tag BEFORE INSERT OR UPDATE OR DELETE ON tags
  FOR EACH ROW EXECUTE FUNCTION guard_tag();

CREATE OR REPLACE FUNCTION guard_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tz text;
  local_today date;
  posting_count integer;
  ccy_count integer;
  orig transactions%ROWTYPE;
  acct_account uuid;
  acct_type text;
  acct_amount numeric;
  src_ccy char(3);
  sys_pos integer;
  sys_neg integer;
  sys_ccy integer;
  orig_ccy char(3);
  new_ccy char(3);
  cat record;
  orig_cat_amount numeric;
  previous_cat_refund numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'POSTED' AND current_user <> 'eraser' THEN
      RAISE EXCEPTION 'posted transactions are immutable' USING ERRCODE = 'SE030';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'POSTED' THEN
    RAISE EXCEPTION 'posted transactions are immutable' USING ERRCODE = 'SE031';
  END IF;
  SELECT time_zone INTO tz FROM users WHERE id = NEW.user_id;
  local_today := (now() AT TIME ZONE COALESCE(tz, 'UTC'))::date;
  IF NEW.effective_date < DATE '2000-01-01' OR NEW.effective_date > local_today THEN
    RAISE EXCEPTION 'effective date % outside allowed range (2000-01-01 to %)', NEW.effective_date, local_today USING ERRCODE = 'SE032';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' OR NEW.posted_at IS NOT NULL THEN
      RAISE EXCEPTION 'transactions must be inserted as draft without posted_at' USING ERRCODE = 'SE033';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.user_id <> OLD.user_id OR NEW.type <> OLD.type THEN
    RAISE EXCEPTION 'transaction user and type are fixed' USING ERRCODE = 'SE034';
  END IF;
  IF NEW.status = 'DRAFT' THEN RETURN NEW; END IF;
  IF OLD.status <> 'DRAFT' THEN RAISE EXCEPTION 'invalid status transition' USING ERRCODE = 'SE035'; END IF;

  SELECT count(*) INTO posting_count FROM postings WHERE transaction_id = NEW.id;
  IF posting_count < 2 THEN RAISE EXCEPTION 'at least two postings required' USING ERRCODE = 'SE036'; END IF;
  IF EXISTS (SELECT 1 FROM postings WHERE transaction_id = NEW.id GROUP BY currency HAVING sum(amount) <> 0) THEN
    RAISE EXCEPTION 'unbalanced transaction' USING ERRCODE = 'SE037';
  END IF;
  SELECT count(DISTINCT currency) INTO ccy_count FROM postings WHERE transaction_id = NEW.id;

  IF EXISTS (
    SELECT 1 FROM postings p JOIN currencies c ON c.code = p.currency
    WHERE p.transaction_id = NEW.id AND p.amount <> round(p.amount, c.decimal_places)
  ) THEN RAISE EXCEPTION 'amount has too many decimal places for its currency' USING ERRCODE = 'SE038'; END IF;

  -- Serialize posting against concurrent account/category archive or tag archive.
  PERFORM 1 FROM accounts a
    WHERE a.id IN (
      SELECT l.account_id FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.account_id IS NOT NULL)
    ORDER BY a.id FOR SHARE;
  PERFORM 1 FROM categories c
    WHERE c.id IN (
      SELECT l.category_id FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.category_id IS NOT NULL)
    ORDER BY c.id FOR SHARE;
  PERFORM 1 FROM tags tg
    WHERE tg.id IN (SELECT tag_id FROM transaction_tags WHERE transaction_id = NEW.id)
    ORDER BY tg.id FOR SHARE;

  IF EXISTS (
    SELECT 1 FROM postings p
    JOIN ledger_accounts l ON l.id = p.ledger_account_id
    JOIN accounts a ON a.id = l.account_id
    WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND a.status <> 'ACTIVE'
  ) THEN RAISE EXCEPTION 'posting to an archived account' USING ERRCODE = 'SE039'; END IF;

  IF EXISTS (
    SELECT 1 FROM postings p
    JOIN ledger_accounts l ON l.id = p.ledger_account_id
    JOIN categories c ON c.id = l.category_id
    WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.archived_at IS NOT NULL
      AND NEW.type <> 'REVERSAL'
      AND NOT (NEW.type = 'REFUND' AND NEW.original_transaction_id IS NOT NULL)
  ) THEN RAISE EXCEPTION 'posting to an archived category' USING ERRCODE = 'SE040'; END IF;

  IF EXISTS (
    SELECT 1 FROM transaction_tags tt JOIN tags tg ON tg.id = tt.tag_id
    WHERE tt.transaction_id = NEW.id AND tg.archived_at IS NOT NULL
  ) THEN RAISE EXCEPTION 'transaction uses an archived tag' USING ERRCODE = 'SE041'; END IF;

  -- Currency structure and FX-field ownership.
  IF NEW.type = 'TRANSFER' THEN
    IF ccy_count > 2 THEN RAISE EXCEPTION 'a transfer spans at most two currencies' USING ERRCODE = 'SE042'; END IF;
    IF ccy_count = 2 THEN
      IF NEW.fx_rate IS NULL OR NEW.fx_rate_date IS NULL OR NEW.fx_rate_source IS NULL THEN
        RAISE EXCEPTION 'cross-currency transfer requires rate, date and source' USING ERRCODE = 'SE043';
      END IF;
    ELSIF NEW.fx_rate IS NOT NULL OR NEW.fx_rate_date IS NOT NULL OR NEW.fx_rate_source IS NOT NULL THEN
      RAISE EXCEPTION 'a same-currency transfer carries no FX fields' USING ERRCODE = 'SE044';
    END IF;
  ELSIF NEW.type = 'REVERSAL' THEN
    IF ccy_count > 2 THEN RAISE EXCEPTION 'a reversal spans at most two currencies' USING ERRCODE = 'SE045'; END IF;
  ELSE
    IF ccy_count <> 1 THEN RAISE EXCEPTION 'only a cross-currency transfer may span currencies' USING ERRCODE = 'SE046'; END IF;
    IF NEW.fx_rate IS NOT NULL OR NEW.fx_rate_date IS NOT NULL OR NEW.fx_rate_source IS NOT NULL THEN
      RAISE EXCEPTION 'FX fields apply only to a cross-currency transfer and its reversal' USING ERRCODE = 'SE047';
    END IF;
  END IF;

  -- ----- OPENING_BALANCE -----
  IF NEW.type = 'OPENING_BALANCE' THEN
    IF ccy_count <> 1 OR posting_count <> 2
       OR (SELECT count(*) FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
           WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT') <> 1
       OR (SELECT count(*) FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
           WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM' AND l.system_code = 'OPENING_EQUITY') <> 1
    THEN RAISE EXCEPTION 'opening balance needs one account posting and one opening-equity posting' USING ERRCODE = 'SE048'; END IF;
    SELECT l.account_id, a.type, p.amount INTO acct_account, acct_type, acct_amount
      FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN accounts a ON a.id = l.account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT';
    PERFORM 1 FROM accounts WHERE id = acct_account FOR UPDATE;
    IF acct_type = 'CARD' AND acct_amount >= 0 THEN
      RAISE EXCEPTION 'a credit-card opening balance is debt stored as a negative balance' USING ERRCODE = 'SE049';
    END IF;
    IF EXISTS (
      SELECT 1 FROM transactions t
      JOIN postings p ON p.transaction_id = t.id
      JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE t.user_id = NEW.user_id AND t.id <> NEW.id AND t.type = 'OPENING_BALANCE' AND t.status = 'POSTED'
        AND l.kind = 'ACCOUNT' AND l.account_id = acct_account
        AND NOT EXISTS (
          SELECT 1 FROM transactions r
          WHERE r.user_id = NEW.user_id AND r.original_transaction_id = t.id
            AND r.type = 'REVERSAL' AND r.status = 'POSTED')
    ) THEN RAISE EXCEPTION 'account already has an opening balance' USING ERRCODE = 'SE050'; END IF;

  -- ----- INCOME -----
  ELSIF NEW.type = 'INCOME' THEN
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') THEN
      RAISE EXCEPTION 'income cannot use a system account' USING ERRCODE = 'SE051';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount <= 0) THEN
      RAISE EXCEPTION 'income account postings must be positive' USING ERRCODE = 'SE052';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      LEFT JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
        AND (c.id IS NULL OR c.kind <> 'INCOME' OR p.amount >= 0)) THEN
      RAISE EXCEPTION 'income needs a negative income-category posting' USING ERRCODE = 'SE053';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount > 0)
      OR NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.kind = 'INCOME' AND p.amount < 0)
    THEN RAISE EXCEPTION 'income needs a receiving account and an income category' USING ERRCODE = 'SE054'; END IF;

  -- ----- EXPENSE -----
  ELSIF NEW.type = 'EXPENSE' THEN
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') THEN
      RAISE EXCEPTION 'expense cannot use a system account' USING ERRCODE = 'SE055';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount >= 0) THEN
      RAISE EXCEPTION 'expense account postings must be negative' USING ERRCODE = 'SE056';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      LEFT JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
        AND (c.id IS NULL OR c.kind <> 'EXPENSE' OR p.amount <= 0)) THEN
      RAISE EXCEPTION 'expense needs a positive expense-category posting' USING ERRCODE = 'SE057';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount < 0)
      OR NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.kind = 'EXPENSE' AND p.amount > 0)
    THEN RAISE EXCEPTION 'expense needs a paying account and an expense category' USING ERRCODE = 'SE058'; END IF;

  -- ----- TRANSFER -----
  ELSIF NEW.type = 'TRANSFER' THEN
    IF ccy_count = 1 THEN
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') THEN
        RAISE EXCEPTION 'a same-currency transfer cannot use a clearing account' USING ERRCODE = 'SE059';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        LEFT JOIN categories c ON c.id = l.category_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
          AND (c.id IS NULL OR c.kind <> 'EXPENSE' OR p.amount <= 0)) THEN
        RAISE EXCEPTION 'a transfer fee must be a positive expense-category posting' USING ERRCODE = 'SE060';
      END IF;
      SELECT count(*) FILTER (WHERE total < 0), count(*) FILTER (WHERE total > 0)
        INTO sys_neg, sys_pos
      FROM (
        SELECT sum(p.amount) AS total
        FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT'
        GROUP BY p.ledger_account_id
      ) balances;
      IF sys_neg <> 1 OR sys_pos <> 1 THEN
        RAISE EXCEPTION 'transfer needs exactly one source and one destination account' USING ERRCODE = 'SE061';
      END IF;
    ELSE
      -- Cross-currency: one source currency (clearing positive) and one destination currency (clearing negative).
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM' AND l.system_code <> 'FX_CLEARING') THEN
        RAISE EXCEPTION 'a cross-currency transfer uses only FX clearing accounts' USING ERRCODE = 'SE062';
      END IF;
      IF (SELECT count(DISTINCT p.currency) FROM postings p
          JOIN ledger_accounts l ON l.id = p.ledger_account_id
          WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') <> 2 THEN
        RAISE EXCEPTION 'a cross-currency transfer needs clearing postings in both currencies' USING ERRCODE = 'SE063';
      END IF;
      SELECT count(*) INTO sys_pos FROM (
        SELECT p.currency FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM'
        GROUP BY p.currency HAVING sum(p.amount) > 0) s;
      SELECT count(*) INTO sys_neg FROM (
        SELECT p.currency FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM'
        GROUP BY p.currency HAVING sum(p.amount) < 0) s;
      SELECT count(*) INTO sys_ccy FROM (
        SELECT p.currency FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM' GROUP BY p.currency) s;
      IF sys_pos <> 1 OR sys_neg <> 1 OR sys_ccy <> 2 THEN
        RAISE EXCEPTION 'cross-currency clearing must be positive in the source currency and negative in the destination currency' USING ERRCODE = 'SE064';
      END IF;
      SELECT min(p.currency::text)::char(3) INTO src_ccy FROM (
        SELECT p.currency FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM'
        GROUP BY p.currency HAVING sum(p.amount) > 0) s
        JOIN postings p ON p.currency = s.currency;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency = src_ccy AND l.kind = 'ACCOUNT' AND p.amount >= 0) THEN
        RAISE EXCEPTION 'source-currency account postings must be negative' USING ERRCODE = 'SE065';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        LEFT JOIN categories c ON c.id = l.category_id
        WHERE p.transaction_id = NEW.id AND p.currency = src_ccy AND l.kind = 'CATEGORY'
          AND (c.id IS NULL OR c.kind <> 'EXPENSE' OR p.amount <= 0)) THEN
        RAISE EXCEPTION 'a cross-currency transfer fee must be a positive expense in the source currency' USING ERRCODE = 'SE066';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency = src_ccy AND l.kind = 'SYSTEM' AND p.amount <= 0) THEN
        RAISE EXCEPTION 'source-currency clearing postings must be positive' USING ERRCODE = 'SE067';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency <> src_ccy AND l.kind = 'CATEGORY') THEN
        RAISE EXCEPTION 'a cross-currency fee is charged only in the source currency' USING ERRCODE = 'SE068';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency <> src_ccy AND l.kind = 'ACCOUNT' AND p.amount <= 0) THEN
        RAISE EXCEPTION 'destination-currency account postings must be positive' USING ERRCODE = 'SE069';
      END IF;
      IF EXISTS (
        SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND p.currency <> src_ccy AND l.kind = 'SYSTEM' AND p.amount >= 0) THEN
        RAISE EXCEPTION 'destination-currency clearing postings must be negative' USING ERRCODE = 'SE070';
      END IF;
      IF (SELECT count(DISTINCT p.ledger_account_id) FROM postings p
          JOIN ledger_accounts l ON l.id = p.ledger_account_id
          WHERE p.transaction_id = NEW.id AND p.currency = src_ccy AND l.kind = 'ACCOUNT') <> 1
        OR (SELECT count(DISTINCT p.ledger_account_id) FROM postings p
          JOIN ledger_accounts l ON l.id = p.ledger_account_id
          WHERE p.transaction_id = NEW.id AND p.currency <> src_ccy AND l.kind = 'ACCOUNT') <> 1
      THEN RAISE EXCEPTION 'cross-currency transfer needs one source and one destination account' USING ERRCODE = 'SE071'; END IF;
    END IF;

  -- ----- REFUND -----
  ELSIF NEW.type = 'REFUND' THEN
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'SYSTEM') THEN
      RAISE EXCEPTION 'refund cannot use a system account' USING ERRCODE = 'SE072';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount <= 0) THEN
      RAISE EXCEPTION 'refund account postings must be positive' USING ERRCODE = 'SE073';
    END IF;
    IF EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      LEFT JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
        AND (c.id IS NULL OR c.kind <> 'EXPENSE' OR p.amount >= 0)) THEN
      RAISE EXCEPTION 'refund needs a negative expense-category posting' USING ERRCODE = 'SE074';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'ACCOUNT' AND p.amount > 0)
      OR NOT EXISTS (
      SELECT 1 FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
      JOIN categories c ON c.id = l.category_id
      WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY' AND c.kind = 'EXPENSE' AND p.amount < 0)
    THEN RAISE EXCEPTION 'refund needs a receiving account and an expense category' USING ERRCODE = 'SE075'; END IF;

    IF NEW.original_transaction_id IS NOT NULL THEN
      SELECT * INTO orig FROM transactions
        WHERE user_id = NEW.user_id AND id = NEW.original_transaction_id FOR UPDATE;
      IF NOT FOUND OR orig.status <> 'POSTED' OR orig.type <> 'EXPENSE' THEN
        RAISE EXCEPTION 'linked refund needs a posted expense original' USING ERRCODE = 'SE076';
      END IF;
      IF NEW.effective_date < orig.effective_date THEN
        RAISE EXCEPTION 'linked refund cannot be dated before the purchase' USING ERRCODE = 'SE077';
      END IF;
      IF EXISTS (
        SELECT 1 FROM transactions rv
        WHERE rv.user_id = NEW.user_id AND rv.original_transaction_id = NEW.original_transaction_id
          AND rv.type = 'REVERSAL' AND rv.status = 'POSTED'
      ) THEN RAISE EXCEPTION 'cannot refund a reversed purchase' USING ERRCODE = 'SE078'; END IF;
      SELECT min(p.currency::text)::char(3) INTO orig_ccy FROM postings p WHERE p.transaction_id = NEW.original_transaction_id;
      SELECT min(p.currency::text)::char(3) INTO new_ccy FROM postings p WHERE p.transaction_id = NEW.id;
      IF new_ccy IS DISTINCT FROM orig_ccy THEN
        RAISE EXCEPTION 'linked refund must use the purchase currency' USING ERRCODE = 'SE079';
      END IF;
      SELECT min(p.currency::text)::char(3) INTO orig_ccy FROM postings p WHERE p.transaction_id = NEW.original_transaction_id;
      -- Per-category remaining value.
      FOR cat IN
        SELECT l.category_id, -SUM(p.amount) AS refund_amount
        FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.id AND l.kind = 'CATEGORY'
        GROUP BY l.category_id
      LOOP
        SELECT COALESCE(SUM(p.amount), 0) INTO orig_cat_amount
        FROM postings p JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE p.transaction_id = NEW.original_transaction_id AND l.kind = 'CATEGORY' AND l.category_id = cat.category_id;
        SELECT COALESCE(SUM(-p.amount), 0) INTO previous_cat_refund
        FROM transactions rt
        JOIN postings p ON p.transaction_id = rt.id
        JOIN ledger_accounts l ON l.id = p.ledger_account_id
        WHERE rt.user_id = NEW.user_id AND rt.original_transaction_id = NEW.original_transaction_id
          AND rt.type = 'REFUND' AND rt.status = 'POSTED'
          AND l.kind = 'CATEGORY' AND l.category_id = cat.category_id
          AND NOT EXISTS (
            SELECT 1 FROM transactions rr
            WHERE rr.user_id = rt.user_id AND rr.original_transaction_id = rt.id
              AND rr.type = 'REVERSAL' AND rr.status = 'POSTED');
        IF cat.refund_amount <= 0 OR orig_cat_amount <= 0
           OR previous_cat_refund + cat.refund_amount > orig_cat_amount THEN
          RAISE EXCEPTION 'linked refund exceeds the remaining amount for that purchase category' USING ERRCODE = 'SE080';
        END IF;
      END LOOP;
    END IF;

  -- ----- REVERSAL -----
  ELSIF NEW.type = 'REVERSAL' THEN
    SELECT * INTO orig FROM transactions
      WHERE user_id = NEW.user_id AND id = NEW.original_transaction_id FOR UPDATE;
    IF NOT FOUND OR orig.status <> 'POSTED' OR orig.type = 'REVERSAL' THEN
      RAISE EXCEPTION 'reversal needs a posted non-reversal original' USING ERRCODE = 'SE081';
    END IF;
    IF NEW.effective_date <> orig.effective_date THEN
      RAISE EXCEPTION 'reversal must keep the original effective date' USING ERRCODE = 'SE082';
    END IF;
    IF NEW.fx_rate IS DISTINCT FROM orig.fx_rate
       OR NEW.fx_rate_date IS DISTINCT FROM orig.fx_rate_date
       OR NEW.fx_rate_source IS DISTINCT FROM orig.fx_rate_source THEN
      RAISE EXCEPTION 'reversal must copy the original FX details' USING ERRCODE = 'SE083';
    END IF;
    IF EXISTS (
      SELECT 1 FROM transactions r
      WHERE r.user_id = NEW.user_id AND r.original_transaction_id = NEW.original_transaction_id
        AND r.type = 'REVERSAL' AND r.status = 'POSTED' AND r.id <> NEW.id
    ) THEN RAISE EXCEPTION 'transaction has already been reversed' USING ERRCODE = 'SE084'; END IF;
    IF EXISTS (
      WITH orig_postings AS (
        SELECT ledger_account_id, currency, sum(amount) AS total
        FROM postings WHERE transaction_id = NEW.original_transaction_id
        GROUP BY ledger_account_id, currency
      ), reversal_postings AS (
        SELECT ledger_account_id, currency, sum(amount) AS total
        FROM postings WHERE transaction_id = NEW.id
        GROUP BY ledger_account_id, currency
      )
      SELECT 1 FROM orig_postings o FULL OUTER JOIN reversal_postings r
        USING (ledger_account_id, currency)
      WHERE o.total IS DISTINCT FROM (-r.total)
    ) THEN RAISE EXCEPTION 'reversal must mirror original postings exactly' USING ERRCODE = 'SE085'; END IF;
    IF EXISTS (
      SELECT 1 FROM transactions r
      WHERE r.user_id = NEW.user_id AND r.original_transaction_id = NEW.original_transaction_id
        AND r.type = 'REFUND' AND r.status = 'POSTED'
        AND NOT EXISTS (
          SELECT 1 FROM transactions rr
          WHERE rr.user_id = NEW.user_id AND rr.original_transaction_id = r.id
            AND rr.type = 'REVERSAL' AND rr.status = 'POSTED')
    ) THEN RAISE EXCEPTION 'reverse linked refunds first' USING ERRCODE = 'SE086'; END IF;
  END IF;

  NEW.posted_at := COALESCE(NEW.posted_at, now());
  RETURN NEW;
END $$;
CREATE TRIGGER guard_transaction BEFORE INSERT OR UPDATE OR DELETE ON transactions
  FOR EACH ROW EXECUTE FUNCTION guard_transaction();

CREATE OR REPLACE FUNCTION guard_posting() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tx_status text;
  tx_type text;
  tx_orig uuid;
  dp smallint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' AND current_user <> 'eraser' THEN
      RAISE EXCEPTION 'posted postings are immutable' USING ERRCODE = 'SE087';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'posted postings are immutable' USING ERRCODE = 'SE088'; END IF;
    IF NEW.transaction_id <> OLD.transaction_id OR NEW.user_id <> OLD.user_id THEN
      RAISE EXCEPTION 'posting ownership is fixed' USING ERRCODE = 'SE089';
    END IF;
  END IF;
  SELECT status, type, original_transaction_id INTO tx_status, tx_type, tx_orig
    FROM transactions WHERE id = NEW.transaction_id FOR SHARE;
  IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'posted postings are immutable' USING ERRCODE = 'SE090'; END IF;
  IF EXISTS (
    SELECT 1 FROM ledger_accounts l JOIN accounts a ON a.id = l.account_id
    WHERE l.id = NEW.ledger_account_id AND l.kind = 'ACCOUNT' AND a.status <> 'ACTIVE'
  ) THEN RAISE EXCEPTION 'posting to an archived account' USING ERRCODE = 'SE091'; END IF;
  IF EXISTS (
    SELECT 1 FROM ledger_accounts l JOIN categories c ON c.id = l.category_id
    WHERE l.id = NEW.ledger_account_id AND l.kind = 'CATEGORY' AND c.archived_at IS NOT NULL
      AND tx_type <> 'REVERSAL'
      AND NOT (tx_type = 'REFUND' AND tx_orig IS NOT NULL)
  ) THEN RAISE EXCEPTION 'posting to an archived category' USING ERRCODE = 'SE092'; END IF;
  SELECT decimal_places INTO dp FROM currencies WHERE code = NEW.currency;
  IF NEW.amount <> round(NEW.amount, dp) THEN
    RAISE EXCEPTION 'amount has too many decimal places for %', NEW.currency USING ERRCODE = 'SE093';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_posting BEFORE INSERT OR UPDATE OR DELETE ON postings
  FOR EACH ROW EXECUTE FUNCTION guard_posting();

CREATE OR REPLACE FUNCTION guard_transaction_tag() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tx_status text;
  tag_archived timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' AND current_user <> 'eraser' THEN
      RAISE EXCEPTION 'tags on a posted transaction are immutable' USING ERRCODE = 'SE094';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT status INTO tx_status FROM transactions WHERE id = OLD.transaction_id;
    IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'tags on a posted transaction are immutable' USING ERRCODE = 'SE095'; END IF;
  END IF;
  SELECT status INTO tx_status FROM transactions WHERE id = NEW.transaction_id FOR SHARE;
  IF tx_status = 'POSTED' THEN RAISE EXCEPTION 'tags on a posted transaction are immutable' USING ERRCODE = 'SE096'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT archived_at INTO tag_archived FROM tags WHERE id = NEW.tag_id AND user_id = NEW.user_id;
    IF tag_archived IS NOT NULL THEN RAISE EXCEPTION 'cannot attach an archived tag' USING ERRCODE = 'SE097'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_transaction_tag BEFORE INSERT OR UPDATE OR DELETE ON transaction_tags
  FOR EACH ROW EXECUTE FUNCTION guard_transaction_tag();

CREATE OR REPLACE FUNCTION guard_budget() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  dp smallint;
  cat record;
BEGIN
  SELECT decimal_places INTO dp FROM currencies WHERE code = NEW.currency;
  IF NEW.limit_amount <> round(NEW.limit_amount, dp) THEN
    RAISE EXCEPTION 'budget limit has too many decimal places for %', NEW.currency USING ERRCODE = 'SE098';
  END IF;
  IF NEW.category_id IS NOT NULL THEN
    SELECT kind, archived_at INTO cat FROM categories WHERE user_id = NEW.user_id AND id = NEW.category_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'budget category not found for user' USING ERRCODE = 'SE099'; END IF;
    IF cat.kind <> 'EXPENSE' THEN RAISE EXCEPTION 'budgets apply to expense categories' USING ERRCODE = 'SE100'; END IF;
    IF cat.archived_at IS NOT NULL AND (
         TG_OP = 'INSERT'
         OR NEW.limit_amount IS DISTINCT FROM OLD.limit_amount
         OR NEW.currency IS DISTINCT FROM OLD.currency
         OR NEW.category_id IS DISTINCT FROM OLD.category_id
         OR NEW.month IS DISTINCT FROM OLD.month) THEN
      RAISE EXCEPTION 'a budget for an archived category is read-only' USING ERRCODE = 'SE101';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.category_id IS DISTINCT FROM OLD.category_id THEN
      IF EXISTS (SELECT 1 FROM budgets WHERE user_id = NEW.user_id AND month = NEW.month AND category_id = NEW.category_id AND id <> NEW.id) THEN
        RAISE EXCEPTION 'budget already exists for that category and month' USING ERRCODE = 'SE102';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_budget BEFORE INSERT OR UPDATE ON budgets
  FOR EACH ROW EXECUTE FUNCTION guard_budget();

CREATE OR REPLACE FUNCTION guard_device_reset() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN RAISE EXCEPTION 'request must start pending' USING ERRCODE = 'SE103'; END IF;
    IF NEW.effective_at <> NEW.created_at + interval '48 hours' THEN RAISE EXCEPTION 'device reset wait is 48 hours' USING ERRCODE = 'SE104'; END IF;
    IF NEW.expires_at <> NEW.effective_at + interval '7 days' THEN RAISE EXCEPTION 'device reset expires 7 days after the effective time' USING ERRCODE = 'SE105'; END IF;
    IF NOT EXISTS (SELECT 1 FROM trusted_devices WHERE id = NEW.device_id AND user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'trusted device does not belong to user' USING ERRCODE = 'SE106';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'PENDING' THEN RAISE EXCEPTION 'closed device reset cannot change' USING ERRCODE = 'SE107'; END IF;
    IF NEW.status = 'COMPLETED' THEN
      IF now() < OLD.effective_at THEN RAISE EXCEPTION 'device reset cannot complete before 48 hours' USING ERRCODE = 'SE108'; END IF;
      IF now() > OLD.expires_at THEN RAISE EXCEPTION 'device reset has expired' USING ERRCODE = 'SE109'; END IF;
      IF NEW.completed_at IS NULL THEN RAISE EXCEPTION 'completed_at required' USING ERRCODE = 'SE110'; END IF;
    ELSIF NEW.status = 'CANCELLED' THEN
      IF NEW.cancel_reason = 'REAUTH_SESSION' THEN
        SELECT created_at, reauthenticated_at, revoked_at INTO s
          FROM sessions WHERE id = NEW.cancelled_by_session_id AND user_id = NEW.user_id;
        IF NOT FOUND THEN RAISE EXCEPTION 'cancelling session not found' USING ERRCODE = 'SE111'; END IF;
        IF s.created_at >= OLD.created_at THEN RAISE EXCEPTION 'only a session created before the request may cancel' USING ERRCODE = 'SE112'; END IF;
        IF s.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'session is revoked' USING ERRCODE = 'SE113'; END IF;
        IF s.reauthenticated_at IS NULL OR s.reauthenticated_at < now() - interval '15 minutes' THEN
          RAISE EXCEPTION 'recent reauthentication required' USING ERRCODE = 'SE114';
        END IF;
      ELSIF NEW.cancel_reason IN ('PASSWORD_SIGNIN', 'RECOVERY_CODE') THEN
        IF NEW.cancelled_by_session_id IS NOT NULL THEN RAISE EXCEPTION 'no session reference for this cancellation reason' USING ERRCODE = 'SE115'; END IF;
      ELSE
        RAISE EXCEPTION 'invalid cancel reason' USING ERRCODE = 'SE116';
      END IF;
    ELSIF NEW.status = 'EXPIRED' THEN
      IF now() <= OLD.expires_at THEN RAISE EXCEPTION 'device reset not yet expired' USING ERRCODE = 'SE117'; END IF;
    ELSE
      RAISE EXCEPTION 'invalid device reset transition' USING ERRCODE = 'SE118';
    END IF;
    RETURN NEW;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_device_reset BEFORE INSERT OR UPDATE ON device_reset_requests
  FOR EACH ROW EXECUTE FUNCTION guard_device_reset();

CREATE OR REPLACE FUNCTION guard_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF jsonb_typeof(NEW.metadata) <> 'object' THEN
      RAISE EXCEPTION 'audit metadata must be an object' USING ERRCODE = 'SE119';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_each(NEW.metadata) e
      LEFT JOIN audit_metadata_keys k ON k.key = e.key
      WHERE k.key IS NULL
        OR jsonb_typeof(e.value) NOT IN ('string', 'number', 'boolean', 'null')
        OR (jsonb_typeof(e.value) = 'string' AND char_length(e.value #>> '{}') > 100)
    ) THEN RAISE EXCEPTION 'audit metadata key or value is not allowed' USING ERRCODE = 'SE120'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF current_user = 'eraser'
       AND NEW.action = OLD.action
       AND NEW.target_type = OLD.target_type
       AND NEW.outcome = OLD.outcome
       AND NEW.request_id IS NOT DISTINCT FROM OLD.request_id
       AND NEW.address_hash IS NOT DISTINCT FROM OLD.address_hash
       AND NEW.metadata = OLD.metadata
       AND NEW.occurred_at = OLD.occurred_at
       AND (NEW.actor_id IS NOT DISTINCT FROM OLD.actor_id OR NEW.actor_id IS NULL)
       AND (NEW.target_id IS NOT DISTINCT FROM OLD.target_id OR NEW.target_id IS NULL)
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'audit events are append-only' USING ERRCODE = 'SE121';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'audit_maintenance' AND OLD.occurred_at < now() - interval '12 months' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'audit events are append-only' USING ERRCODE = 'SE122';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_audit BEFORE INSERT OR UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION guard_audit();

CREATE OR REPLACE FUNCTION guard_correction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'eraser' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'corrections are immutable' USING ERRCODE = 'SE123';
  END IF;
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'corrections are immutable' USING ERRCODE = 'SE124'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_correction BEFORE UPDATE OR DELETE ON corrections
  FOR EACH ROW EXECUTE FUNCTION guard_correction();

CREATE OR REPLACE FUNCTION check_correction() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orig transactions%ROWTYPE;
  rev transactions%ROWTYPE;
  repl transactions%ROWTYPE;
BEGIN
  SELECT * INTO orig FROM transactions WHERE user_id = NEW.user_id AND id = NEW.original_transaction_id;
  IF NOT FOUND OR orig.status <> 'POSTED' OR orig.type = 'REVERSAL' THEN
    RAISE EXCEPTION 'correction original must be a posted non-reversal transaction' USING ERRCODE = 'SE125';
  END IF;
  SELECT * INTO rev FROM transactions WHERE user_id = NEW.user_id AND id = NEW.reversal_transaction_id;
  IF NOT FOUND OR rev.status <> 'POSTED' OR rev.type <> 'REVERSAL'
     OR rev.original_transaction_id IS DISTINCT FROM NEW.original_transaction_id
     OR rev.correction_id IS DISTINCT FROM NEW.id
     OR rev.correction_role IS DISTINCT FROM 'REVERSAL' THEN
    RAISE EXCEPTION 'correction reversal is missing or inconsistent' USING ERRCODE = 'SE126';
  END IF;
  SELECT * INTO repl FROM transactions WHERE user_id = NEW.user_id AND id = NEW.replacement_transaction_id;
  IF NOT FOUND OR repl.status <> 'POSTED' OR repl.type = 'REVERSAL'
     OR repl.correction_id IS DISTINCT FROM NEW.id
     OR repl.correction_role IS DISTINCT FROM 'REPLACEMENT' THEN
    RAISE EXCEPTION 'correction replacement is missing or inconsistent' USING ERRCODE = 'SE127';
  END IF;
  IF repl.type <> orig.type THEN
    RAISE EXCEPTION 'correction replacement must keep the original transaction type' USING ERRCODE = 'SE128';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER corrections_validate AFTER INSERT OR UPDATE ON corrections
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_correction();

CREATE OR REPLACE FUNCTION guard_erasure_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'JOURNAL_PENDING' OR NEW.journal_written_at IS NOT NULL
       OR NEW.erased_at IS NOT NULL OR NEW.journal_acked_at IS NOT NULL THEN
      RAISE EXCEPTION 'an erasure job starts pending' USING ERRCODE = 'SE129';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.state <> OLD.state THEN
    IF NOT ((OLD.state = 'JOURNAL_PENDING' AND NEW.state = 'JOURNALED')
         OR (OLD.state = 'JOURNALED' AND NEW.state = 'DB_ERASED')
         OR (OLD.state = 'DB_ERASED' AND NEW.state = 'COMPLETE')) THEN
      RAISE EXCEPTION 'invalid erasure job transition' USING ERRCODE = 'SE130';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_erasure_job BEFORE INSERT OR UPDATE ON erasure_jobs
  FOR EACH ROW EXECUTE FUNCTION guard_erasure_job();

CREATE OR REPLACE FUNCTION guard_erasure_job_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'lifecycle_worker' AND OLD.state = 'COMPLETE'
     AND OLD.journal_acked_at < now() - interval '35 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'only lifecycle_worker may purge a completed erasure job older than 35 days' USING ERRCODE = 'SE131';
  RETURN OLD;
END $$;
CREATE TRIGGER guard_erasure_job_delete BEFORE DELETE ON erasure_jobs
  FOR EACH ROW EXECUTE FUNCTION guard_erasure_job_delete();

CREATE OR REPLACE FUNCTION guard_privacy_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'privacy requests are immutable' USING ERRCODE = 'SE132';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'lifecycle_worker' AND OLD.expires_at <= clock_timestamp() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'only lifecycle_worker may purge an expired privacy request' USING ERRCODE = 'SE133';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_privacy_request BEFORE UPDATE OR DELETE ON privacy_requests
  FOR EACH ROW EXECUTE FUNCTION guard_privacy_request();
