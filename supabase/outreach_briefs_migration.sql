-- Outreach: brand briefs and the shortlist builder (schema 27).
-- Run after supabase/outreach_sighting_cap_migration.sql (schema 26).
--
-- brand_briefs: what a brand asked for, recorded on the brand lead. One open
-- (not closed) brief per brand. A shortlist starts only from a qualified
-- brief: a budget, a market (countries), a niche and a timeline (a start
-- date or a deadline), outreach_brief_missing(), mirrored by briefMissing()
-- in src/lib/outreach/shortlist.ts. Every edit moves `version`; a shortlist
-- names the version it was built from.
--
-- outreach_brief_shortlist(): queues one `shortlist` approval for the brief
-- (agent 'shortlist', built by the API from the Creator Database) in one
-- transaction:
--   * the brief exists, is not closed, is the version the person saw
--     (outreach_brief_changed), its brand is not deleted;
--   * qualified (outreach_brief_not_qualified, DETAIL the missing parts);
--   * confirmed within 5 working days (outreach_brief_stale; "Reconfirmed"
--     on the brief resets it), outreach_working_days_since() mirrored by
--     workingDaysSince();
--   * at most p_max_active briefs in 'shortlisting' at once (3, v4.1
--     section 3; outreach_shortlists_full) unless p_override (super admins);
--   * a pending shortlist for the brief answers that item (duplicate).
-- The brief goes to 'shortlisting' (an active shortlist) until it is closed,
-- or back to 'open' when its shortlist is rejected (the decision route).
-- Nothing is sent: approving a shortlist only marks it approved.
-- New table: RLS on, service_role only. Idempotent.

DO $$
BEGIN
  IF outreach_schema_version() < 26 THEN
    RAISE EXCEPTION 'Run supabase/outreach_sighting_cap_migration.sql first (schema 26), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 27 $fn$;

CREATE TABLE IF NOT EXISTS brand_briefs (
  id               VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  lead_id          VARCHAR(255) NOT NULL REFERENCES outreach_brands(lead_id) ON DELETE CASCADE,
  version          INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  status           VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'shortlisting', 'closed')),
  budget_min       NUMERIC(12, 2) CHECK (budget_min >= 0),
  budget_max       NUMERIC(12, 2) CHECK (budget_max >= 0),
  budget_currency  CHAR(3) NOT NULL DEFAULT 'USD' CHECK (budget_currency ~ '^[A-Z]{3}$'),
  countries        TEXT[] NOT NULL DEFAULT '{}',   -- ISO codes ("US")
  niches           TEXT[] NOT NULL DEFAULT '{}',   -- NICHES names
  platforms        TEXT[] NOT NULL DEFAULT '{}'
                     CHECK (platforms <@ ARRAY['youtube', 'linkedin', 'twitter', 'tiktok', 'instagram']::TEXT[]),
  formats          TEXT[] NOT NULL DEFAULT '{}',
  creators_wanted  INTEGER CHECK (creators_wanted BETWEEN 1 AND 50),
  timeline_start   DATE,
  timeline_end     DATE,
  deliverables     TEXT CHECK (char_length(deliverables) <= 1000),
  source           TEXT CHECK (char_length(source) <= 500),   -- where the brief came from (call, email)
  notes            TEXT CHECK (char_length(notes) <= 2000),
  confirmed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),       -- the brand confirmed it (reset by "Reconfirmed")
  shortlists_built INTEGER NOT NULL DEFAULT 0,
  created_by       VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by       VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at        TIMESTAMPTZ,
  closed_by        VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  close_reason     VARCHAR(20) CHECK (close_reason IN ('won', 'lost', 'no_reply', 'not_a_fit', 'other')),
  CHECK (budget_min IS NULL OR budget_max IS NULL OR budget_min <= budget_max),
  CHECK (timeline_start IS NULL OR timeline_end IS NULL OR timeline_start <= timeline_end),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS brand_briefs_one_open_idx ON brand_briefs (lead_id) WHERE status <> 'closed';
