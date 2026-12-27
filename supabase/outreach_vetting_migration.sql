-- Creator vetting checklist. Schema version 23 (features.vetting).
-- Run after outreach_partner_shared_email_migration.sql (schema 22); it stops
-- when that one has not run.
--
-- No quality score is built from YouTube API data: YouTube's derived-metrics
-- policy forbids custom scores or ratios from API data. A person records what
-- the creator's own analytics show (a YouTube Studio screenshot, a PDF the
-- creator sent, or a manual entry), and the verdict comes from fixed rules:
--   red    ads_share_pct > 20 OR target_country_share_pct < 40
--   amber  ads_share_pct 10 to 20 OR target_country_share_pct 40 to 60
--   green  otherwise
-- (mirrored by vettingVerdict() in src/lib/outreach/vetting.ts: change both).
-- A verdict is valid for 90 days from checked_at (expires_on).
--
--   creator_vetting: one row per check. lead_id references the Creator
--     Database entry ON DELETE CASCADE, so erase (which deletes the entry),
--     a hard delete and the test cleanup take the checks with them. Removing
--     an entry from the Database is a soft delete and keeps them.
--   outreach_vetting_add() / outreach_vetting_delete(): one transaction each,
--     logged to outreach_activity as 'db_edited' with changes.vetting.
-- Idempotent.

DO $$
BEGIN
  IF outreach_schema_version() < 22 THEN
    RAISE EXCEPTION 'Run supabase/outreach_partner_shared_email_migration.sql first (schema 22), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 23 $fn$;

CREATE TABLE IF NOT EXISTS creator_vetting (
  id                       VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  lead_id                  VARCHAR(255) NOT NULL REFERENCES outreach_creator_db(lead_id) ON DELETE CASCADE,
  checked_at               DATE NOT NULL, -- the day the numbers were read (screenshot / PDF date)
  checked_by               VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  source                   VARCHAR(20) NOT NULL CHECK (source IN ('studio_screenshot', 'creator_pdf', 'manual')),
  period                   VARCHAR(3) NOT NULL CHECK (period IN ('28d', '90d')),
  -- YouTube advertising traffic as a % of views, as the creator's analytics show it.
  ads_share_pct            NUMERIC(5, 2) NOT NULL CHECK (ads_share_pct BETWEEN 0 AND 100),
  -- US + UK + CA + EU + AU as a % of views.
  target_country_share_pct NUMERIC(5, 2) NOT NULL CHECK (target_country_share_pct BETWEEN 0 AND 100),
  -- [{"country": "US", "pct": 41.5}, ...], as shown, largest first.
  top_countries            JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(top_countries) = 'array'),
  presenter_real           BOOLEAN, -- null = not checked
  notes                    TEXT CHECK (char_length(notes) <= 2000),
  -- [{"label": "studio-28d.png", "url": "https://..." | null}]; Agent 5's
  -- screenshots stay in the mailbox and are named by label + approval_id.
  attachments              JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachments) = 'array'),
  approval_id              VARCHAR(255) REFERENCES approvals(id) ON DELETE SET NULL,
  verdict                  VARCHAR(5) GENERATED ALWAYS AS (
                             CASE
                               WHEN ads_share_pct > 20 OR target_country_share_pct < 40 THEN 'red'
                               WHEN ads_share_pct >= 10 OR target_country_share_pct <= 60 THEN 'amber'
                               ELSE 'green'
                             END) STORED,
  expires_on               DATE GENERATED ALWAYS AS (checked_at + 90) STORED,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS creator_vetting_lead_idx ON creator_vetting (lead_id, checked_at DESC, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS creator_vetting_approval_idx ON creator_vetting (approval_id) WHERE approval_id IS NOT NULL;

ALTER TABLE creator_vetting ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON creator_vetting FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.creator_vetting TO service_role;

-- Adds one check. The lead must exist, not be deleted and be in the Creator
-- Database. checked_at can't be in the future (Karachi day). An approval id
-- already used answers its existing row (a retried apply adds nothing).
CREATE OR REPLACE FUNCTION outreach_vetting_add(p_lead_id VARCHAR, p_user_id VARCHAR, p_row JSONB, p_approval_id VARCHAR)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_lead outreach_creators%ROWTYPE;
  v_row creator_vetting%ROWTYPE;
  v_checked DATE := (p_row->>'checked_at')::date;
BEGIN
  SELECT * INTO v_lead FROM outreach_creators WHERE lead_id = p_lead_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_lead_id; END IF;
  IF v_lead.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'outreach_deleted' USING DETAIL = p_lead_id; END IF;
  IF NOT EXISTS (SELECT 1 FROM outreach_creator_db WHERE lead_id = p_lead_id AND removed_at IS NULL) THEN
    RAISE EXCEPTION 'outreach_vetting_not_in_db' USING DETAIL = p_lead_id;
  END IF;
  IF v_checked IS NULL OR v_checked > (now() AT TIME ZONE 'Asia/Karachi')::date THEN
    RAISE EXCEPTION 'outreach_vetting_bad_date' USING DETAIL = coalesce(p_row->>'checked_at', '');
  END IF;

  IF p_approval_id IS NOT NULL THEN
    SELECT * INTO v_row FROM creator_vetting WHERE approval_id = p_approval_id;
    IF FOUND THEN RETURN to_jsonb(v_row); END IF;
  END IF;

  INSERT INTO creator_vetting (lead_id, checked_at, checked_by, source, period, ads_share_pct, target_country_share_pct,
                               top_countries, presenter_real, notes, attachments, approval_id)
  VALUES (p_lead_id, v_checked, p_user_id, p_row->>'source', p_row->>'period',
          (p_row->>'ads_share_pct')::numeric, (p_row->>'target_country_share_pct')::numeric,
          coalesce(p_row->'top_countries', '[]'::jsonb),
          CASE WHEN p_row ? 'presenter_real' AND jsonb_typeof(p_row->'presenter_real') = 'boolean' THEN (p_row->>'presenter_real')::boolean END,
          nullif(p_row->>'notes', ''),
          coalesce(p_row->'attachments', '[]'::jsonb),
          p_approval_id)
  RETURNING * INTO v_row;

  INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, changes)
  VALUES ('creator', p_lead_id, p_user_id, 'db_edited', jsonb_build_object('vetting', jsonb_build_object(
    'old', NULL,
    'new', jsonb_build_object('id', v_row.id, 'checked_at', v_row.checked_at, 'verdict', v_row.verdict, 'source', v_row.source))));
  RETURN to_jsonb(v_row);
