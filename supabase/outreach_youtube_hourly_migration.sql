-- Outreach: hourly YouTube refresh, test-data cleanup (schema version 19).
--
-- Run after outreach_country_codes_migration.sql (schema 18).
--
-- 1. outreach_retention_runs.trigger takes 'refresh': one row per hourly
--    YouTube refresh run (GET /api/cron/youtube-refresh, called from an
--    external scheduler like message-digest, because Vercel Hobby allows one
--    daily cron). The row's youtube.quota_used counts toward the 2,000-unit
--    daily cap, together with every other run of the Karachi day.
-- 2. outreach_test_cleanup_prepare(): for rows whose source is
--    'outreach-check' ONLY (scripts/outreach-check.mjs test data), removes
--    their Creator / Client Database entries (rates and campaigns go with
--    them), their partner links, and soft-deletes them, so the retention
--    test run (POST /api/admin/outreach/retention {action: 'cleanup_test'})
--    deletes them for good. Real leads are never touched: any other source
--    is skipped. No do-not-contact entries are added (unlike erase).
--
-- Safe to run again: CREATE OR REPLACE, DROP CONSTRAINT IF EXISTS.

-- ── 0. Schema version ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 19 $fn$;

-- ── 1. Run trigger 'refresh' ──────────────────────────────────────────────────
ALTER TABLE outreach_retention_runs DROP CONSTRAINT IF EXISTS outreach_retention_runs_trigger_check;
ALTER TABLE outreach_retention_runs ADD CONSTRAINT outreach_retention_runs_trigger_check
  CHECK (trigger IN ('cron', 'manual', 'dry', 'test', 'refresh'));

CREATE INDEX IF NOT EXISTS outreach_retention_runs_started_idx ON outreach_retention_runs (started_at DESC);

-- ── 2. Test-data cleanup (outreach-check rows only) ───────────────────────────
CREATE OR REPLACE FUNCTION outreach_test_cleanup_prepare(p_lead_ids VARCHAR[], p_user_id VARCHAR)
RETURNS JSONB
LANGUAGE plpgsql AS $fn$
DECLARE
  v_creators VARCHAR[];
  v_brands   VARCHAR[];
  v_partners VARCHAR[];
  v_db_c     INTEGER;
  v_db_b     INTEGER;
  v_links    INTEGER;
  v_soft     INTEGER := 0;
  v_n        INTEGER;
BEGIN
  SELECT coalesce(array_agg(lead_id), '{}') INTO v_creators FROM outreach_creators
   WHERE lead_id = ANY(p_lead_ids) AND source = 'outreach-check';
  SELECT coalesce(array_agg(lead_id), '{}') INTO v_brands FROM outreach_brands
   WHERE lead_id = ANY(p_lead_ids) AND source = 'outreach-check';
  SELECT coalesce(array_agg(partner_id), '{}') INTO v_partners FROM outreach_partners
   WHERE partner_id = ANY(p_lead_ids) AND source = 'outreach-check';

  -- Test rows are often soft-deleted already: let this transaction write them.
  PERFORM set_config('outreach.allow_deleted_write', 'on', true);

  DELETE FROM outreach_creator_db WHERE lead_id = ANY(v_creators); -- rates cascade
  GET DIAGNOSTICS v_db_c = ROW_COUNT;
  DELETE FROM outreach_brand_db WHERE lead_id = ANY(v_brands);     -- campaigns cascade
  GET DIAGNOSTICS v_db_b = ROW_COUNT;
  DELETE FROM outreach_partner_creators WHERE lead_id = ANY(v_creators) OR partner_id = ANY(v_partners);
  GET DIAGNOSTICS v_links = ROW_COUNT;

  UPDATE outreach_creators SET deleted_at = now(), deleted_by = p_user_id
   WHERE lead_id = ANY(v_creators) AND deleted_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_soft := v_soft + v_n;
  UPDATE outreach_brands SET deleted_at = now(), deleted_by = p_user_id
   WHERE lead_id = ANY(v_brands) AND deleted_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_soft := v_soft + v_n;
  UPDATE outreach_partners SET deleted_at = now(), deleted_by = p_user_id
   WHERE partner_id = ANY(v_partners) AND deleted_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_soft := v_soft + v_n;

  PERFORM set_config('outreach.allow_deleted_write', 'off', true);

  RETURN jsonb_build_object(
    'creators', cardinality(v_creators), 'brands', cardinality(v_brands), 'partners', cardinality(v_partners),
    'skipped_not_test', cardinality(p_lead_ids) - cardinality(v_creators) - cardinality(v_brands) - cardinality(v_partners),
    'database_entries_removed', v_db_c + v_db_b, 'partner_links_removed', v_links, 'soft_deleted', v_soft
  );
END;
$fn$;

-- ── 3. Function grants (service_role only) ────────────────────────────────────
REVOKE ALL ON FUNCTION
  outreach_schema_version(),
  outreach_test_cleanup_prepare(VARCHAR[], VARCHAR)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  outreach_schema_version(),
  outreach_test_cleanup_prepare(VARCHAR[], VARCHAR)
TO service_role;
