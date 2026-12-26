-- Agent 2 measurement (v4.1 section 9), schema version 3 (seo_schema_version()).
-- Run in the Supabase SQL Editor after seo_agent_migration.sql and
-- seo_research_agent_migration.sql. Idempotent: safe to run more than once.
-- Running an earlier SEO migration again sets the version back: run the
-- later files again after it, in order.
--
-- What it changes:
--   users.first_landing_page / first_landing_at: the first page a new
--     account's visitor opened, saved at signup (first-party, only for
--     visitors who accepted analytics cookies; NULL otherwise).
--   seo_changes_log.outcome: the v4.1 verdicts keep / watch / rollback /
--     inconclusive (score down is per proposal kind, worked out in code,
--     never stored on one change). Old values are mapped: win -> keep,
--     loss -> rollback, neutral -> watch.
--   seo_changes_log.data_through: the last day of Search Console data the
--     verdict used. seo_changes_log.annotations: what overlapped the windows
--     (other changes on the page, site notes, missing data days).
--   seo_signups_by_landing(): signups by first landing page and user type.
--   seo_gsc_days(): days of Search Console data present in a range.

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 3 $$;

-- ── users: first landing page ────────────────────────────────────────────────
ALTER TABLE users ADD COLUMN IF NOT EXISTS first_landing_page VARCHAR(300);
ALTER TABLE users ADD COLUMN IF NOT EXISTS first_landing_at TIMESTAMPTZ;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_first_landing_page_check;
ALTER TABLE users ADD CONSTRAINT users_first_landing_page_check
  CHECK (first_landing_page IS NULL OR first_landing_page ~ '^/[A-Za-z0-9/_.~%-]*$');
CREATE INDEX IF NOT EXISTS users_created_landing_idx ON users (created_at, first_landing_page);

-- ── seo_changes_log: verdicts, data-through, annotations ─────────────────────
ALTER TABLE seo_changes_log ADD COLUMN IF NOT EXISTS data_through DATE;
ALTER TABLE seo_changes_log ADD COLUMN IF NOT EXISTS annotations JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE seo_changes_log DROP CONSTRAINT IF EXISTS seo_changes_log_outcome_check;
-- 'inconclusive' is longer than the old VARCHAR(10).
ALTER TABLE seo_changes_log ALTER COLUMN outcome TYPE VARCHAR(20);
UPDATE seo_changes_log SET outcome = CASE outcome
  WHEN 'win' THEN 'keep' WHEN 'loss' THEN 'rollback' WHEN 'neutral' THEN 'watch' ELSE outcome END
 WHERE outcome IN ('win', 'loss', 'neutral');
ALTER TABLE seo_changes_log ADD CONSTRAINT seo_changes_log_outcome_check
  CHECK (outcome IS NULL OR outcome IN ('keep', 'watch', 'rollback', 'inconclusive'));

-- ── Signups by first landing page ────────────────────────────────────────────
-- One row per landing page (NULL = not recorded: no analytics consent, or
-- signed up before this migration) and user type, with how many of those
-- accounts have a brand / creator profile. p_path limits it to one page.
CREATE OR REPLACE FUNCTION seo_signups_by_landing(p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_path TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(r ORDER BY r.signups DESC, r.landing_page), '[]'::jsonb) FROM (
    SELECT u.first_landing_page AS landing_page,
           u.user_type,
           count(*)::int AS signups,
           count(*) FILTER (WHERE
             (u.user_type = 'brand' AND EXISTS (SELECT 1 FROM brands b WHERE b.user_id = u.id)) OR
             (u.user_type = 'creator' AND EXISTS (SELECT 1 FROM creators c WHERE c.user_id = u.id)))::int AS with_profile
      FROM users u
     WHERE u.created_at >= p_from AND u.created_at < p_to
       AND u.user_type IN ('brand', 'creator')
       AND u.deleted_at IS NULL
       AND (p_path IS NULL OR u.first_landing_page = p_path)
     GROUP BY u.first_landing_page, u.user_type
  ) r;
$$;

-- Days with any Search Console row in a range (a gap = a tracking problem).
CREATE OR REPLACE FUNCTION seo_gsc_days(p_from DATE, p_to DATE) RETURNS INTEGER
LANGUAGE sql STABLE AS $$
  SELECT count(DISTINCT date)::int FROM gsc_daily WHERE date BETWEEN p_from AND p_to;
$$;
