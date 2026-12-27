-- SEO step 11: blog migration (docs/infoishai-agent-system-hybrid-v4-1-amendment.md
-- section 6, "Migration from the daily blog task and 60-post plan").
-- Run after seo_brief_claims_migration.sql (it stops if that one has not
-- run). seo_schema_version() = 13.
--
--   blog_posts.status gains 'quarantined': old drafts wait there with their
--     origin (old_task / import) and date. Never published (seo_publish_post()
--     takes pending_review only), never seen by the writer.
--   seo_salvage_draft(): a quarantined draft to pending_review, at most 3 in
--     any 7 days (one advisory lock, so two clicks never pass 3). The app
--     checks the cutover date and the inventory classification first
--     (salvageProblem() in src/lib/seo/blog-migration.ts). Its publish counts
--     in the normal cap of 3 posts in 7 days.
--   seo_url_inventory.source gains 'old_draft' (quarantined drafts).
--   approvals.type gains 'blog_draft': every draft waiting for review is an
--     item in Approvals. Approving marks it reviewed and publishes nothing;
--     publishing stays on SEO, Drafts (super admin).
-- The cutover date itself is outreach_settings.blog_cutover_at (no table).
-- Idempotent.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'seo_claim_brief') THEN
    RAISE EXCEPTION 'Run supabase/seo_brief_claims_migration.sql first (seo_schema_version 12), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 13 $$;

-- Drop the unnamed CHECKs on blog_posts.status and seo_url_inventory.source, whatever Postgres named them.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'public.blog_posts'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%pending_review%' LOOP
    EXECUTE format('ALTER TABLE blog_posts DROP CONSTRAINT %I', r.conname);
  END LOOP;
  FOR r IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'public.seo_url_inventory'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%static_page%' LOOP
    EXECUTE format('ALTER TABLE seo_url_inventory DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;
ALTER TABLE blog_posts ADD CONSTRAINT blog_posts_status_check
  CHECK (status IN ('pending_review', 'published', 'archived', 'quarantined'));
ALTER TABLE seo_url_inventory ADD CONSTRAINT seo_url_inventory_source_check
  CHECK (source IN ('static_page', 'blog_post', 'draft', 'brief', 'manual', 'old_draft'));

ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS origin VARCHAR(20) NOT NULL DEFAULT 'writer';
ALTER TABLE blog_posts DROP CONSTRAINT IF EXISTS blog_posts_origin_check;
ALTER TABLE blog_posts ADD CONSTRAINT blog_posts_origin_check CHECK (origin IN ('writer', 'old_task', 'import'));
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS origin_note VARCHAR(300);
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS origin_date DATE;
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS quarantined_at TIMESTAMPTZ;
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS salvaged_at TIMESTAMPTZ;
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS salvaged_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS blog_posts_salvaged_idx ON blog_posts (salvaged_at) WHERE salvaged_at IS NOT NULL;

-- Drafts waiting for review with no brief came from outside the brief flow:
-- quarantined, so none publishes merely because it exists.
UPDATE blog_posts SET status = 'quarantined', origin = 'old_task', quarantined_at = now(),
       origin_date = coalesce(origin_date, created_at::date)
 WHERE status = 'pending_review' AND brief_id IS NULL;

ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_type_check CHECK (type IN (
  'reply', 'post', 'dm', 'shortlist', 'question', 'report', 'rule_change',
  'status_change', 'database_update', 'partner_link', 'opt_out',
  'seo_proposal', 'brief', 'task', 'blog_draft'));

CREATE OR REPLACE FUNCTION seo_salvage_draft(p_post_id VARCHAR, p_user VARCHAR) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_post blog_posts%ROWTYPE;
  v_week INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('seo_salvage_draft'));
  SELECT * INTO v_post FROM blog_posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'post not found' USING ERRCODE = 'P0002'; END IF;
  IF v_post.status <> 'quarantined' THEN
    RAISE EXCEPTION 'seo_not_quarantined' USING ERRCODE = 'P0001', DETAIL = v_post.status;
  END IF;
  SELECT count(*) INTO v_week FROM blog_posts WHERE salvaged_at > now() - interval '7 days';
  IF v_week >= 3 THEN
    RAISE EXCEPTION 'seo_salvage_limit' USING ERRCODE = 'P0001', DETAIL = v_week::text;
  END IF;
  UPDATE blog_posts SET status = 'pending_review', salvaged_at = now(), salvaged_by = p_user, updated_at = now()
   WHERE id = p_post_id;
  RETURN jsonb_build_object('post_id', v_post.id, 'slug', v_post.slug, 'salvaged_7d', v_week + 1);
END;
$$;

REVOKE ALL ON FUNCTION seo_salvage_draft(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION seo_schema_version(), seo_salvage_draft(VARCHAR, VARCHAR) TO service_role;
