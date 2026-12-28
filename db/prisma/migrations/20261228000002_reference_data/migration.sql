-- Seer V0.2 reference data seeded by the canonical schema:
-- 10 supported currencies, registered audit event types and audit metadata keys.

INSERT INTO currencies (code, decimal_places) VALUES
  ('LKR', 2), ('USD', 2), ('EUR', 2), ('GBP', 2), ('INR', 2),
  ('AUD', 2), ('JPY', 0), ('SGD', 2), ('AED', 2), ('CAD', 2);

INSERT INTO audit_event_types (action, target_type) VALUES
  ('auth.signup', 'user'), ('auth.signin.success', 'session'),
  ('auth.signin.failure', 'user'), ('auth.signin.delayed', 'user'),
  ('auth.signout', 'session'), ('auth.password.change', 'user'),
  ('auth.password.reauth.failure', 'session'), ('auth.recovery_code.use', 'user'),
  ('auth.recovery_code.regenerate', 'user'), ('auth.recovery_code.failure', 'user'),
  ('auth.trusted_device.create', 'trusted_device'), ('auth.trusted_device.revoke', 'trusted_device'),
  ('auth.device_reset.request', 'device_reset_request'), ('auth.device_reset.cancel', 'device_reset_request'),
  ('auth.device_reset.complete', 'device_reset_request'), ('auth.device_reset.expire', 'device_reset_request'),
  ('auth.session.revoke', 'session'), ('auth.session.expire', 'session'),
  ('ledger.account.create', 'account'), ('ledger.account.update', 'account'),
  ('ledger.account.archive', 'account'), ('ledger.account.delete', 'account'),
  ('ledger.category.create', 'category'), ('ledger.category.update', 'category'),
  ('ledger.category.archive', 'category'), ('ledger.category.delete', 'category'),
  ('ledger.tag.create', 'tag'), ('ledger.tag.update', 'tag'),
  ('ledger.tag.archive', 'tag'), ('ledger.tag.delete', 'tag'),
  ('ledger.transaction.post', 'transaction'), ('ledger.transaction.correct', 'transaction'),
  ('ledger.transaction.refund', 'transaction'), ('ledger.draft.create', 'transaction_draft'),
  ('ledger.draft.update', 'transaction_draft'), ('ledger.draft.delete', 'transaction_draft'),
  ('ledger.draft.post', 'transaction_draft'), ('budget.create', 'budget'),
  ('budget.update', 'budget'), ('budget.delete', 'budget'),
  ('rate.manual.create', 'exchange_rate'), ('rate.manual.delete', 'exchange_rate'),
  ('privacy.export', 'user'), ('privacy.deletion.request', 'user'),
  ('privacy.deletion.cancel', 'user'), ('privacy.erasure.complete', 'erasure_job'),
  ('privacy.request.submit', 'privacy_request'),
  ('ops.break_glass.access', 'user'), ('ops.job.failure', 'job_run'),
  ('ops.backup.restore', 'erasure_job');

INSERT INTO audit_metadata_keys (key) VALUES
  ('reason_code'), ('scope'), ('result_code'), ('rate_limit_scope'),
  ('privacy_notice_version'), ('method'), ('count');
