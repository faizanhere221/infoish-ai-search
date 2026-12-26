-- Agent 2 technical SEO monitoring (v4.1 section 10), schema version 5
-- (seo_schema_version()). Run in the Supabase SQL Editor after
-- seo_shadow_migration.sql.
--
--   seo_technical_issues  one row per issue, deduplicated by fingerprint
--                         (sha256 of type | path | cause, computed by the app).
--   seo_report_issues()   one runner report: upserts every issue seen, reopens
--                         a resolved one seen again, and resolves open issues
--                         of the checked types that were not seen this run.
--
-- Detection is Tier 0. Nothing here changes the site: a Tier 3 issue only
-- ever becomes a task for a person.

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 5 $$;

CREATE TABLE IF NOT EXISTS seo_technical_issues (
  id               VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  fingerprint      VARCHAR(64) NOT NULL UNIQUE,
  type             VARCHAR(40) NOT NULL CHECK (type IN (
                     'noindex', 'robots_blocked', 'canonical_mismatch', 'pricing_drift', 'sitemap_error',
                     'sitemap_bad_url', 'broken_link', 'redirect_chain', 'schema_error', 'metadata_duplicate',
                     'og_missing', 'title_truncation')),
  severity         VARCHAR(10) NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  recommended_tier SMALLINT NOT NULL CHECK (recommended_tier BETWEEN 2 AND 3),
  page_url         VARCHAR(500) NOT NULL,
  group_key        VARCHAR(600) NOT NULL,
  summary          VARCHAR(500) NOT NULL,
  affected_urls    TEXT[] NOT NULL DEFAULT '{}',
  evidence         JSONB NOT NULL DEFAULT '{}'::jsonb,
  status           VARCHAR(15) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved', 'ignored')),
  first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  reopened_at      TIMESTAMPTZ,
  resolved_at      TIMESTAMPTZ,
  resolved_by      VARCHAR(255),
  times_seen       INTEGER NOT NULL DEFAULT 1,
  last_run_id      VARCHAR(255),
  approval_id      VARCHAR(255) REFERENCES approvals(id) ON DELETE SET NULL,
  note             VARCHAR(1000),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS seo_technical_issues_status_idx ON seo_technical_issues (status, severity, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS seo_technical_issues_group_idx ON seo_technical_issues (group_key);
CREATE INDEX IF NOT EXISTS seo_technical_issues_alert_idx ON seo_technical_issues (severity, first_seen_at, reopened_at);

ALTER TABLE seo_technical_issues ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.seo_technical_issues TO service_role;

-- p_issues: [{fingerprint, type, severity, recommended_tier, page_url, group_key,
--             summary, affected_urls: [...], evidence: {...}}]
-- p_checked: the types this run checked; open issues of those types not seen
--            are resolved (by 'agent'). An ignored issue stays ignored.
-- Returns {new, seen, reopened, resolved, changed: [{id, fingerprint, kind: new|reopened}]}.
CREATE OR REPLACE FUNCTION seo_report_issues(p_run_id VARCHAR, p_checked TEXT[], p_issues JSONB) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_start    TIMESTAMPTZ := now();
  v_issue    JSONB;
  v_row      seo_technical_issues%ROWTYPE;
  v_new      INTEGER := 0;
  v_seen     INTEGER := 0;
  v_reopened INTEGER := 0;
  v_resolved INTEGER := 0;
  v_changed  JSONB := '[]'::jsonb;
  v_urls     TEXT[];
BEGIN
  IF jsonb_typeof(p_issues) <> 'array' THEN RAISE EXCEPTION 'seo_bad_issues'; END IF;
  IF jsonb_array_length(p_issues) > 500 THEN RAISE EXCEPTION 'seo_too_many_issues'; END IF;

  FOR v_issue IN SELECT value FROM jsonb_array_elements(p_issues) LOOP
    SELECT COALESCE(array_agg(u), '{}') INTO v_urls
      FROM (SELECT jsonb_array_elements_text(COALESCE(v_issue->'affected_urls', '[]'::jsonb)) AS u LIMIT 50) x;

    SELECT * INTO v_row FROM seo_technical_issues WHERE fingerprint = v_issue->>'fingerprint' FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO seo_technical_issues (fingerprint, type, severity, recommended_tier, page_url, group_key, summary,
                                        affected_urls, evidence, last_run_id)
      VALUES (v_issue->>'fingerprint', v_issue->>'type', v_issue->>'severity', (v_issue->>'recommended_tier')::smallint,
              left(v_issue->>'page_url', 500), left(v_issue->>'group_key', 600), left(v_issue->>'summary', 500),
              v_urls, COALESCE(v_issue->'evidence', '{}'::jsonb), p_run_id)
      RETURNING * INTO v_row;
      v_new := v_new + 1;
      v_changed := v_changed || jsonb_build_object('id', v_row.id, 'fingerprint', v_row.fingerprint, 'kind', 'new');
    ELSE
      UPDATE seo_technical_issues SET
        last_seen_at  = now(),
        times_seen    = times_seen + 1,
        severity      = v_issue->>'severity',
        summary       = left(v_issue->>'summary', 500),
        affected_urls = v_urls,
        evidence      = COALESCE(v_issue->'evidence', '{}'::jsonb),
        last_run_id   = p_run_id,
        status        = CASE WHEN status = 'resolved' THEN 'open' ELSE status END,
        reopened_at   = CASE WHEN status = 'resolved' THEN now() ELSE reopened_at END,
        resolved_at   = CASE WHEN status = 'resolved' THEN NULL ELSE resolved_at END,
        resolved_by   = CASE WHEN status = 'resolved' THEN NULL ELSE resolved_by END,
        updated_at    = now()
      WHERE id = v_row.id;
      IF v_row.status = 'resolved' THEN
        v_reopened := v_reopened + 1;
        v_changed := v_changed || jsonb_build_object('id', v_row.id, 'fingerprint', v_row.fingerprint, 'kind', 'reopened');
      ELSE
        v_seen := v_seen + 1;
      END IF;
    END IF;
  END LOOP;

  UPDATE seo_technical_issues SET status = 'resolved', resolved_at = now(), resolved_by = 'agent', updated_at = now()
   WHERE type = ANY(COALESCE(p_checked, '{}')) AND status IN ('open', 'acknowledged') AND last_seen_at < v_start;
  GET DIAGNOSTICS v_resolved = ROW_COUNT;

  RETURN jsonb_build_object('new', v_new, 'seen', v_seen, 'reopened', v_reopened, 'resolved', v_resolved, 'changed', v_changed);
END $$;

GRANT EXECUTE ON FUNCTION seo_report_issues(VARCHAR, TEXT[], JSONB) TO service_role;
