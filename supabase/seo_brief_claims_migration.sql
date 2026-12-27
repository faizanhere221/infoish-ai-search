-- SEO step 10: brief claims (docs/infoishai-agent-system-hybrid-v4-1-amendment.md
-- section 4, "Brief idempotency: a brief cannot be consumed or published
-- twice"). Run after seo_away_mode_migration.sql (it stops if that one has
-- not run). seo_schema_version() = 12.
--
-- Status names stay as built (docs/agent-admin-map.md maps them to v4.1):
--   approved  = approved, claimable
--   drafting  = claimed (claim_token, claim_expires_at, claimed_by)
--   drafted   = draft saved, waiting for review (pending_review post)
--   published, rejected (terminal)
--
-- Claim (seo_claim_brief()): only an approved brief, with an idempotency key
-- unique per brief and an optional version check; writes the claim on the
-- brief and a seo_brief_claims row in one transaction. The same key again
-- returns the same claim (or the draft it produced); any other claim on a
-- claimed or drafted brief fails closed.
-- Save (seo_save_draft()): needs the live claim's token. One post per brief
-- (unique index on blog_posts.brief_id). A retry after the save returns the
-- saved draft. A draft waiting for review is never overwritten: the writer
-- replaces a draft only after a person sent it back (sent_back_at).
-- Publish (seo_publish_post(), new signature with p_version): brief status,
-- draft version and approval checked in one transaction; a second publish
-- returns the published URL and changes nothing.
-- Expired claims (seo_release_expired_claims(), daily cron and every claim):
-- the claim is marked expired; the brief goes back to approved only when no
-- draft is waiting for review.
-- Idempotent.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'seo_away_active') THEN
    RAISE EXCEPTION 'Run supabase/seo_away_mode_migration.sql first (seo_schema_version 11), then this file.';
  END IF;
  IF EXISTS (SELECT brief_id FROM blog_posts WHERE brief_id IS NOT NULL GROUP BY brief_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Some briefs have more than one blog post. Archive or delete the extra rows, then run this file again.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 12 $$;

ALTER TABLE seo_briefs ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE seo_briefs ADD COLUMN IF NOT EXISTS claimed_by VARCHAR(255) REFERENCES agent_keys(id) ON DELETE SET NULL;
ALTER TABLE seo_briefs ADD COLUMN IF NOT EXISTS claim_token VARCHAR(64);
ALTER TABLE seo_briefs ADD COLUMN IF NOT EXISTS claim_expires_at TIMESTAMPTZ;
ALTER TABLE seo_briefs ADD COLUMN IF NOT EXISTS consumed_at TIMESTAMPTZ;

ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE blog_posts ADD COLUMN IF NOT EXISTS sent_back_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS blog_posts_brief_key ON blog_posts (brief_id) WHERE brief_id IS NOT NULL;

-- Versions move in triggers, so every write path counts (the writer's
-- save, an admin edit, send back, a claim): a post's version on any change
-- to its text, a brief's on any status or claim change. Publish compares
-- the post version the person reviewed; a claim may check the brief's.
CREATE OR REPLACE FUNCTION blog_posts_bump_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.title, NEW.meta_title, NEW.description, NEW.excerpt, NEW.category, NEW.body)
     IS DISTINCT FROM (OLD.title, OLD.meta_title, OLD.description, OLD.excerpt, OLD.category, OLD.body) THEN
    NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS blog_posts_bump_version ON blog_posts;
CREATE TRIGGER blog_posts_bump_version BEFORE UPDATE ON blog_posts
  FOR EACH ROW EXECUTE FUNCTION blog_posts_bump_version();

CREATE OR REPLACE FUNCTION seo_briefs_bump_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.claim_token IS DISTINCT FROM OLD.claim_token THEN
    NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS seo_briefs_bump_version ON seo_briefs;
CREATE TRIGGER seo_briefs_bump_version BEFORE UPDATE ON seo_briefs
  FOR EACH ROW EXECUTE FUNCTION seo_briefs_bump_version();

-- Drafts sent back before this file (review note set, brief back in
-- drafting): mark them sent back and make their brief claimable again.
UPDATE blog_posts p SET sent_back_at = p.updated_at
  FROM seo_briefs b
 WHERE b.id = p.brief_id AND p.status = 'pending_review' AND p.review_note IS NOT NULL
   AND b.status = 'drafting' AND p.sent_back_at IS NULL;
