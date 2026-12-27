-- Creator vetting: a presenter who is not real makes the verdict red.
-- Run after outreach_vetting_migration.sql. Schema version stays 23.
--
-- presenter_real = false → red, whatever the numbers. Not checked (null)
-- changes nothing. The rules, mirrored by vettingVerdict() in
-- src/lib/outreach/vetting.ts (change both):
--   red    presenter_real = false OR ads_share_pct > 20 OR target_country_share_pct < 40
--   amber  ads_share_pct 10 to 20 OR target_country_share_pct 40 to 60
--   green  otherwise
-- A generated column's expression can't be changed in place before
-- Postgres 17, so the column is dropped and added again; Postgres
-- recomputes it for every existing row. Idempotent.

DO $$
BEGIN
  IF to_regclass('public.creator_vetting') IS NULL THEN
    RAISE EXCEPTION 'Run supabase/outreach_vetting_migration.sql first, then this file.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'creator_vetting' AND column_name = 'verdict'
       AND generation_expression ILIKE '%presenter_real%'
  ) THEN
    ALTER TABLE creator_vetting DROP COLUMN IF EXISTS verdict;
    ALTER TABLE creator_vetting ADD COLUMN verdict VARCHAR(5) GENERATED ALWAYS AS (
      CASE
        WHEN presenter_real IS FALSE OR ads_share_pct > 20 OR target_country_share_pct < 40 THEN 'red'
        WHEN ads_share_pct >= 10 OR target_country_share_pct <= 60 THEN 'amber'
        ELSE 'green'
      END) STORED;
  END IF;
END $$;
