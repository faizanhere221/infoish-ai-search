-- Agent 2 shadow mode (v4.1 section 6, with Faizan's changes at the top of
-- docs/infoishai-agent-system-hybrid-v4-1-amendment.md), schema version 4
-- (seo_schema_version()). Run in the Supabase SQL Editor after
-- seo_measurement_migration.sql. Idempotent: safe to run more than once.
-- Running an earlier SEO migration again sets the version back: run the
-- later files again after it, in order.
--
-- What it changes:
--   outreach_settings.seo_mode: 'shadow' (set here when missing) or 'live'.
--     In shadow mode every Tier 1-4 proposal and every brief is saved with
--     shadow = true and no Approvals item; nothing can be applied. Only a
--     super admin switches to live, from /admin/seo/shadow, once the gate
--     passes (1 week with a Monday and a Thursday run, 5+ scored, 80%+
--     good, no pricing or invented-fact error, the rollback test passed).
--   outreach_settings.seo_shadow_started_at: when the shadow week started.
--   seo_proposals: shadow, expires_at (Tier 1: 14 days), source_ids, and
--     the shadow score (shadow_verdict good / bad, shadow_flags, note, who,
--     when). seo_briefs: shadow, expires_at (21 days).
--   seo_apply_change(): also refuses a shadow proposal and any apply while
--     seo_mode is not 'live' (copied from seo_agent_migration.sql).

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 4 $$;

INSERT INTO outreach_settings (key, value) VALUES ('seo_mode', '"shadow"'::jsonb) ON CONFLICT (key) DO NOTHING;
INSERT INTO outreach_settings (key, value) VALUES ('seo_shadow_started_at', to_jsonb(now())) ON CONFLICT (key) DO NOTHING;

-- ── seo_proposals ────────────────────────────────────────────────────────────
ALTER TABLE seo_proposals ADD COLUMN IF NOT EXISTS shadow BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE seo_proposals ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE seo_proposals ADD COLUMN IF NOT EXISTS source_ids TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE seo_proposals ADD COLUMN IF NOT EXISTS shadow_verdict VARCHAR(10);
ALTER TABLE seo_proposals ADD COLUMN IF NOT EXISTS shadow_flags TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE seo_proposals ADD COLUMN IF NOT EXISTS shadow_note TEXT;
ALTER TABLE seo_proposals ADD COLUMN IF NOT EXISTS scored_at TIMESTAMPTZ;
ALTER TABLE seo_proposals ADD COLUMN IF NOT EXISTS scored_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE seo_proposals DROP CONSTRAINT IF EXISTS seo_proposals_shadow_verdict_check;
ALTER TABLE seo_proposals ADD CONSTRAINT seo_proposals_shadow_verdict_check
  CHECK (shadow_verdict IS NULL OR shadow_verdict IN ('good', 'bad'));
ALTER TABLE seo_proposals DROP CONSTRAINT IF EXISTS seo_proposals_shadow_flags_check;
ALTER TABLE seo_proposals ADD CONSTRAINT seo_proposals_shadow_flags_check
  CHECK (shadow_flags <@ ARRAY['no_evidence', 'pricing_error', 'invented_fact', 'duplicate_missed', 'wrong_page', 'weak_value']::TEXT[]);
CREATE INDEX IF NOT EXISTS seo_proposals_shadow_idx ON seo_proposals (shadow, created_at DESC);

-- ── seo_briefs ───────────────────────────────────────────────────────────────
ALTER TABLE seo_briefs ADD COLUMN IF NOT EXISTS shadow BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE seo_briefs ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
-- A shadow brief never holds its slug: the live brief for the same slug can still be added.
DROP INDEX IF EXISTS seo_briefs_slug_key;
CREATE UNIQUE INDEX IF NOT EXISTS seo_briefs_slug_key ON seo_briefs (slug) WHERE status <> 'rejected' AND NOT shadow;

