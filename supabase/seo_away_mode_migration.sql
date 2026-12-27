-- SEO step 8: away mode (docs/infoishai-agent-system-hybrid-v4-1-amendment.md
-- section 3, "Away / pause mode"). Run after approval_queue_migration.sql
-- (it stops if that one has not run). seo_schema_version() = 11.
--
-- The setting itself needs no table: outreach_settings key 'away_mode',
-- value {start_at, end_at, first_touch_days, note, set_by, set_at,
-- ended_early_at}, set by a super admin on the Approvals page
-- (POST /api/admin/outreach/away). The app checks it before every paused
-- action (src/lib/away). This file adds the same check in SQL, so a Tier 1
-- apply or a publish never goes through while away, whatever the caller:
--   seo_away_active(): true from start_at (inclusive) to end_at (exclusive).
--     Mirrored by awayStatus() in src/lib/away/rules.ts: change both.
--   seo_changes_log BEFORE INSERT: a Tier 1 apply writes one row per field;
--     refused with seo_away. A rollback only updates rows, so restoring an
--     earlier approved value still works while away.
--   blog_posts BEFORE UPDATE: moving a post to published is refused with
--     seo_away. Triggers, not edits to seo_apply_change() / seo_publish_post(),
--     so later versions of those functions keep the guard.
-- Idempotent.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = 'public' AND table_name = 'approvals' AND column_name = 'closed_reason') THEN
    RAISE EXCEPTION 'Run supabase/approval_queue_migration.sql first (seo_schema_version 10), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 11 $$;

CREATE OR REPLACE FUNCTION seo_away_active() RETURNS BOOLEAN
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v JSONB;
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ;
BEGIN
  SELECT value INTO v FROM outreach_settings WHERE key = 'away_mode';
  IF v IS NULL OR jsonb_typeof(v) <> 'object' THEN RETURN false; END IF;
  BEGIN
    v_start := (v->>'start_at')::timestamptz;
    v_end := (v->>'end_at')::timestamptz;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  RETURN v_start IS NOT NULL AND v_end IS NOT NULL AND v_end > v_start AND now() >= v_start AND now() < v_end;
END;
$$;

CREATE OR REPLACE FUNCTION seo_changes_log_away_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF seo_away_active() THEN
    RAISE EXCEPTION 'seo_away' USING ERRCODE = 'P0001', DETAIL = 'Tier 1 changes are not applied in away mode';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS seo_changes_log_away_guard ON seo_changes_log;
CREATE TRIGGER seo_changes_log_away_guard BEFORE INSERT ON seo_changes_log
  FOR EACH ROW EXECUTE FUNCTION seo_changes_log_away_guard();

CREATE OR REPLACE FUNCTION blog_posts_away_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'published' AND OLD.status IS DISTINCT FROM 'published' AND seo_away_active() THEN
    RAISE EXCEPTION 'seo_away' USING ERRCODE = 'P0001', DETAIL = 'Blog posts are not published in away mode';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS blog_posts_away_guard ON blog_posts;
CREATE TRIGGER blog_posts_away_guard BEFORE UPDATE ON blog_posts
  FOR EACH ROW EXECUTE FUNCTION blog_posts_away_guard();

REVOKE ALL ON FUNCTION seo_away_active(), seo_changes_log_away_guard(), blog_posts_away_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION seo_schema_version(), seo_away_active() TO service_role;
