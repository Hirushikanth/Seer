-- Seer V0.2 worker insert policy for global fetched exchange rates
CREATE POLICY rate_insert_fetched ON exchange_rates FOR INSERT TO lifecycle_worker
  WITH CHECK (user_id IS NULL AND source <> 'MANUAL');
