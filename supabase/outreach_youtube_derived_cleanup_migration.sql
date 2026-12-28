-- Remove derived metrics built from YouTube API data. Run after
-- outreach_field_sources_migration.sql (schema 17). Schema version unchanged.
--
-- YouTube's derived-metrics policy forbids metrics we compute from API
-- data. This file:
--   1. drops outreach_creators_v and outreach_yt_metrics() (median views,
--      views-to-subscribers, engagement calculated from the stored raw
--      videos). The app reads outreach_creators again.
--   2. clears, on creator leads, the derived values already stored:
--        avg_views and engagement_pct, unless a person typed them (those are
--          creator-provided, outreach_typed_fields());
--        extra keys uploads_last_30d, uploads_last_30_days,
--          days_since_last_upload, views_to_subs, views_to_subs_pct,
--          avg_views_last10, median_views_last10, engagement_last10,
--          unless typed;
--      and their field_sources tags. One outreach_retention_log row per lead
--      (action 'clear', the field names, detail.reason
--      'derived_youtube_metric'); the counts are raised as a NOTICE and
--      returned by the last SELECT.
--
-- SAFETY. It refuses to run unless
--   * you download the creators Backup CSV first (Team page, Data retention
--     card): taken within the last 24 hours (outreach_settings
--     retention_backup_creators_at), and
--   * you confirm it: put this line FIRST in the SQL Editor, above the file:
--       SET outreach.confirm_derived_cleanup = 'CLEAR';
-- Idempotent: a second run finds nothing to clear.

DO $$
DECLARE
  v_backup TEXT;
BEGIN
  IF coalesce(current_setting('outreach.confirm_derived_cleanup', true), '') <> 'CLEAR' THEN
    RAISE EXCEPTION 'Not confirmed. Download the creators Backup CSV, then run: SET outreach.confirm_derived_cleanup = ''CLEAR''; followed by this file, in the same SQL Editor run.';
  END IF;
  SELECT value #>> '{}' INTO v_backup FROM outreach_settings WHERE key = 'retention_backup_creators_at';
  IF v_backup IS NULL OR v_backup::timestamptz < now() - interval '24 hours' THEN
    RAISE EXCEPTION 'No creators Backup CSV in the last 24 hours (last: %). Download it on the Team page, Data retention card, first.', coalesce(v_backup, 'never');
  END IF;
END $$;

DROP VIEW IF EXISTS outreach_creators_v;
DROP FUNCTION IF EXISTS outreach_yt_metrics(JSONB);

DO $$
DECLARE
  v_keys CONSTANT TEXT[] := ARRAY['uploads_last_30d', 'uploads_last_30_days', 'days_since_last_upload', 'views_to_subs',
                                  'views_to_subs_pct', 'avg_views_last10', 'median_views_last10', 'engagement_last10'];
  r RECORD;
  v_typed TEXT[];
  v_fields TEXT[];
  v_extra JSONB;
  v_sources JSONB;
  v_k TEXT;
  v_leads INTEGER := 0;
  v_avg INTEGER := 0;
  v_eng INTEGER := 0;
  v_extra_n INTEGER := 0;
BEGIN
  FOR r IN
    SELECT lead_id, avg_views, engagement_pct, extra, field_sources
      FROM outreach_creators
     WHERE avg_views IS NOT NULL OR engagement_pct IS NOT NULL OR coalesce(extra, '{}'::jsonb) ?| v_keys
     FOR UPDATE
  LOOP
    v_typed := coalesce(outreach_typed_fields('creator', r.lead_id), '{}');
    v_fields := '{}';
    v_extra := coalesce(r.extra, '{}'::jsonb);
    v_sources := coalesce(r.field_sources, '{}'::jsonb);
    IF r.avg_views IS NOT NULL AND NOT ('avg_views' = ANY (v_typed)) THEN
      v_fields := array_append(v_fields, 'avg_views'); v_avg := v_avg + 1; v_sources := v_sources - 'avg_views';
    END IF;
    IF r.engagement_pct IS NOT NULL AND NOT ('engagement_pct' = ANY (v_typed)) THEN
      v_fields := array_append(v_fields, 'engagement_pct'); v_eng := v_eng + 1; v_sources := v_sources - 'engagement_pct';
    END IF;
    FOREACH v_k IN ARRAY v_keys LOOP
      IF v_extra ? v_k AND NOT (('extra.' || v_k) = ANY (v_typed)) THEN
        v_extra := v_extra - v_k; v_sources := v_sources - ('extra.' || v_k);
        v_fields := array_append(v_fields, 'extra.' || v_k); v_extra_n := v_extra_n + 1;
      END IF;
    END LOOP;
    CONTINUE WHEN cardinality(v_fields) = 0;

    -- Plain UPDATE: no activity row, so these fields never count as typed.
    -- Soft-deleted leads too (their data goes the same way): the guard
    -- trigger is bypassed for this write only, as outreach_erase_lead() does.
    PERFORM set_config('outreach.allow_deleted_write', 'on', true);
    UPDATE outreach_creators
       SET avg_views = CASE WHEN 'avg_views' = ANY (v_fields) THEN NULL ELSE avg_views END,
           engagement_pct = CASE WHEN 'engagement_pct' = ANY (v_fields) THEN NULL ELSE engagement_pct END,
           extra = v_extra,
           field_sources = v_sources
     WHERE lead_id = r.lead_id;
    PERFORM set_config('outreach.allow_deleted_write', 'off', true);
    INSERT INTO outreach_retention_log (run_id, lead_type, lead_id, action, fields, detail)
    VALUES ('derived_cleanup', 'creator', r.lead_id, 'clear', v_fields, jsonb_build_object('reason', 'derived_youtube_metric'));
    v_leads := v_leads + 1;
  END LOOP;
  RAISE NOTICE 'Derived YouTube metrics cleared: % leads, % avg_views, % engagement_pct, % extra fields', v_leads, v_avg, v_eng, v_extra_n;
END $$;

-- What this run (and any earlier run) cleared.
SELECT count(*) AS leads_cleared,
       count(*) FILTER (WHERE 'avg_views' = ANY (fields)) AS avg_views_cleared,
       count(*) FILTER (WHERE 'engagement_pct' = ANY (fields)) AS engagement_cleared,
       coalesce(sum((SELECT count(*) FROM unnest(fields) f WHERE f LIKE 'extra.%')), 0) AS extra_fields_cleared
  FROM outreach_retention_log WHERE run_id = 'derived_cleanup';