END;
$$;

-- Deletes one check (a mistaken entry; admins only, enforced in the route).
CREATE OR REPLACE FUNCTION outreach_vetting_delete(p_id VARCHAR, p_lead_id VARCHAR, p_user_id VARCHAR)
RETURNS BOOLEAN
LANGUAGE plpgsql AS $$
DECLARE
  v_row creator_vetting%ROWTYPE;
  v_deleted TIMESTAMPTZ;
BEGIN
  SELECT deleted_at INTO v_deleted FROM outreach_creators WHERE lead_id = p_lead_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_lead_id; END IF;
  IF v_deleted IS NOT NULL THEN RAISE EXCEPTION 'outreach_deleted' USING DETAIL = p_lead_id; END IF;
  DELETE FROM creator_vetting WHERE id = p_id AND lead_id = p_lead_id RETURNING * INTO v_row;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, changes)
  VALUES ('creator', p_lead_id, p_user_id, 'db_edited', jsonb_build_object('vetting', jsonb_build_object(
    'old', jsonb_build_object('id', v_row.id, 'checked_at', v_row.checked_at, 'verdict', v_row.verdict, 'source', v_row.source),
    'new', NULL)));
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION
  outreach_schema_version(),
  outreach_vetting_add(VARCHAR, VARCHAR, JSONB, VARCHAR),
  outreach_vetting_delete(VARCHAR, VARCHAR, VARCHAR)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  outreach_schema_version(),
  outreach_vetting_add(VARCHAR, VARCHAR, JSONB, VARCHAR),
  outreach_vetting_delete(VARCHAR, VARCHAR, VARCHAR)
TO service_role;