-- ── seo_apply_change(): no apply in shadow mode ──────────────────────────────
CREATE OR REPLACE FUNCTION seo_apply_change(
  p_proposal_id VARCHAR,
  p_values      JSONB,
  p_code_values JSONB,
  p_user        VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_prop  seo_proposals%ROWTYPE;
  v_over  seo_overrides%ROWTYPE;
  v_week  INTEGER;
  v_last  TIMESTAMPTZ;
  v_field TEXT;
  v_old   JSONB;
  v_count INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('seo_apply_change'));
  SELECT * INTO v_prop FROM seo_proposals WHERE id = p_proposal_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'proposal not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_prop.status = 'applied' THEN
    RETURN jsonb_build_object('already', true);
  END IF;
  IF v_prop.shadow THEN
    RAISE EXCEPTION 'seo_shadow' USING ERRCODE = 'P0001', DETAIL = 'shadow proposal';
  END IF;
  IF coalesce((SELECT value #>> '{}' FROM outreach_settings WHERE key = 'seo_mode'), 'shadow') <> 'live' THEN
    RAISE EXCEPTION 'seo_shadow' USING ERRCODE = 'P0001', DETAIL = 'seo_mode is not live';
  END IF;
  IF v_prop.tier <> 1 OR v_prop.status NOT IN ('pending', 'approved') OR v_prop.path IS NULL THEN
    RAISE EXCEPTION 'only a pending Tier 1 proposal can be applied' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(DISTINCT proposal_id) INTO v_week FROM seo_changes_log
   WHERE applied_at > now() - interval '7 days' AND proposal_id IS NOT NULL;
  IF v_week >= 5 THEN
    RAISE EXCEPTION 'seo_week_limit' USING ERRCODE = 'P0001', DETAIL = v_week::text;
  END IF;

  SELECT max(applied_at) INTO v_last FROM seo_changes_log WHERE path = v_prop.path;
  IF v_last IS NOT NULL AND v_last > now() - interval '28 days' THEN
    RAISE EXCEPTION 'seo_page_cooldown' USING ERRCODE = 'P0001',
      DETAIL = to_char((v_last + interval '28 days') AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD');
  END IF;

  SELECT * INTO v_over FROM seo_overrides WHERE path = v_prop.path FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO seo_overrides (path, updated_by) VALUES (v_prop.path, p_user) RETURNING * INTO v_over;
  END IF;

  FOR v_field IN SELECT jsonb_object_keys(coalesce(p_values, '{}'::jsonb)) LOOP
    IF v_field NOT IN ('title', 'description', 'faq', 'internal_links') THEN
      RAISE EXCEPTION 'unknown field %', v_field USING ERRCODE = '22023';
    END IF;
    v_old := CASE v_field
      WHEN 'title' THEN to_jsonb(v_over.title)
      WHEN 'description' THEN to_jsonb(v_over.description)
      WHEN 'faq' THEN v_over.faq
      ELSE v_over.internal_links END;
    INSERT INTO seo_changes_log (proposal_id, path, field, old_value, new_value, code_value, applied_by)
    VALUES (p_proposal_id, v_prop.path, v_field, v_old, p_values->v_field, p_code_values->v_field, p_user);
    v_count := v_count + 1;
  END LOOP;
  IF v_count = 0 THEN
    RAISE EXCEPTION 'nothing to apply' USING ERRCODE = '22023';
  END IF;

  UPDATE seo_overrides SET
    title = CASE WHEN p_values ? 'title' THEN p_values->>'title' ELSE title END,
    description = CASE WHEN p_values ? 'description' THEN p_values->>'description' ELSE description END,
    faq = CASE WHEN p_values ? 'faq' THEN p_values->'faq' ELSE faq END,
    internal_links = CASE WHEN p_values ? 'internal_links' THEN p_values->'internal_links' ELSE internal_links END,
    updated_at = now(), updated_by = p_user
  WHERE path = v_prop.path;

  UPDATE seo_proposals SET status = 'applied', decided_at = coalesce(decided_at, now()),
         decided_by = coalesce(decided_by, p_user)
   WHERE id = p_proposal_id;

  RETURN jsonb_build_object('path', v_prop.path, 'fields', v_count);
END;
$$;