UPDATE seo_briefs b SET status = 'approved'
 WHERE b.status = 'drafting' AND b.claim_token IS NULL;

CREATE TABLE IF NOT EXISTS seo_brief_claims (
  id              VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  brief_id        VARCHAR(255) NOT NULL REFERENCES seo_briefs(id) ON DELETE CASCADE,
  key_id          VARCHAR(255) REFERENCES agent_keys(id) ON DELETE SET NULL,
  idempotency_key VARCHAR(100) NOT NULL,
  claim_token     VARCHAR(64)  NOT NULL,
  status          VARCHAR(20)  NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'consumed', 'expired')),
  claimed_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ  NOT NULL,
  ended_at        TIMESTAMPTZ,
  post_id         VARCHAR(255) REFERENCES blog_posts(id) ON DELETE SET NULL,
  UNIQUE (brief_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS seo_brief_claims_open_idx ON seo_brief_claims (expires_at) WHERE status = 'claimed';
ALTER TABLE seo_brief_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_brief_claims FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_brief_claims TO service_role;

-- A draft waits for review: pending_review and not sent back.
CREATE OR REPLACE FUNCTION seo_brief_has_waiting_draft(p_brief_id VARCHAR) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM blog_posts WHERE brief_id = p_brief_id AND status = 'pending_review' AND sent_back_at IS NULL)
$$;

-- Expired claims: logged on the claim row; the brief returns to approved
-- only when no draft waits for review (else it stays drafted).
CREATE OR REPLACE FUNCTION seo_release_expired_claims(p_brief_id VARCHAR DEFAULT NULL) RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
  v_b RECORD;
  v_n INTEGER := 0;