CREATE INDEX IF NOT EXISTS brand_briefs_lead_idx ON brand_briefs (lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS brand_briefs_active_idx ON brand_briefs (status) WHERE status = 'shortlisting';

ALTER TABLE brand_briefs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brand_briefs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.brand_briefs TO service_role;

-- Countries as ISO codes, like every other outreach country column.
CREATE OR REPLACE FUNCTION outreach_brand_briefs_before_write() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.countries := coalesce((SELECT array_agg(DISTINCT coalesce(outreach_country_code(c), c)) FROM unnest(NEW.countries) c WHERE btrim(c) <> ''), '{}');
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS outreach_brand_briefs_before_write ON brand_briefs;
CREATE TRIGGER outreach_brand_briefs_before_write BEFORE INSERT OR UPDATE OF countries ON brand_briefs
  FOR EACH ROW EXECUTE FUNCTION outreach_brand_briefs_before_write();

-- What the brief lacks. Mirrored by briefMissing().
CREATE OR REPLACE FUNCTION outreach_brief_missing(b brand_briefs) RETURNS TEXT[]
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT array_remove(ARRAY[
    CASE WHEN b.budget_min IS NULL AND b.budget_max IS NULL THEN 'budget' END,
    CASE WHEN cardinality(b.countries) = 0 THEN 'market' END,
    CASE WHEN cardinality(b.niches) = 0 THEN 'niche' END,
    CASE WHEN b.timeline_start IS NULL AND b.timeline_end IS NULL THEN 'timeline' END
  ], NULL)
$fn$;

-- Mon to Fri days after p_from up to p_to (p_from itself not counted).
-- Mirrored by workingDaysSince().
CREATE OR REPLACE FUNCTION outreach_working_days_since(p_from DATE, p_to DATE) RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE WHEN p_to <= p_from THEN 0 ELSE (
    SELECT count(*)::int FROM generate_series(p_from + 1, p_to, interval '1 day') d
     WHERE extract(isodow FROM d) < 6) END
$fn$;

CREATE OR REPLACE FUNCTION outreach_brief_shortlist(
  p_brief_id VARCHAR, p_version INTEGER, p_payload JSONB, p_subject TEXT, p_note TEXT,
  p_override BOOLEAN, p_max_active INTEGER, p_user_id VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_b brand_briefs%ROWTYPE;
  v_missing TEXT[];
  v_active INTEGER;
  v_item approvals%ROWTYPE;
BEGIN
  SELECT * INTO v_b FROM brand_briefs WHERE id = p_brief_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_brief_not_found' USING DETAIL = coalesce(p_brief_id, ''); END IF;
  IF v_b.status = 'closed' THEN RAISE EXCEPTION 'outreach_brief_closed' USING DETAIL = v_b.id; END IF;
  IF v_b.version <> p_version THEN RAISE EXCEPTION 'outreach_brief_changed' USING DETAIL = v_b.version::text; END IF;
  IF EXISTS (SELECT 1 FROM outreach_brands WHERE lead_id = v_b.lead_id AND deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'outreach_deleted' USING DETAIL = v_b.lead_id;
  END IF;
  v_missing := outreach_brief_missing(v_b);
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION 'outreach_brief_not_qualified' USING DETAIL = array_to_string(v_missing, ',');
  END IF;
  IF outreach_working_days_since((v_b.confirmed_at AT TIME ZONE 'Asia/Karachi')::date, v_today) > 5 THEN
    RAISE EXCEPTION 'outreach_brief_stale' USING DETAIL = v_b.id;
  END IF;
  IF jsonb_typeof(p_payload -> 'creator_lead_ids') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload -> 'creator_lead_ids') = 0 THEN
    RAISE EXCEPTION 'outreach_shortlist_empty';
  END IF;

  -- A shortlist already waiting for this brief: answer it.
  SELECT * INTO v_item FROM approvals
   WHERE type = 'shortlist' AND status = 'pending' AND context ->> 'brief_id' = v_b.id
   ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('approval_id', v_item.id, 'brief', to_jsonb(v_b), 'duplicate', true);
  END IF;

  IF v_b.status <> 'shortlisting' THEN
    -- One lock for the whole count, so two builds never both take the last slot.
    PERFORM pg_advisory_xact_lock(hashtext('brief_shortlists_active'));
    SELECT count(*) INTO v_active FROM brand_briefs WHERE status = 'shortlisting' AND id <> v_b.id;
    IF v_active >= p_max_active AND NOT coalesce(p_override, false) THEN
      RAISE EXCEPTION 'outreach_shortlists_full' USING DETAIL = v_active || '/' || p_max_active;
    END IF;
  END IF;

  INSERT INTO approvals (type, agent, priority, lead_type, lead_id, subject, note, context, payload, dedupe_key)
  VALUES ('shortlist', 'shortlist', 'normal', 'brand', v_b.lead_id, left(p_subject, 300), p_note,
          jsonb_build_object('brief_id', v_b.id, 'brief_version', v_b.version, 'built_by', p_user_id,
                             'override', coalesce(p_override, false) AND v_b.status <> 'shortlisting'),
          p_payload || jsonb_build_object('brief_id', v_b.id, 'brief_version', v_b.version),
          'shortlist:' || v_b.id || ':' || (v_b.shortlists_built + 1))
  RETURNING * INTO v_item;

  UPDATE brand_briefs SET status = 'shortlisting', shortlists_built = shortlists_built + 1
   WHERE id = v_b.id RETURNING * INTO v_b;
  RETURN jsonb_build_object('approval_id', v_item.id, 'brief', to_jsonb(v_b), 'duplicate', false);
END;
$$;

REVOKE ALL ON FUNCTION outreach_brand_briefs_before_write() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_brief_missing(brand_briefs) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_working_days_since(DATE, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_brief_shortlist(VARCHAR, INTEGER, JSONB, TEXT, TEXT, BOOLEAN, INTEGER, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_schema_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_brief_missing(brand_briefs) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_working_days_since(DATE, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_brief_shortlist(VARCHAR, INTEGER, JSONB, TEXT, TEXT, BOOLEAN, INTEGER, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_schema_version() TO service_role;

NOTIFY pgrst, 'reload schema';
