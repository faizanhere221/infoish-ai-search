-- ============================================================================
-- Rate formats: quote and repost (outreach schema version 15)
-- Run in the Supabase SQL Editor after outreach_contact_role_tag_migration.sql.
-- Idempotent: safe to run more than once.
--
-- Agent 5 normalises every rate to a fixed list per platform (x_post,
-- x_quote, x_thread, x_repost, ig_reel, ig_post, ig_story, tiktok_video,
-- yt_dedicated, yt_integration, yt_short, li_post). X quote posts and
-- reposts had no format of their own and landed in "other". This adds
-- 'quote' and 'repost' to outreach_creator_rates.format. Existing rows are
-- unchanged. Before this runs, the app saves them as "other" with the
-- format in the usage note.
-- ============================================================================

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 15 $$;

-- Drop the format CHECK whatever Postgres named it (the inline CHECK from
-- outreach_database_migration.sql), then add the new list.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.outreach_creator_rates'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%dedicated_video%'
  LOOP
    EXECUTE format('ALTER TABLE outreach_creator_rates DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE outreach_creator_rates ADD CONSTRAINT outreach_creator_rates_format_check
  CHECK (format IN (
    'dedicated_video', 'integration', 'short', 'post', 'thread', 'quote', 'repost', 'story', 'live', 'newsletter', 'other'));
