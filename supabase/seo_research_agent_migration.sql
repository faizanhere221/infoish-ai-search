-- Agent 2 research handoff by key, schema version 2 (seo_schema_version()).
-- Run in the Supabase SQL Editor after seo_agent_migration.sql.
-- Idempotent: safe to run more than once. Running seo_agent_migration.sql
-- again sets the version back to 1: run this file again after it.
--
-- What it changes:
--   seo_seeds.source also allows 'agent': a seed proposed with the
--   seo_research agent key (POST /api/admin/seo/seed/propose). It is saved
--   as status 'proposed' with a rule_change approval, like a pasted seed;
--   only an admin approving it makes it active.

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 2 $$;

ALTER TABLE seo_seeds DROP CONSTRAINT IF EXISTS seo_seeds_source_check;
ALTER TABLE seo_seeds ADD CONSTRAINT seo_seeds_source_check
  CHECK (source IN ('repo', 'paste', 'agent'));

-- Proposals by key per day (the route's hard cap of 3 a day reads this).
CREATE INDEX IF NOT EXISTS seo_seeds_agent_created
  ON seo_seeds (created_at) WHERE source = 'agent';