BEGIN
  FOR v_b IN SELECT id FROM seo_briefs
              WHERE status = 'drafting' AND claim_expires_at IS NOT NULL AND claim_expires_at <= now()
                AND (p_brief_id IS NULL OR id = p_brief_id)
              FOR UPDATE SKIP LOCKED LOOP
    UPDATE seo_brief_claims SET status = 'expired', ended_at = now()
     WHERE brief_id = v_b.id AND status = 'claimed';
    UPDATE seo_briefs SET
      status = CASE WHEN seo_brief_has_waiting_draft(v_b.id) THEN 'drafted' ELSE 'approved' END,
      claimed_by = NULL, claim_token = NULL, claim_expires_at = NULL
     WHERE id = v_b.id;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION seo_claim_brief(
  p_brief_id VARCHAR, p_key_id VARCHAR, p_idempotency_key VARCHAR, p_version INTEGER, p_ttl_minutes INTEGER
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_b seo_briefs%ROWTYPE;
  v_c seo_brief_claims%ROWTYPE;
  v_token TEXT;
  v_expires TIMESTAMPTZ;
  v_version INTEGER;
BEGIN
  IF p_idempotency_key IS NULL OR length(p_idempotency_key) < 8 OR length(p_idempotency_key) > 100 THEN
    RAISE EXCEPTION 'seo_claim_bad_key' USING ERRCODE = 'P0001';
  END IF;
  PERFORM seo_release_expired_claims(p_brief_id);
  SELECT * INTO v_b FROM seo_briefs WHERE id = p_brief_id FOR UPDATE;
  IF NOT FOUND OR v_b.shadow THEN RAISE EXCEPTION 'seo_brief_not_found' USING ERRCODE = 'P0002'; END IF;

  -- The same idempotency key again: the same claim, or what it produced.
  SELECT * INTO v_c FROM seo_brief_claims WHERE brief_id = p_brief_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_c.status = 'claimed' AND v_c.claim_token = v_b.claim_token AND v_b.claim_expires_at > now() THEN
      RETURN jsonb_build_object('replay', true, 'claim_token', v_c.claim_token, 'expires_at', v_b.claim_expires_at, 'version', v_b.version);
    ELSIF v_c.status = 'consumed' THEN
      RETURN jsonb_build_object('replay', true, 'consumed', true, 'post_id', v_c.post_id, 'version', v_b.version);
    END IF;
    RAISE EXCEPTION 'seo_claim_expired' USING ERRCODE = 'P0001', DETAIL = 'this claim ended; claim again with a new idempotency key';
  END IF;

  IF v_b.status <> 'approved' THEN
    RAISE EXCEPTION 'seo_brief_not_claimable' USING ERRCODE = 'P0001', DETAIL = v_b.status;
  END IF;
  IF p_version IS NOT NULL AND p_version <> v_b.version THEN
    RAISE EXCEPTION 'seo_brief_version' USING ERRCODE = 'P0001', DETAIL = v_b.version::text;
  END IF;

  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_expires := now() + make_interval(mins => greatest(5, least(coalesce(p_ttl_minutes, 120), 720)));
  UPDATE seo_briefs SET status = 'drafting', claimed_by = p_key_id, claim_token = v_token, claim_expires_at = v_expires
   WHERE id = p_brief_id
   RETURNING version INTO v_version;
  INSERT INTO seo_brief_claims (brief_id, key_id, idempotency_key, claim_token, expires_at)
  VALUES (p_brief_id, p_key_id, p_idempotency_key, v_token, v_expires);
  RETURN jsonb_build_object('claim_token', v_token, 'expires_at', v_expires, 'version', v_version);
END;
$$;

-- p_row: title, meta_title, description, excerpt, category, body (checked by the route).
CREATE OR REPLACE FUNCTION seo_save_draft(p_brief_id VARCHAR, p_key_id VARCHAR, p_claim_token VARCHAR, p_row JSONB)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_b seo_briefs%ROWTYPE;
  v_c seo_brief_claims%ROWTYPE;
  v_p blog_posts%ROWTYPE;
  v_id VARCHAR;
  v_created BOOLEAN := false;
  v_version INTEGER;
BEGIN
  SELECT * INTO v_b FROM seo_briefs WHERE id = p_brief_id FOR UPDATE;
  IF NOT FOUND OR v_b.shadow THEN RAISE EXCEPTION 'seo_brief_not_found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_c FROM seo_brief_claims WHERE brief_id = p_brief_id AND claim_token = p_claim_token;
  IF NOT FOUND THEN RAISE EXCEPTION 'seo_claim_invalid' USING ERRCODE = 'P0001'; END IF;

  -- A retry after the save: the saved draft, nothing changes.
  IF v_c.status = 'consumed' THEN
    SELECT * INTO v_p FROM blog_posts WHERE id = v_c.post_id;
    RETURN jsonb_build_object('replay', true, 'post_id', v_c.post_id, 'slug', v_p.slug, 'version', v_p.version, 'status', v_p.status);
  END IF;
  IF v_c.status <> 'claimed' OR v_b.claim_token IS DISTINCT FROM p_claim_token OR v_b.claim_expires_at <= now() THEN
    RAISE EXCEPTION 'seo_claim_expired' USING ERRCODE = 'P0001', DETAIL = 'claim the brief again';
  END IF;

  SELECT * INTO v_p FROM blog_posts WHERE brief_id = p_brief_id FOR UPDATE;
  IF FOUND THEN
    IF v_p.status = 'published' THEN RAISE EXCEPTION 'seo_brief_published' USING ERRCODE = 'P0001', DETAIL = v_p.slug; END IF;
    IF v_p.status = 'archived' THEN RAISE EXCEPTION 'seo_brief_not_claimable' USING ERRCODE = 'P0001', DETAIL = 'archived'; END IF;
    IF v_p.sent_back_at IS NULL THEN
      RAISE EXCEPTION 'seo_draft_waiting_review' USING ERRCODE = 'P0001', DETAIL = v_p.id;
    END IF;
    UPDATE blog_posts SET
      title = p_row->>'title', meta_title = p_row->>'meta_title', description = p_row->>'description',
      excerpt = p_row->>'excerpt', category = p_row->>'category', body = coalesce(p_row->'body', '[]'::jsonb),
      review_note = NULL, sent_back_at = NULL, created_by_key = p_key_id, updated_at = now()
     WHERE id = v_p.id
     RETURNING id, version INTO v_id, v_version;
  ELSE
    IF EXISTS (SELECT 1 FROM blog_posts WHERE slug = v_b.slug) THEN
      RAISE EXCEPTION 'seo_slug_taken' USING ERRCODE = 'P0001', DETAIL = v_b.slug;
    END IF;
    INSERT INTO blog_posts (slug, title, meta_title, description, excerpt, category, body, status, brief_id, created_by_key)
    VALUES (v_b.slug, p_row->>'title', p_row->>'meta_title', p_row->>'description', p_row->>'excerpt', p_row->>'category',
            coalesce(p_row->'body', '[]'::jsonb), 'pending_review', p_brief_id, p_key_id)
    RETURNING id, version INTO v_id, v_version;
    v_created := true;
  END IF;

  UPDATE seo_brief_claims SET status = 'consumed', ended_at = now(), post_id = v_id WHERE id = v_c.id;
  UPDATE seo_briefs SET status = 'drafted', drafted_at = now(), consumed_at = now(),
         claim_token = NULL, claim_expires_at = NULL
   WHERE id = p_brief_id;
  RETURN jsonb_build_object('post_id', v_id, 'slug', v_b.slug, 'version', v_version, 'created', v_created, 'status', 'pending_review');
END;
$$;

-- Replaces seo_publish_post(VARCHAR, VARCHAR) from seo_agent_migration.sql.
-- p_version: the draft version the person reviewed (NULL = no check).
DROP FUNCTION IF EXISTS seo_publish_post(VARCHAR, VARCHAR);
CREATE OR REPLACE FUNCTION seo_publish_post(p_post_id VARCHAR, p_user VARCHAR, p_version INTEGER) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_post blog_posts%ROWTYPE;
  v_brief seo_briefs%ROWTYPE;
  v_week INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('seo_publish_post'));
  SELECT * INTO v_post FROM blog_posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'post not found' USING ERRCODE = 'P0002';
  END IF;
  -- A second publish: the published URL, nothing changes.
  IF v_post.status = 'published' THEN
    RETURN jsonb_build_object('already', true, 'slug', v_post.slug, 'url', '/blog/' || v_post.slug);
  END IF;
  IF v_post.status <> 'pending_review' THEN
    RAISE EXCEPTION 'seo_post_not_publishable' USING ERRCODE = 'P0001', DETAIL = v_post.status;
  END IF;
  IF v_post.sent_back_at IS NOT NULL THEN
    RAISE EXCEPTION 'seo_post_sent_back' USING ERRCODE = 'P0001';
  END IF;
  IF p_version IS NOT NULL AND p_version <> v_post.version THEN
    RAISE EXCEPTION 'seo_draft_changed' USING ERRCODE = 'P0001', DETAIL = v_post.version::text;
  END IF;
  IF v_post.brief_id IS NOT NULL THEN
    SELECT * INTO v_brief FROM seo_briefs WHERE id = v_post.brief_id FOR UPDATE;
    IF NOT FOUND OR v_brief.status <> 'drafted' OR v_brief.approved_at IS NULL THEN
      RAISE EXCEPTION 'seo_brief_not_ready' USING ERRCODE = 'P0001', DETAIL = coalesce(v_brief.status, 'missing');
    END IF;
  END IF;
  SELECT count(*) INTO v_week FROM blog_posts
   WHERE status = 'published' AND published_at > now() - interval '7 days';
  IF v_week >= 3 THEN
    RAISE EXCEPTION 'seo_publish_limit' USING ERRCODE = 'P0001', DETAIL = v_week::text;
  END IF;
  UPDATE blog_posts SET status = 'published', published_at = now(), published_by = p_user, updated_at = now()
   WHERE id = p_post_id;
  IF v_post.brief_id IS NOT NULL THEN
    UPDATE seo_briefs SET status = 'published', published_at = now() WHERE id = v_post.brief_id;
  END IF;
  RETURN jsonb_build_object('slug', v_post.slug, 'url', '/blog/' || v_post.slug);
END;
$$;

REVOKE ALL ON FUNCTION
  blog_posts_bump_version(), seo_briefs_bump_version(),
  seo_brief_has_waiting_draft(VARCHAR), seo_release_expired_claims(VARCHAR),
  seo_claim_brief(VARCHAR, VARCHAR, VARCHAR, INTEGER, INTEGER), seo_save_draft(VARCHAR, VARCHAR, VARCHAR, JSONB),
  seo_publish_post(VARCHAR, VARCHAR, INTEGER)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  seo_schema_version(), seo_brief_has_waiting_draft(VARCHAR), seo_release_expired_claims(VARCHAR),
  seo_claim_brief(VARCHAR, VARCHAR, VARCHAR, INTEGER, INTEGER), seo_save_draft(VARCHAR, VARCHAR, VARCHAR, JSONB),
  seo_publish_post(VARCHAR, VARCHAR, INTEGER)
TO service_role;
