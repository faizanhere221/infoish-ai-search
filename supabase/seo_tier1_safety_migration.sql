-- SEO step 9: Tier 1 change safety and the recorded rollback test
-- (docs/infoishai-agent-system-hybrid-v4-1-amendment.md section 5).
-- Run after seo_technical_migration.sql. seo_schema_version() = 6.
--
--   seo_proposals.rollback_plan: stored when a Tier 1 proposal is made (or,
--     for an older proposal, right before it is applied): the override
--     table, path, fields, the override values before, the code values and
--     the cache refresh step. seo_apply_change() refuses a proposal without one.
--   seo_changes_log.verify: what the live page showed after apply / rollback.
--   seo_rollback_tests: the rollback test on one low-risk live page, step by
--     step. A pass writes outreach_settings.seo_rollback_test (the go-live gate).
--   seo_apply_change(): copied from seo_shadow_migration.sql, and also
--     refuses an expired proposal, one without a rollback plan, and a page
--     with a rollback test in progress.

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 6 $$;

ALTER TABLE seo_proposals ADD COLUMN IF NOT EXISTS rollback_plan JSONB;
ALTER TABLE seo_changes_log ADD COLUMN IF NOT EXISTS verify JSONB;

-- ── seo_rollback_tests ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS seo_rollback_tests (
  id           VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  path         TEXT NOT NULL,
  test_title   TEXT NOT NULL,
  -- The override row before the test: {exists, title}. Restored exactly.
  before       JSONB NOT NULL,
  -- The title the live page showed before the test.
  live_before  TEXT,
  status       VARCHAR(20) NOT NULL DEFAULT 'applied'
               CHECK (status IN ('applied', 'restored', 'passed', 'failed')),
  steps        JSONB NOT NULL DEFAULT '[]'::jsonb,
  error        TEXT,
  started_by   VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  restored_at  TIMESTAMPTZ,
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS seo_rollback_tests_started_idx ON seo_rollback_tests (started_at DESC);
-- One test in progress at a time.
CREATE UNIQUE INDEX IF NOT EXISTS seo_rollback_tests_one_open ON seo_rollback_tests ((true)) WHERE status IN ('applied', 'restored');

ALTER TABLE seo_rollback_tests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_rollback_tests FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_rollback_tests TO service_role;

-- ── seo_apply_change(): + expiry, rollback plan, rollback test ──────────────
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
  IF v_prop.expires_at IS NOT NULL AND v_prop.expires_at < now() THEN
    RAISE EXCEPTION 'seo_expired' USING ERRCODE = 'P0001',
      DETAIL = to_char(v_prop.expires_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD');
  END IF;
  IF v_prop.rollback_plan IS NULL THEN
    RAISE EXCEPTION 'seo_no_rollback_plan' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM seo_rollback_tests WHERE path = v_prop.path AND status IN ('applied', 'restored')) THEN
    RAISE EXCEPTION 'seo_rollback_test_running' USING ERRCODE = 'P0001';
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

-- ── Rollback test ────────────────────────────────────────────────────────────
-- Start: saves the override row as it is, then sets a test title on the page.
-- Same lock as apply / rollback. Refused on a page changed in the last 28
-- days or with a pending Tier 1 proposal, and while another test is open.
CREATE OR REPLACE FUNCTION seo_rollback_test_start(
  p_path        TEXT,
  p_test_title  TEXT,
  p_live_before TEXT,
  p_user        VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_over seo_overrides%ROWTYPE;
  v_found BOOLEAN;
  v_last TIMESTAMPTZ;
  v_id   VARCHAR;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('seo_apply_change'));
  IF EXISTS (SELECT 1 FROM seo_rollback_tests WHERE status IN ('applied', 'restored')) THEN
    RAISE EXCEPTION 'seo_rollback_test_running' USING ERRCODE = 'P0001';
  END IF;
  SELECT max(applied_at) INTO v_last FROM seo_changes_log WHERE path = p_path;
  IF v_last IS NOT NULL AND v_last > now() - interval '28 days' THEN
    RAISE EXCEPTION 'seo_page_cooldown' USING ERRCODE = 'P0001',
      DETAIL = to_char((v_last + interval '28 days') AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD');
  END IF;
  IF EXISTS (SELECT 1 FROM seo_proposals WHERE path = p_path AND tier = 1 AND status IN ('pending', 'approved') AND NOT shadow) THEN
    RAISE EXCEPTION 'seo_page_pending' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_over FROM seo_overrides WHERE path = p_path FOR UPDATE;
  v_found := FOUND;
  INSERT INTO seo_rollback_tests (path, test_title, before, live_before, started_by, steps)
  VALUES (p_path, p_test_title,
          jsonb_build_object('exists', v_found, 'title', CASE WHEN v_found THEN to_jsonb(v_over.title) ELSE 'null'::jsonb END),
          p_live_before, p_user,
          jsonb_build_array(jsonb_build_object('step', 'test_title_set', 'at', now())))
  RETURNING id INTO v_id;

  IF v_found THEN
    UPDATE seo_overrides SET title = p_test_title, updated_at = now(), updated_by = p_user WHERE path = p_path;
  ELSE
    INSERT INTO seo_overrides (path, title, updated_by) VALUES (p_path, p_test_title, p_user);
  END IF;
  RETURN jsonb_build_object('test_id', v_id, 'path', p_path);
END;
$$;

-- Restore: puts the override row back exactly (deleted again if the test made it).
CREATE OR REPLACE FUNCTION seo_rollback_test_restore(p_test_id VARCHAR, p_user VARCHAR) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_test seo_rollback_tests%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('seo_apply_change'));
  SELECT * INTO v_test FROM seo_rollback_tests WHERE id = p_test_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'test not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_test.status <> 'applied' THEN
    RETURN jsonb_build_object('already', true, 'status', v_test.status);
  END IF;
  IF (v_test.before->>'exists')::boolean THEN
    UPDATE seo_overrides SET title = v_test.before->>'title', updated_at = now(), updated_by = p_user WHERE path = v_test.path;
  ELSE
    DELETE FROM seo_overrides WHERE path = v_test.path;
  END IF;
  UPDATE seo_rollback_tests SET status = 'restored', restored_at = now(),
         steps = steps || jsonb_build_array(jsonb_build_object('step', 'restored', 'at', now()))
   WHERE id = p_test_id;
  RETURN jsonb_build_object('path', v_test.path);
END;
$$;

-- Finish: only a restored test. A pass records the gate setting.
CREATE OR REPLACE FUNCTION seo_rollback_test_finish(
  p_test_id VARCHAR,
  p_passed  BOOLEAN,
  p_steps   JSONB,
  p_error   TEXT,
  p_user    VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_test seo_rollback_tests%ROWTYPE;
BEGIN
  SELECT * INTO v_test FROM seo_rollback_tests WHERE id = p_test_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'test not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_test.status IN ('passed', 'failed') THEN
    RETURN jsonb_build_object('already', true, 'status', v_test.status);
  END IF;
  IF v_test.status <> 'restored' THEN
    RAISE EXCEPTION 'seo_rollback_test_not_restored' USING ERRCODE = 'P0001';
  END IF;
  UPDATE seo_rollback_tests SET status = CASE WHEN p_passed THEN 'passed' ELSE 'failed' END,
         steps = steps || coalesce(p_steps, '[]'::jsonb), error = p_error, finished_at = now()
   WHERE id = p_test_id;
  IF p_passed THEN
    INSERT INTO outreach_settings (key, value, updated_by, updated_at)
    VALUES ('seo_rollback_test', jsonb_build_object('passed_at', now(), 'path', v_test.path, 'test_id', v_test.id,
                                                    'proposal_id', NULL, 'by', p_user), p_user, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
  END IF;
  RETURN jsonb_build_object('status', CASE WHEN p_passed THEN 'passed' ELSE 'failed' END);
END;
$$;

REVOKE ALL ON FUNCTION seo_rollback_test_start(TEXT, TEXT, TEXT, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seo_rollback_test_restore(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION seo_rollback_test_finish(VARCHAR, BOOLEAN, JSONB, TEXT, VARCHAR) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION seo_rollback_test_start(TEXT, TEXT, TEXT, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION seo_rollback_test_restore(VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION seo_rollback_test_finish(VARCHAR, BOOLEAN, JSONB, TEXT, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION seo_apply_change(VARCHAR, JSONB, JSONB, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION seo_schema_version() TO service_role;
