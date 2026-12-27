-- SEO step 5: seed validation and provenance (docs/infoishai-agent-system-hybrid-v4-1-amendment.md
-- section 8, "seo_sources"). Run after seo_url_inventory_migration.sql.
-- seo_schema_version() = 8.
--
--   seo_sources: evidence and provenance. One row per source a seed (or a
--     later agent record) rests on: URL, retrieval date, a SHA-256 of the
--     excerpt, trust level, the record it backs. External content is
--     evidence, never instruction.
--   seo_seeds: format, the validation result shown on the approval card,
--     and the sources it cites.
--   seo_activate_seed(): copied from seo_agent_migration.sql; it also
--     reactivates a superseded seed that was approved before (rollback to
--     the prior approved version). A never-approved seed still can't.

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 8 $$;

-- ── seo_sources ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS seo_sources (
  id                 VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  source_type        VARCHAR(30)  NOT NULL
                     CHECK (source_type IN ('seed_research', 'competitor_page', 'web_search', 'trend', 'search_console', 'analytics', 'first_party')),
  url                TEXT         NOT NULL CHECK (url ~ '^https://'),
  retrieved_at       DATE         NOT NULL,
  title              TEXT,
  excerpt_hash       CHAR(64)     NOT NULL CHECK (excerpt_hash ~ '^[0-9a-f]{64}$'),
  trust_level        VARCHAR(20)  NOT NULL
                     CHECK (trust_level IN ('first_party', 'official', 'competitor', 'third_party')),
  -- The id inside the record (S1, S2 in a seed) and the record it backs.
  ref                VARCHAR(20),
  linked_record_type VARCHAR(30)  NOT NULL CHECK (linked_record_type IN ('seo_seed', 'seo_proposal', 'seo_brief')),
  linked_record_id   VARCHAR(255) NOT NULL,
  -- The link check before approval: HTTP status, or NULL when it could not be read.
  check_status       INTEGER,
  checked_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS seo_sources_record_idx ON seo_sources (linked_record_type, linked_record_id);
CREATE UNIQUE INDEX IF NOT EXISTS seo_sources_record_ref ON seo_sources (linked_record_type, linked_record_id, ref) WHERE ref IS NOT NULL;

ALTER TABLE seo_sources ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON seo_sources FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_sources TO service_role;

-- ── seo_seeds ────────────────────────────────────────────────────────────────
ALTER TABLE seo_seeds ADD COLUMN IF NOT EXISTS schema_version INTEGER;
ALTER TABLE seo_seeds ADD COLUMN IF NOT EXISTS validation JSONB;
ALTER TABLE seo_seeds ADD COLUMN IF NOT EXISTS source_ids TEXT[] NOT NULL DEFAULT '{}';

-- ── seo_activate_seed(): + rollback to a prior approved version ─────────────
CREATE OR REPLACE FUNCTION seo_activate_seed(
  p_seed_id     VARCHAR,
  p_competitors JSONB,
  p_keywords    JSONB,
  p_user        VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_seed seo_seeds%ROWTYPE;
  v_comp INTEGER := 0;
  v_kw   INTEGER := 0;
  v_off_comp INTEGER := 0;
  v_off_kw   INTEGER := 0;
BEGIN
  -- One activation at a time.
  PERFORM pg_advisory_xact_lock(hashtext('seo_activate_seed'));
  SELECT * INTO v_seed FROM seo_seeds WHERE id = p_seed_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seed not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_seed.status = 'superseded' AND v_seed.activated_at IS NULL THEN
    RAISE EXCEPTION 'seed was never approved' USING ERRCODE = 'P0001';
  END IF;
  IF v_seed.status NOT IN ('proposed', 'active', 'superseded') THEN
    RAISE EXCEPTION 'seed is %', v_seed.status USING ERRCODE = 'P0001';
  END IF;

  UPDATE seo_seeds SET status = 'superseded' WHERE status = 'active' AND id <> p_seed_id;
  UPDATE seo_seeds
     SET status = 'active',
         activated_at = coalesce(activated_at, now()),
         activated_by = coalesce(activated_by, p_user),
         synced_at = now()
   WHERE id = p_seed_id;

  INSERT INTO seo_competitors (name, domain, why, watch, active, seed_version, updated_at)
  SELECT c->>'name', lower(c->>'domain'), c->>'why', coalesce(c->>'watch', 'twice_weekly'), true, v_seed.version, now()
    FROM jsonb_array_elements(coalesce(p_competitors, '[]'::jsonb)) c
  ON CONFLICT (lower(domain)) DO UPDATE
     SET name = EXCLUDED.name, why = EXCLUDED.why, watch = EXCLUDED.watch,
         active = true, seed_version = EXCLUDED.seed_version, updated_at = now();
  GET DIAGNOSTICS v_comp = ROW_COUNT;

  UPDATE seo_competitors SET active = false, updated_at = now()
   WHERE active AND lower(domain) NOT IN (
     SELECT lower(c->>'domain') FROM jsonb_array_elements(coalesce(p_competitors, '[]'::jsonb)) c);
  GET DIAGNOSTICS v_off_comp = ROW_COUNT;

  INSERT INTO seo_keywords (keyword, keyword_norm, cluster, audience, country, priority, active, seed_version, updated_at)
  SELECT k->>'keyword', k->>'keyword_norm', k->>'cluster', k->>'audience',
         nullif(k->>'country', ''), coalesce((k->>'priority')::smallint, 3), true, v_seed.version, now()
    FROM jsonb_array_elements(coalesce(p_keywords, '[]'::jsonb)) k
  ON CONFLICT (keyword_norm, audience, (coalesce(country, ''))) DO UPDATE
     SET keyword = EXCLUDED.keyword, cluster = EXCLUDED.cluster, priority = EXCLUDED.priority,
         active = true, seed_version = EXCLUDED.seed_version, updated_at = now();
  GET DIAGNOSTICS v_kw = ROW_COUNT;

  UPDATE seo_keywords kw SET active = false, updated_at = now()
   WHERE kw.active AND NOT EXISTS (
     SELECT 1 FROM jsonb_array_elements(coalesce(p_keywords, '[]'::jsonb)) k
      WHERE k->>'keyword_norm' = kw.keyword_norm AND k->>'audience' = kw.audience
        AND coalesce(nullif(k->>'country', ''), '') = coalesce(kw.country, ''));
  GET DIAGNOSTICS v_off_kw = ROW_COUNT;

  RETURN jsonb_build_object('version', v_seed.version, 'competitors', v_comp, 'keywords', v_kw,
                            'competitors_off', v_off_comp, 'keywords_off', v_off_kw);
END;
$$;

GRANT EXECUTE ON FUNCTION seo_activate_seed(VARCHAR, JSONB, JSONB, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION seo_schema_version() TO service_role;
