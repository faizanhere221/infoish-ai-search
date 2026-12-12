-- Outreach: field sources, 30-day YouTube rule, metrics view (schema version 17).
-- Run after supabase/outreach_youtube_refresh_migration.sql (schema 16), in
-- the Supabase SQL Editor.
--
-- 1. field_sources JSONB on both lead tables: {"<field>": {"src": "youtube_api", "at": "<time>"}}
--    for every field whose value came from the YouTube API ("extra.<key>"
--    for extra keys). A field with a value and no tag came from the web /
--    browser finder or a person. A field named by an `edited` activity row
--    is "manual" whatever its tag says (outreach_typed_fields()). Only
--    youtube_api fields are ever refreshed or cleared; web and manual
--    fields are kept.
--    "at" = when that field was last fetched from the API. A good refresh
--    moves it only for the fields the refresh re-fetched (creators: name,
--    profile_url, subscribers, country when the API gives one,
--    does_sponsorships re-derived from the refreshed videos; brands: the
--    example video URL and title). sponsor_brands, the brand's why_them /
--    creators / evidence / sponsor_link and the stored scores are never
--    re-fetched, so their "at" never moves.
-- 2. yt_refreshed_at on both lead tables: the last good refresh (or the
--    import, before the first one). Due for a refresh after 14 days; the
--    briefing's "YouTube refresh failing" line after 25 days.
--    yt_fetched_at becomes the OLDEST "at" among the row's youtube_api
--    fields (NULL when none is left).
-- 3. The 30-day rule (replaces "hidden after 30 days"): a youtube_api field
--    whose "at" is 30+ days old is CLEARED (never the lead, never a field a
--    person typed, never a web field). The channel URL and the brand's
--    example video URL are kept: they are what the next good refresh uses
--    to fill the fields again. Existing data gets 30 days from the day this
--    migration runs (outreach_settings.youtube_rules_started_at).
--    The 3-day "not found" rule stays and clears every youtube_api field.
-- 4. outreach_yt_metrics() and the view outreach_creators_v: median views,
--    views-to-subscribers and engagement calculated from the stored raw
--    videos, so the tables sort and filter on them. Nothing is stored.
-- 5. outreach_yt_apply(), outreach_retention(), outreach_typed_fields() and
--    outreach_retention_due_soon() replaced (from
--    outreach_youtube_refresh_migration.sql). Clears (YouTube API fields
--    only) take up to p_max_clear (1,000) per run, oldest first, and never
--    pause; soft and hard deletes keep the strict caps and the pause. A
--    manual run takes soft deletes in steps of 100 instead of pausing.
-- 6. Partners: 12 months without contact = soft delete (restorable 30 days,
--    then deleted), except status active or paused. Briefing warning 30
--    days before (outreach_retention_due_soon().partners).
--
-- Safe to run again: every statement is IF NOT EXISTS / CREATE OR REPLACE /
-- DROP ... IF EXISTS, and the backfill only touches rows with no tags yet.

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 17 $fn$;


-- ── 1. Columns ────────────────────────────────────────────────────────────────
ALTER TABLE outreach_creators ADD COLUMN IF NOT EXISTS field_sources JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE outreach_brands   ADD COLUMN IF NOT EXISTS field_sources JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE outreach_creators ADD COLUMN IF NOT EXISTS yt_refreshed_at TIMESTAMPTZ;
ALTER TABLE outreach_brands   ADD COLUMN IF NOT EXISTS yt_refreshed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS outreach_creators_yt_refreshed_idx ON outreach_creators (yt_refreshed_at) WHERE yt_refreshed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS outreach_brands_yt_refreshed_idx   ON outreach_brands (yt_refreshed_at) WHERE yt_refreshed_at IS NOT NULL;

-- Why the state row's data was cleared: 'not_found' (3 separate days; the
-- refresh stops checking it) or 'stale_30_days' (the refresh keeps trying
-- and fills the fields again).
ALTER TABLE outreach_yt_state ADD COLUMN IF NOT EXISTS cleared_reason VARCHAR(20);
ALTER TABLE outreach_yt_state DROP CONSTRAINT IF EXISTS outreach_yt_state_cleared_reason_check;
ALTER TABLE outreach_yt_state ADD CONSTRAINT outreach_yt_state_cleared_reason_check
  CHECK (cleared_reason IS NULL OR cleared_reason IN ('not_found', 'stale_30_days'));

INSERT INTO outreach_settings (key, value) VALUES ('youtube_rules_started_at', to_jsonb(now()::text))
ON CONFLICT (key) DO NOTHING;


-- ── 2. Source helpers ─────────────────────────────────────────────────────────
-- Replaced (from outreach_youtube_refresh_migration.sql): fields a person
-- typed, now also 'extra.<key>' for each extra key an edit changed (an edit
-- of extra is logged as one 'extra' change with the whole old / new object).
-- Mirrored by leadFieldSources() in src/lib/outreach/youtube-server.ts.
CREATE OR REPLACE FUNCTION outreach_typed_fields(p_lead_type VARCHAR, p_lead_id VARCHAR) RETURNS TEXT[]
LANGUAGE sql STABLE AS $fn$
  SELECT coalesce(array_agg(DISTINCT f), '{}') FROM (
    SELECT k AS f
    FROM outreach_activity a, jsonb_object_keys(a.changes) k
    WHERE a.lead_type = p_lead_type AND a.lead_id = p_lead_id AND a.action = 'edited'
      AND a.undone_at IS NULL AND jsonb_typeof(a.changes) = 'object'
    UNION ALL
    SELECT 'extra.' || e.k
    FROM outreach_activity a,
         jsonb_each(CASE WHEN jsonb_typeof(a.changes->'extra'->'new') = 'object' THEN a.changes->'extra'->'new' ELSE '{}'::jsonb END) e(k, v)
    WHERE a.lead_type = p_lead_type AND a.lead_id = p_lead_id AND a.action = 'edited'
      AND a.undone_at IS NULL AND jsonb_typeof(a.changes) = 'object'
      AND (a.changes->'extra'->'old'->e.k) IS DISTINCT FROM e.v
  ) s
$fn$;

-- Fields the YouTube finder fills from the API, per lead type. Mirrored by
-- YOUTUBE_SOURCE_FIELDS in src/lib/outreach/youtube.ts: change both.
CREATE OR REPLACE FUNCTION outreach_youtube_source_fields(p_lead_type TEXT) RETURNS TEXT[]
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE p_lead_type
    WHEN 'creator' THEN ARRAY['name', 'profile_url', 'country', 'subscribers', 'avg_views', 'engagement_pct',
                              'does_sponsorships', 'sponsor_brands', 'extra.views_to_subs_pct', 'extra.recent_video_titles',
                              'extra.uploads_last_30_days', 'extra.days_since_last_upload', 'extra.avg_views_last10']
    WHEN 'brand' THEN ARRAY['why_them', 'extra.creators', 'extra.creators_count', 'extra.example_video_url',
                            'extra.example_video_title', 'extra.evidence', 'extra.sponsor_link']
    ELSE '{}'::text[] END
$fn$;

-- {field: {src: youtube_api, at}} for each YouTube field the row has a value for.
CREATE OR REPLACE FUNCTION outreach_tag_youtube_fields(p_lead_type TEXT, p_row JSONB, p_at TIMESTAMPTZ) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT coalesce(jsonb_object_agg(f, jsonb_build_object('src', 'youtube_api', 'at', p_at)), '{}'::jsonb)
  FROM unnest(outreach_youtube_source_fields(p_lead_type)) f
  WHERE CASE WHEN f LIKE 'extra.%'
             THEN NULLIF(coalesce(p_row->'extra', '{}'::jsonb)->>substr(f, 7), '') IS NOT NULL
             ELSE NULLIF(p_row->>f, '') IS NOT NULL END
    -- The finder writes the channel's own country (snippet.country) as an
    -- ISO code ("US"); anything else ("Unknown (searched USA)", "Unknown
    -- (via <creator>)") is the search region or a guess: web, not API data.
    AND NOT (p_lead_type = 'creator' AND f = 'country' AND NOT (p_row->>'country' ~ '^[A-Z]{2}$'))
$fn$;

-- The oldest "at" among youtube_api fields (yt_fetched_at), NULL when none.
CREATE OR REPLACE FUNCTION outreach_oldest_source_at(p_sources JSONB) RETURNS TIMESTAMPTZ
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT min((e.v->>'at')::timestamptz)
  FROM jsonb_each(coalesce(p_sources, '{}'::jsonb)) e(k, v)
  WHERE e.v->>'src' = 'youtube_api' AND e.v->>'at' IS NOT NULL
$fn$;

-- The refresh may write a field only when no person typed it and it is
-- either API data already or empty (a web / finder value is never replaced).
CREATE OR REPLACE FUNCTION outreach_yt_can_write(p_sources JSONB, p_typed TEXT[], p_field TEXT, p_current TEXT) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT NOT (p_field = ANY(p_typed))
     AND (coalesce(p_sources, '{}'::jsonb)->p_field->>'src' = 'youtube_api' OR NULLIF(p_current, '') IS NULL)
$fn$;

-- youtube_api fields no person typed. p_cutoff NULL: all of them (the
-- not-found clear); else only those fetched before the cutoff, never the
-- channel URL / example video URL (the 30-day clear).
CREATE OR REPLACE FUNCTION outreach_yt_clear_fields(p_lead_type VARCHAR, p_lead_id VARCHAR, p_sources JSONB,
                                                    p_cutoff TIMESTAMPTZ, p_start TIMESTAMPTZ) RETURNS TEXT[]
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  v_keys  TEXT[];
  v_typed TEXT[];
BEGIN
  SELECT coalesce(array_agg(e.k ORDER BY e.k), '{}') INTO v_keys
  FROM jsonb_each(coalesce(p_sources, '{}'::jsonb)) e(k, v)
  WHERE e.v->>'src' = 'youtube_api'
    AND (p_cutoff IS NULL OR (
      e.k NOT IN ('profile_url', 'extra.example_video_url')
      AND GREATEST(coalesce((e.v->>'at')::timestamptz, '-infinity'::timestamptz), coalesce(p_start, '-infinity'::timestamptz)) < p_cutoff));
  IF cardinality(v_keys) = 0 THEN RETURN v_keys; END IF;
  v_typed := outreach_typed_fields(p_lead_type, p_lead_id);
  RETURN coalesce((SELECT array_agg(k ORDER BY k) FROM unnest(v_keys) k WHERE NOT (k = ANY(v_typed))), '{}');
END;
$fn$;

-- Tag the rows the finder already imported. "at" = the finder's fetch time
-- (yt_fetched_at), or the last good refresh for re-fetched fields. User
-- triggers off so updated_at and the key / guard triggers don't fire.
DO $fn$
BEGIN
  ALTER TABLE outreach_creators DISABLE TRIGGER USER;
  UPDATE outreach_creators c
  SET field_sources = outreach_tag_youtube_fields('creator', to_jsonb(c), coalesce(c.yt_fetched_at, c.created_at)),
      yt_refreshed_at = coalesce((SELECT s.last_ok_at FROM outreach_yt_state s WHERE s.lead_type = 'creator' AND s.lead_id = c.lead_id),
                                 c.yt_fetched_at, c.created_at)
  WHERE c.field_sources = '{}'::jsonb AND outreach_is_youtube_list('creator', c.list);
  ALTER TABLE outreach_creators ENABLE TRIGGER USER;

  ALTER TABLE outreach_brands DISABLE TRIGGER USER;
  UPDATE outreach_brands b
  SET field_sources = outreach_tag_youtube_fields('brand', to_jsonb(b), coalesce(b.yt_fetched_at, b.created_at)),
      yt_refreshed_at = coalesce((SELECT s.last_ok_at FROM outreach_yt_state s WHERE s.lead_type = 'brand' AND s.lead_id = b.lead_id),
                                 b.yt_fetched_at, b.created_at)
  WHERE b.field_sources = '{}'::jsonb AND outreach_is_youtube_list('brand', b.list);
  ALTER TABLE outreach_brands ENABLE TRIGGER USER;
END $fn$;

-- New rows from the finder's lists get their tags on insert. Fires after
-- outreach_*_stamp_youtube (triggers run in name order), so yt_fetched_at
-- is already set.
CREATE OR REPLACE FUNCTION outreach_stamp_youtube_sources() RETURNS TRIGGER
LANGUAGE plpgsql AS $fn$
BEGIN
  IF (NEW.field_sources IS NULL OR NEW.field_sources = '{}'::jsonb) AND outreach_is_youtube_list(TG_ARGV[0], NEW.list) THEN
    NEW.field_sources := outreach_tag_youtube_fields(TG_ARGV[0], to_jsonb(NEW), coalesce(NEW.yt_fetched_at, now()));
    NEW.yt_refreshed_at := coalesce(NEW.yt_refreshed_at, NEW.yt_fetched_at, now());
  END IF;
  NEW.field_sources := coalesce(NEW.field_sources, '{}'::jsonb);
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS outreach_creators_stamp_youtube_sources ON outreach_creators;
CREATE TRIGGER outreach_creators_stamp_youtube_sources BEFORE INSERT ON outreach_creators
  FOR EACH ROW EXECUTE FUNCTION outreach_stamp_youtube_sources('creator');
DROP TRIGGER IF EXISTS outreach_brands_stamp_youtube_sources ON outreach_brands;
CREATE TRIGGER outreach_brands_stamp_youtube_sources BEFORE INSERT ON outreach_brands
  FOR EACH ROW EXECUTE FUNCTION outreach_stamp_youtube_sources('brand');


-- ── 2b. Partners: 12 months without contact ───────────────────────────────────
-- Same rule as leads: a partner with no contact for 12 months is
-- soft-deleted (restorable for 30 days, then deleted for good), except
-- status active or paused (PARTNER_RETENTION_EXEMPT in rules.ts).
-- Last contact = last_contacted_at or a not-undone partner_contacted
-- activity row; never contacted = since it was added.
CREATE OR REPLACE FUNCTION outreach_partner_last_contact(p_partner_id VARCHAR) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE AS $fn$
  SELECT GREATEST(
    (SELECT p.last_contacted_at FROM outreach_partners p WHERE p.partner_id = p_partner_id),
    (SELECT max(a.created_at) FROM outreach_activity a
      WHERE a.lead_type = 'partner' AND a.lead_id = p_partner_id AND a.undone_at IS NULL AND a.action = 'partner_contacted'))
$fn$;

-- Replaced (from outreach_youtube_refresh_migration.sql): partners too.
-- Leads and partners that reach 12 months without contact within p_days
-- (and are not there yet): counts and up to 1,000 ids per type, for the
-- briefing line and the retention_due=1 filters.
CREATE OR REPLACE FUNCTION outreach_retention_due_soon(p_days INTEGER DEFAULT 30) RETURNS JSONB
LANGUAGE sql STABLE AS $fn$
  WITH c AS (
    SELECT lead_id, coalesce(outreach_last_contact('creator', lead_id), created_at) AS last_at
    FROM outreach_creators WHERE deleted_at IS NULL AND status <> 'signed_up'
  ), b AS (
    SELECT lead_id, coalesce(outreach_last_contact('brand', lead_id), created_at) AS last_at
    FROM outreach_brands WHERE deleted_at IS NULL AND status <> 'won'
  ), p AS (
    SELECT partner_id AS lead_id, coalesce(outreach_partner_last_contact(partner_id), created_at) AS last_at
    FROM outreach_partners WHERE deleted_at IS NULL AND status NOT IN ('active', 'paused')
  ), cd AS (
    SELECT lead_id FROM c
    WHERE last_at >= now() - interval '12 months'
      AND last_at <  now() - interval '12 months' + make_interval(days => p_days)
  ), bd AS (
    SELECT lead_id FROM b
    WHERE last_at >= now() - interval '12 months'
      AND last_at <  now() - interval '12 months' + make_interval(days => p_days)
  ), pd AS (
    SELECT lead_id FROM p
    WHERE last_at >= now() - interval '12 months'
      AND last_at <  now() - interval '12 months' + make_interval(days => p_days)
  )
  SELECT jsonb_build_object(
    'days', p_days,
    'creators', jsonb_build_object('count', (SELECT count(*) FROM cd),
                                   'ids', coalesce((SELECT jsonb_agg(lead_id) FROM (SELECT lead_id FROM cd ORDER BY lead_id LIMIT 1000) x), '[]'::jsonb)),
    'brands', jsonb_build_object('count', (SELECT count(*) FROM bd),
                                 'ids', coalesce((SELECT jsonb_agg(lead_id) FROM (SELECT lead_id FROM bd ORDER BY lead_id LIMIT 1000) x), '[]'::jsonb)),
    'partners', jsonb_build_object('count', (SELECT count(*) FROM pd),
                                   'ids', coalesce((SELECT jsonb_agg(lead_id) FROM (SELECT lead_id FROM pd ORDER BY lead_id LIMIT 1000) x), '[]'::jsonb)))
$fn$;


-- ── 3. Metrics from the raw videos (never stored) ─────────────────────────────
-- Mirrors ytMetrics() in src/lib/outreach/youtube.ts: the last 10 long
-- videos (Shorts left out; a video with no duration counts as long), newest
-- first. Change both.
CREATE OR REPLACE FUNCTION outreach_yt_metrics(p_raw JSONB)
RETURNS TABLE (median_views BIGINT, views_to_subs_pct NUMERIC, engagement_pct NUMERIC)
LANGUAGE sql IMMUTABLE AS $fn$
  WITH v AS (
    SELECT CASE WHEN jsonb_typeof(e->'views') = 'number' THEN (e->>'views')::numeric END AS views,
           CASE WHEN jsonb_typeof(e->'likes') = 'number' THEN (e->>'likes')::numeric END AS likes,
           CASE WHEN jsonb_typeof(e->'comments') = 'number' THEN (e->>'comments')::numeric END AS comments
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_raw->'videos') = 'array' THEN p_raw->'videos' ELSE '[]'::jsonb END) e
    WHERE jsonb_typeof(e->'duration_s') = 'null'
       OR (jsonb_typeof(e->'duration_s') = 'number' AND (e->>'duration_s')::numeric >= 181)
    ORDER BY e->>'published_at' DESC NULLS LAST
    LIMIT 10
  ), m AS (
    SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY views) FILTER (WHERE views IS NOT NULL))::numeric AS med,
           sum(views) FILTER (WHERE views > 0 AND (likes IS NOT NULL OR comments IS NOT NULL)) AS ev,
           sum(coalesce(likes, 0) + coalesce(comments, 0)) FILTER (WHERE views > 0 AND (likes IS NOT NULL OR comments IS NOT NULL)) AS ea
    FROM v
  )
  SELECT med::bigint,
         CASE WHEN med IS NOT NULL AND jsonb_typeof(p_raw->'subscribers') = 'number' AND (p_raw->>'subscribers')::numeric > 0
              THEN round(med / (p_raw->>'subscribers')::numeric * 100, 1) END,
         CASE WHEN ev > 0 THEN round(ea / ev * 100, 1) END
  FROM m
$fn$;

-- The creators table as the lead tables read it: every column plus the
-- calculated metrics. yt_avg_views / yt_engagement_pct = a typed (or not yet
-- refreshed) stored value, else the calculated one: what the table shows and
-- sorts on. Recreate this view after adding a column to outreach_creators
-- (c.* is fixed when the view is created).
DROP VIEW IF EXISTS outreach_creators_v;
CREATE VIEW outreach_creators_v WITH (security_invoker = true) AS
SELECT c.*,
       m.median_views AS yt_median_views,
       m.views_to_subs_pct AS yt_views_to_subs_pct,
       coalesce(c.avg_views::numeric, m.median_views::numeric) AS yt_avg_views,
       coalesce(c.engagement_pct::numeric, m.engagement_pct) AS yt_engagement_pct
FROM outreach_creators c
LEFT JOIN outreach_yt_state s ON s.lead_type = 'creator' AND s.lead_id = c.lead_id
LEFT JOIN LATERAL outreach_yt_metrics(s.raw) m ON true;
REVOKE ALL ON outreach_creators_v FROM anon, authenticated;
GRANT SELECT ON public.outreach_creators_v TO service_role;


-- ── 4. Refresh writes (replaced) ──────────────────────────────────────────────
-- p_items as before: [{lead_type, lead_id, result: 'ok' | 'not_found' | 'error',
--   checked_on?, target_id?, error?, raw?, fields?}]
-- fields: creators {name, subscribers, country, does_sponsorships}, brands {example_video_title}.
-- 'ok': writes a field only when outreach_yt_can_write() (no person typed
-- it; API data already or empty), tags it youtube_api with at = now, moves
-- "at" of the channel / video URL, removes the stored scores (they are
-- calculated now), sets yt_refreshed_at = now and clears the "cleared"
-- marks so the 30-day clear's fields fill again. Deleted leads are skipped.
CREATE OR REPLACE FUNCTION outreach_yt_apply(p_run_id VARCHAR, p_items JSONB) RETURNS JSONB
LANGUAGE plpgsql AS $fn$
DECLARE
  c_creator_scores CONSTANT TEXT[] := ARRAY['views_to_subs_pct', 'avg_views_last10', 'uploads_last_30_days',
                                            'days_since_last_upload', 'recent_video_titles'];
  v_item    JSONB;
  v_type    TEXT;
  v_id      TEXT;
  v_result  TEXT;
  v_on      DATE;
  v_lead    JSONB;
  v_fs      JSONB;
  v_new_fs  JSONB;
  v_typed   TEXT[];
  v_f       JSONB;
  v_changed TEXT[];
  v_tag     TEXT[];
  v_removed TEXT[];
  v_days    INTEGER;
  v_ok      INTEGER := 0;
  v_nf      INTEGER := 0;
  v_err     INTEGER := 0;
  v_skip    INTEGER := 0;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN RAISE EXCEPTION 'outreach_bad_items'; END IF;
  IF jsonb_array_length(p_items) > 500 THEN RAISE EXCEPTION 'outreach_too_many'; END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_type := v_item->>'lead_type';
    v_id := v_item->>'lead_id';
    v_result := v_item->>'result';
    v_on := coalesce(NULLIF(v_item->>'checked_on', '')::date, (now() AT TIME ZONE 'Asia/Karachi')::date);
    IF v_type IS NULL OR v_type NOT IN ('creator', 'brand') OR v_id IS NULL
       OR v_result IS NULL OR v_result NOT IN ('ok', 'not_found', 'error') THEN
      RAISE EXCEPTION 'outreach_bad_items';
    END IF;

    v_lead := NULL;
    IF v_type = 'creator' THEN
      SELECT to_jsonb(c) INTO v_lead FROM outreach_creators c WHERE c.lead_id = v_id AND c.deleted_at IS NULL FOR UPDATE;
    ELSE
      SELECT to_jsonb(b) INTO v_lead FROM outreach_brands b WHERE b.lead_id = v_id AND b.deleted_at IS NULL FOR UPDATE;
    END IF;
    IF v_lead IS NULL THEN v_skip := v_skip + 1; CONTINUE; END IF;

    INSERT INTO outreach_yt_state (lead_type, lead_id) VALUES (v_type, v_id) ON CONFLICT DO NOTHING;

    IF v_result = 'error' THEN
      UPDATE outreach_yt_state SET
        last_error = left(coalesce(v_item->>'error', 'error'), 300), last_error_at = now(),
        last_checked_on = v_on, updated_at = now()
      WHERE lead_type = v_type AND lead_id = v_id;
      v_err := v_err + 1;

    ELSIF v_result = 'not_found' THEN
      UPDATE outreach_yt_state SET
        -- Only a later Karachi day counts: the same day twice, or an older
        -- day, adds nothing.
        not_found_days = not_found_days + CASE WHEN last_not_found_on IS NULL OR v_on > last_not_found_on THEN 1 ELSE 0 END,
        last_not_found_on = GREATEST(coalesce(last_not_found_on, v_on), v_on), last_checked_on = v_on, last_error = NULL, updated_at = now(),
        target_id = coalesce(NULLIF(v_item->>'target_id', ''), target_id)
      WHERE lead_type = v_type AND lead_id = v_id
      RETURNING not_found_days INTO v_days;
      INSERT INTO outreach_retention_log (run_id, lead_type, lead_id, action, detail)
      VALUES (p_run_id, v_type, v_id, 'not_found', jsonb_build_object('days', v_days, 'on', v_on));
      v_nf := v_nf + 1;

    ELSE
      v_typed := outreach_typed_fields(v_type, v_id);
      v_f := coalesce(v_item->'fields', '{}'::jsonb);
      v_fs := coalesce(v_lead->'field_sources', '{}'::jsonb);
      v_changed := '{}';
      v_tag := '{}';
      v_removed := '{}';

      IF v_type = 'creator' THEN
        IF NULLIF(v_f->>'name', '') IS NOT NULL AND outreach_yt_can_write(v_fs, v_typed, 'name', v_lead->>'name') THEN
          v_tag := v_tag || 'name'::text;
          IF (v_lead->>'name') IS DISTINCT FROM (v_f->>'name') THEN v_changed := v_changed || 'name'::text; END IF;
        END IF;
        IF jsonb_typeof(v_f->'subscribers') = 'number' AND outreach_yt_can_write(v_fs, v_typed, 'subscribers', v_lead->>'subscribers') THEN
          v_tag := v_tag || 'subscribers'::text;
          IF (v_lead->>'subscribers')::numeric IS DISTINCT FROM round((v_f->>'subscribers')::numeric) THEN v_changed := v_changed || 'subscribers'::text; END IF;
        END IF;
        IF NULLIF(v_f->>'country', '') IS NOT NULL AND outreach_yt_can_write(v_fs, v_typed, 'country', v_lead->>'country') THEN
          v_tag := v_tag || 'country'::text;
          IF (v_lead->>'country') IS DISTINCT FROM (v_f->>'country') THEN v_changed := v_changed || 'country'::text; END IF;
        END IF;
        IF jsonb_typeof(v_f->'does_sponsorships') = 'boolean'
           AND outreach_yt_can_write(v_fs, v_typed, 'does_sponsorships', v_lead->>'does_sponsorships') THEN
          v_tag := v_tag || 'does_sponsorships'::text;
          IF (v_lead->>'does_sponsorships') IS DISTINCT FROM (v_f->>'does_sponsorships') THEN v_changed := v_changed || 'does_sponsorships'::text; END IF;
        END IF;
        IF v_fs->'profile_url'->>'src' = 'youtube_api' AND NOT ('profile_url' = ANY(v_typed)) AND NULLIF(v_lead->>'profile_url', '') IS NOT NULL THEN
          v_tag := v_tag || 'profile_url'::text;
        END IF;
        -- Stored scores: calculated from the raw videos now.
        SELECT coalesce(array_agg(f), '{}') INTO v_removed FROM (
          SELECT 'avg_views' AS f WHERE (v_lead->>'avg_views') IS NOT NULL AND NOT ('avg_views' = ANY(v_typed))
          UNION ALL
          SELECT 'engagement_pct' WHERE (v_lead->>'engagement_pct') IS NOT NULL AND NOT ('engagement_pct' = ANY(v_typed))
          UNION ALL
          SELECT 'extra.' || k FROM unnest(c_creator_scores) k
          WHERE coalesce(v_lead->'extra', '{}'::jsonb) ? k AND NOT (('extra.' || k) = ANY(v_typed))
        ) s;

        v_new_fs := (v_fs - v_removed)
          || coalesce((SELECT jsonb_object_agg(f, jsonb_build_object('src', 'youtube_api', 'at', now())) FROM unnest(v_tag) f), '{}'::jsonb);

        UPDATE outreach_creators SET
          name              = CASE WHEN 'name' = ANY(v_changed) THEN v_f->>'name' ELSE name END,
          subscribers       = CASE WHEN 'subscribers' = ANY(v_changed) THEN round((v_f->>'subscribers')::numeric)::bigint ELSE subscribers END,
          country           = CASE WHEN 'country' = ANY(v_changed) THEN v_f->>'country' ELSE country END,
          does_sponsorships = CASE WHEN 'does_sponsorships' = ANY(v_changed) THEN (v_f->>'does_sponsorships')::boolean ELSE does_sponsorships END,
          avg_views         = CASE WHEN 'avg_views' = ANY(v_removed) THEN NULL ELSE avg_views END,
          engagement_pct    = CASE WHEN 'engagement_pct' = ANY(v_removed) THEN NULL ELSE engagement_pct END,
          extra = coalesce(extra, '{}'::jsonb) - ARRAY(SELECT substr(f, 7) FROM unnest(v_removed) f WHERE f LIKE 'extra.%'),
          field_sources   = v_new_fs,
          yt_fetched_at   = coalesce(outreach_oldest_source_at(v_new_fs), now()),
          yt_refreshed_at = now(),
          yt_cleared_at   = NULL
        WHERE lead_id = v_id;
      ELSE
        IF NULLIF(v_f->>'example_video_title', '') IS NOT NULL
           AND outreach_yt_can_write(v_fs, v_typed, 'extra.example_video_title', v_lead->'extra'->>'example_video_title') THEN
          v_tag := v_tag || 'extra.example_video_title'::text;
          IF (v_lead->'extra'->>'example_video_title') IS DISTINCT FROM (v_f->>'example_video_title') THEN
            v_changed := v_changed || 'extra.example_video_title'::text;
          END IF;
        END IF;
        IF v_fs->'extra.example_video_url'->>'src' = 'youtube_api' AND NOT ('extra.example_video_url' = ANY(v_typed)) THEN
          v_tag := v_tag || 'extra.example_video_url'::text;
        END IF;
        v_new_fs := v_fs
          || coalesce((SELECT jsonb_object_agg(f, jsonb_build_object('src', 'youtube_api', 'at', now())) FROM unnest(v_tag) f), '{}'::jsonb);
        UPDATE outreach_brands SET
          extra = CASE WHEN 'extra.example_video_title' = ANY(v_changed)
                       THEN coalesce(extra, '{}'::jsonb) || jsonb_build_object('example_video_title', v_f->>'example_video_title')
                       ELSE extra END,
          field_sources   = v_new_fs,
          yt_fetched_at   = coalesce(outreach_oldest_source_at(v_new_fs), now()),
          yt_refreshed_at = now(),
          yt_cleared_at   = NULL
        WHERE lead_id = v_id;
      END IF;

      UPDATE outreach_yt_state SET
        target_id = coalesce(NULLIF(v_item->>'target_id', ''), target_id),
        raw = v_item->'raw', last_ok_at = now(), last_checked_on = v_on,
        not_found_days = 0, last_not_found_on = NULL, last_error = NULL, cleared_reason = NULL, updated_at = now()
      WHERE lead_type = v_type AND lead_id = v_id;
      INSERT INTO outreach_retention_log (run_id, lead_type, lead_id, action, fields, detail)
      VALUES (p_run_id, v_type, v_id, 'refresh', v_changed || v_removed,
              jsonb_build_object('refetched', to_jsonb(v_tag)));
      v_ok := v_ok + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('refreshed', v_ok, 'not_found', v_nf, 'errors', v_err, 'skipped', v_skip);
END;
$fn$;


-- ── 5. Retention (replaced) ───────────────────────────────────────────────────
-- Same signature and rules as schema 16, except:
-- a. Clears touch only youtube_api fields no person typed (field_sources +
--    outreach_typed_fields()). Two reasons: 'not_found' (3 separate days:
--    every youtube_api field, the channel URL too) and 'stale_30_days' (the
--    youtube_api fields fetched 30+ days ago, never the channel / video URL;
--    the stored raw videos too when the last good refresh is 30+ days old).
-- b. p_mode 'manual' takes the oldest p_max_clear clears, p_max_delete soft
--    deletes and p_max_delete hard deletes per call and never pauses (the
--    route repeats the call); 'cron' still pauses over any cap and writes
--    nothing.
DROP FUNCTION IF EXISTS outreach_retention(BOOLEAN, VARCHAR, VARCHAR, TEXT[], TIMESTAMPTZ, INTEGER, INTEGER);
CREATE OR REPLACE FUNCTION outreach_retention(
  p_dry_run    BOOLEAN DEFAULT true,
  p_run_id     VARCHAR DEFAULT NULL,
  p_mode       VARCHAR DEFAULT 'cron',
  p_lead_ids   TEXT[] DEFAULT NULL,
  p_now        TIMESTAMPTZ DEFAULT NULL,
  p_max_clear  INTEGER DEFAULT 25,
  p_max_delete INTEGER DEFAULT 100
) RETURNS JSONB
LANGUAGE plpgsql AS $fn$
DECLARE
  v_now            TIMESTAMPTZ;
  v_stale_cutoff   TIMESTAMPTZ;
  v_deleted_cutoff TIMESTAMPTZ;
  v_yt_cutoff      TIMESTAMPTZ;
  v_start          TIMESTAMPTZ;
  v_reasons   TEXT[] := '{}';
  v_paused    BOOLEAN;
  v_n_clear   INTEGER;
  v_n_soft    INTEGER;
  v_n_hard    INTEGER;
  v_result    JSONB;
  v_backlog   JSONB := NULL;
  v_row       RECORD;
  v_old       JSONB;
  v_fields    TEXT[];
  v_ids       TEXT[];
  v_r         JSONB;
  v_new_fs    JSONB;
  v_unlinked  INTEGER := 0;
  v_hashed    INTEGER := 0;
  v_expired   INTEGER := 0;
  v_n         INTEGER;
  v_partners  INTEGER := 0;
  v_contacts  INTEGER := 0;
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('cron', 'manual', 'test') THEN RAISE EXCEPTION 'outreach_bad_action'; END IF;
  IF p_mode = 'test' AND (p_lead_ids IS NULL OR cardinality(p_lead_ids) = 0) THEN RAISE EXCEPTION 'outreach_bad_action'; END IF;
  IF p_mode <> 'test' AND p_lead_ids IS NOT NULL THEN RAISE EXCEPTION 'outreach_bad_action'; END IF;
  IF p_max_clear IS NULL OR p_max_clear < 0 OR p_max_delete IS NULL OR p_max_delete < 0 THEN RAISE EXCEPTION 'outreach_bad_action'; END IF;

  v_now := CASE WHEN p_mode = 'test' THEN coalesce(p_now, now()) ELSE now() END;
  v_stale_cutoff := v_now - interval '12 months';
  v_deleted_cutoff := v_now - interval '30 days';
  v_yt_cutoff := v_now - interval '30 days';
  -- Data already in the CRM gets 30 days from the start of these rules
  -- (test runs on outreach-check leads ignore it).
  v_start := CASE WHEN p_mode = 'test' THEN '-infinity'::timestamptz ELSE
    coalesce((SELECT (value #>> '{}')::timestamptz FROM outreach_settings WHERE key = 'youtube_rules_started_at'), '-infinity'::timestamptz) END;

  -- One run at a time.
  PERFORM pg_advisory_xact_lock(hashtext('outreach_retention'));
  DROP TABLE IF EXISTS _ret_c, _ret_b, _ret_clear_all, _ret_clear, _ret_soft_all, _ret_soft, _ret_hard_all, _ret_hard, _ret_keys_before;

  CREATE TEMP TABLE _ret_c ON COMMIT DROP AS
  SELECT c.lead_id, c.status, c.list, c.created_at, c.deleted_at, c.deleted_by, c.field_sources,
         outreach_last_contact('creator', c.lead_id) AS last_contact,
         EXISTS (SELECT 1 FROM outreach_creator_db d WHERE d.lead_id = c.lead_id) AS in_db,
         EXISTS (SELECT 1 FROM outreach_partner_creators pc WHERE pc.lead_id = c.lead_id) AS partner_linked,
         coalesce(s.not_found_days, 0) AS not_found_days, s.cleared_reason,
         (s.raw IS NOT NULL AND GREATEST(coalesce(s.last_ok_at, '-infinity'::timestamptz), v_start) < v_yt_cutoff) AS raw_stale
  FROM outreach_creators c
  LEFT JOIN outreach_yt_state s ON s.lead_type = 'creator' AND s.lead_id = c.lead_id
  WHERE p_lead_ids IS NULL OR c.lead_id = ANY(p_lead_ids);

  CREATE TEMP TABLE _ret_b ON COMMIT DROP AS
  SELECT b.lead_id, b.status, b.list, b.created_at, b.deleted_at, b.deleted_by, b.field_sources,
         outreach_last_contact('brand', b.lead_id) AS last_contact,
         EXISTS (SELECT 1 FROM outreach_brand_db d WHERE d.lead_id = b.lead_id) AS in_db,
         false AS partner_linked,
         coalesce(s.not_found_days, 0) AS not_found_days, s.cleared_reason,
         (s.raw IS NOT NULL AND GREATEST(coalesce(s.last_ok_at, '-infinity'::timestamptz), v_start) < v_yt_cutoff) AS raw_stale
  FROM outreach_brands b
  LEFT JOIN outreach_yt_state s ON s.lead_type = 'brand' AND s.lead_id = b.lead_id
  WHERE p_lead_ids IS NULL OR b.lead_id = ANY(p_lead_ids);

  -- a. YouTube clears. Not found on 3+ separate days (once), else fields
  --    fetched 30+ days ago.
  CREATE TEMP TABLE _ret_clear_all ON COMMIT DROP AS
  SELECT x.lead_type, x.lead_id, x.last_contact, x.reason, x.fields, x.raw_stale,
         outreach_oldest_source_at(x.field_sources) AS since FROM (
    SELECT 'creator'::text AS lead_type, lead_id, last_contact, raw_stale, field_sources,
           CASE WHEN not_found_days >= 3 AND cleared_reason IS DISTINCT FROM 'not_found' THEN 'not_found' ELSE 'stale_30_days' END AS reason,
           CASE WHEN not_found_days >= 3 AND cleared_reason IS DISTINCT FROM 'not_found'
                THEN outreach_yt_clear_fields('creator', lead_id, field_sources, NULL, NULL)
                ELSE outreach_yt_clear_fields('creator', lead_id, field_sources, v_yt_cutoff, v_start) END AS fields
    FROM _ret_c WHERE deleted_at IS NULL
    UNION ALL
    SELECT 'brand', lead_id, last_contact, raw_stale, field_sources,
           CASE WHEN not_found_days >= 3 AND cleared_reason IS DISTINCT FROM 'not_found' THEN 'not_found' ELSE 'stale_30_days' END,
           CASE WHEN not_found_days >= 3 AND cleared_reason IS DISTINCT FROM 'not_found'
                THEN outreach_yt_clear_fields('brand', lead_id, field_sources, NULL, NULL)
                ELSE outreach_yt_clear_fields('brand', lead_id, field_sources, v_yt_cutoff, v_start) END
    FROM _ret_b WHERE deleted_at IS NULL
  ) x
  WHERE x.reason = 'not_found' OR cardinality(x.fields) > 0 OR x.raw_stale;

  -- Clears empty YouTube API fields only (they fill again on the next good
  -- refresh), so they never pause: up to p_max_clear per run, oldest first,
  -- so nothing waits past 30 days because of a cap.
  CREATE TEMP TABLE _ret_clear ON COMMIT DROP AS
  SELECT * FROM _ret_clear_all
  ORDER BY (reason = 'not_found') DESC, since ASC NULLS FIRST, lead_type, lead_id
  LIMIT p_max_clear;

  -- b. 12 months without contact: soft delete (leads, and partners that are
  --    not active or paused).
  CREATE TEMP TABLE _ret_soft_all ON COMMIT DROP AS
  SELECT 'creator'::text AS lead_type, lead_id, coalesce(last_contact, created_at) AS since FROM _ret_c
  WHERE deleted_at IS NULL AND status <> 'signed_up' AND coalesce(last_contact, created_at) < v_stale_cutoff
  UNION ALL
  SELECT 'brand', lead_id, coalesce(last_contact, created_at) FROM _ret_b
  WHERE deleted_at IS NULL AND status <> 'won' AND coalesce(last_contact, created_at) < v_stale_cutoff
  UNION ALL
  SELECT 'partner', p.partner_id, coalesce(outreach_partner_last_contact(p.partner_id), p.created_at)
  FROM outreach_partners p
  WHERE p.deleted_at IS NULL AND p.status NOT IN ('active', 'paused')
    AND (p_lead_ids IS NULL OR p.partner_id = ANY(p_lead_ids))
    AND coalesce(outreach_partner_last_contact(p.partner_id), p.created_at) < v_stale_cutoff;

  CREATE TEMP TABLE _ret_soft ON COMMIT DROP AS
  SELECT * FROM _ret_soft_all ORDER BY since, lead_id
  LIMIT CASE WHEN p_mode = 'manual' THEN p_max_delete ELSE NULL END;

  -- c. Hard delete: soft-deleted 30+ days. Leads with a Database entry or a
  --    partner link are kept (they hold manual data) and counted.
  CREATE TEMP TABLE _ret_hard_all ON COMMIT DROP AS
  SELECT 'creator'::text AS lead_type, lead_id AS id, NULL::varchar AS brand_id, deleted_at, last_contact,
         (in_db OR partner_linked) AS protected
  FROM _ret_c WHERE deleted_at < v_deleted_cutoff
  UNION ALL
  SELECT 'brand', lead_id, NULL, deleted_at, last_contact, in_db FROM _ret_b WHERE deleted_at < v_deleted_cutoff
  UNION ALL
  -- Contacts removed 30+ days ago (of brands not being deleted themselves).
  SELECT 'contact', x.id, x.lead_id, x.deleted_at,
         GREATEST(x.date_contacted::timestamptz, x.followed_up_date::timestamptz, x.replied_at,
                  (SELECT max(a.created_at) FROM outreach_activity a WHERE a.lead_type = 'brand' AND a.contact_id = x.id
                     AND a.undone_at IS NULL AND a.action IN ('contacted', 'followed_up', 'replied', 'not_interested', 'opted_out', 'bounced'))),
         false
  FROM outreach_brand_contacts x JOIN _ret_b b ON b.lead_id = x.lead_id
  WHERE x.deleted_at < v_deleted_cutoff AND (b.deleted_at IS NULL OR b.deleted_at >= v_deleted_cutoff)
  UNION ALL
  -- Partners soft-deleted 30+ days ago (by a super admin or the 12-month rule).
  SELECT 'partner', p.partner_id, NULL, p.deleted_at, outreach_partner_last_contact(p.partner_id), false
  FROM outreach_partners p
  WHERE (p_lead_ids IS NULL OR p.partner_id = ANY(p_lead_ids)) AND p.deleted_at < v_deleted_cutoff;

  CREATE TEMP TABLE _ret_hard ON COMMIT DROP AS
  SELECT * FROM _ret_hard_all WHERE NOT protected
  ORDER BY deleted_at, id
  LIMIT CASE WHEN p_mode = 'manual' THEN p_max_delete ELSE NULL END;

  SELECT count(*) INTO v_n_clear FROM _ret_clear_all;
  SELECT count(*) INTO v_n_soft FROM _ret_soft_all;
  SELECT count(*) INTO v_n_hard FROM _ret_hard_all WHERE NOT protected;

  IF p_mode <> 'manual' THEN
    IF v_n_soft > p_max_delete THEN
      v_reasons := v_reasons || format('%s soft deletes at 12 months (limit %s)', v_n_soft, p_max_delete);
    END IF;
    IF v_n_hard > p_max_delete THEN
      v_reasons := v_reasons || format('%s hard deletes (limit %s)', v_n_hard, p_max_delete);
    END IF;
  END IF;
  v_paused := cardinality(v_reasons) > 0;

  v_result := jsonb_build_object(
    'dry_run', p_dry_run,
    'mode', p_mode,
    'paused', v_paused,
    'pause_reasons', to_jsonb(v_reasons),
    'caps', jsonb_build_object('clear', p_max_clear, 'delete', p_max_delete),
    'cleared', jsonb_build_object(
      'creators', (SELECT count(*) FROM _ret_clear WHERE lead_type = 'creator'),
      'brands',   (SELECT count(*) FROM _ret_clear WHERE lead_type = 'brand'),
      'not_found', (SELECT count(*) FROM _ret_clear WHERE reason = 'not_found'),
      'stale_30_days', (SELECT count(*) FROM _ret_clear WHERE reason = 'stale_30_days')),
    'clear_total', v_n_clear,
    'clear_remaining', v_n_clear - (SELECT count(*) FROM _ret_clear),
    'soft_deleted', jsonb_build_object(
      'creators', (SELECT count(*) FROM _ret_soft WHERE lead_type = 'creator'),
      'brands',   (SELECT count(*) FROM _ret_soft WHERE lead_type = 'brand'),
      'partners', (SELECT count(*) FROM _ret_soft WHERE lead_type = 'partner')),
    'soft_delete_total', v_n_soft,
    'soft_delete_remaining', v_n_soft - (SELECT count(*) FROM _ret_soft),
    'hard_deleted', jsonb_build_object(
      'creators', (SELECT count(*) FROM _ret_hard WHERE lead_type = 'creator'),
      'brands',   (SELECT count(*) FROM _ret_hard WHERE lead_type = 'brand'),
      'contacts', (SELECT count(*) FROM _ret_hard WHERE lead_type = 'contact'),
      'partners', (SELECT count(*) FROM _ret_hard WHERE lead_type = 'partner')),
    'hard_delete_total', v_n_hard,
    'hard_delete_remaining', v_n_hard - (SELECT count(*) FROM _ret_hard),
    'kept_needs_review', jsonb_build_object(
      'creators_in_database', (SELECT count(*) FROM _ret_c WHERE deleted_at < v_deleted_cutoff AND in_db),
      'creators_partner_linked', (SELECT count(*) FROM _ret_c WHERE deleted_at < v_deleted_cutoff AND partner_linked AND NOT in_db),
      'brands_in_database', (SELECT count(*) FROM _ret_b WHERE deleted_at < v_deleted_cutoff AND in_db)),
    'key_hashes_expired', (SELECT count(*) FROM outreach_key_hashes h WHERE h.expires_at <= now()),
    'dnc_entries_kept', (SELECT count(*) FROM outreach_dnc));

  IF p_dry_run THEN
    -- What the backlogs are made of, for the one-time review.
    SELECT jsonb_build_object(
      'creators', jsonb_build_object(
        'total', count(*) FILTER (WHERE h.lead_type = 'creator'),
        'never_contacted', count(*) FILTER (WHERE h.lead_type = 'creator' AND h.last_contact IS NULL),
        'deleted_from', min(h.deleted_at) FILTER (WHERE h.lead_type = 'creator'),
        'deleted_to', max(h.deleted_at) FILTER (WHERE h.lead_type = 'creator')),
      'brands', jsonb_build_object(
        'total', count(*) FILTER (WHERE h.lead_type = 'brand'),
        'never_contacted', count(*) FILTER (WHERE h.lead_type = 'brand' AND h.last_contact IS NULL),
        'deleted_from', min(h.deleted_at) FILTER (WHERE h.lead_type = 'brand'),
        'deleted_to', max(h.deleted_at) FILTER (WHERE h.lead_type = 'brand')),
      'contacts', count(*) FILTER (WHERE h.lead_type = 'contact'),
      'partners', count(*) FILTER (WHERE h.lead_type = 'partner'),
      'creators_by_list', coalesce((SELECT jsonb_object_agg(coalesce(l, 'none'), n) FROM (
          SELECT c.list AS l, count(*) AS n FROM _ret_hard_all x JOIN _ret_c c ON c.lead_id = x.id
          WHERE x.lead_type = 'creator' AND NOT x.protected GROUP BY c.list) s), '{}'::jsonb),
      'creators_by_status', coalesce((SELECT jsonb_object_agg(st, n) FROM (
          SELECT c.status AS st, count(*) AS n FROM _ret_hard_all x JOIN _ret_c c ON c.lead_id = x.id
          WHERE x.lead_type = 'creator' AND NOT x.protected GROUP BY c.status) s), '{}'::jsonb),
      'brands_by_list', coalesce((SELECT jsonb_object_agg(coalesce(l, 'none'), n) FROM (
          SELECT b.list AS l, count(*) AS n FROM _ret_hard_all x JOIN _ret_b b ON b.lead_id = x.id
          WHERE x.lead_type = 'brand' AND NOT x.protected GROUP BY b.list) s), '{}'::jsonb),
      'deleted_by', coalesce((SELECT jsonb_object_agg(coalesce(u, 'retention'), n) FROM (
          SELECT coalesce(c.deleted_by, b.deleted_by) AS u, count(*) AS n FROM _ret_hard_all x
          LEFT JOIN _ret_c c ON x.lead_type = 'creator' AND c.lead_id = x.id
          LEFT JOIN _ret_b b ON x.lead_type = 'brand' AND b.lead_id = x.id
          WHERE x.lead_type IN ('creator', 'brand') AND NOT x.protected
          GROUP BY 1) s), '{}'::jsonb),
      -- Clears: per reason and type, and how many leads lose each field.
      'clears', jsonb_build_object(
        'by_reason', coalesce((SELECT jsonb_object_agg(reason || ':' || lead_type, n) FROM (
            SELECT reason, lead_type, count(*) AS n FROM _ret_clear_all GROUP BY 1, 2) s), '{}'::jsonb),
        'fields', coalesce((SELECT jsonb_object_agg(lead_type || ':' || f, n) FROM (
            SELECT a.lead_type, f, count(*) AS n FROM _ret_clear_all a, unnest(a.fields) f GROUP BY 1, 2) s), '{}'::jsonb),
        'raw_videos', (SELECT count(*) FROM _ret_clear_all WHERE raw_stale)))
    INTO v_backlog
    FROM _ret_hard_all h WHERE NOT h.protected;
    RETURN v_result || jsonb_build_object('backlog', v_backlog);
  END IF;

  IF v_paused THEN
    RETURN v_result;
  END IF;

  -- This transaction only: lets the job touch soft-deleted leads.
  PERFORM set_config('outreach.allow_deleted_write', 'on', true);

  -- a. Clear YouTube API fields no person typed. A channel URL the clear
  --    removes from a contacted lead is fingerprinted.
  CREATE TEMP TABLE _ret_keys_before ON COMMIT DROP AS
  SELECT k.key_type, k.key_value FROM outreach_keys k
  WHERE k.lead_type = 'creator' AND k.contact_id IS NULL
    AND k.lead_id IN (SELECT lead_id FROM _ret_clear WHERE lead_type = 'creator' AND last_contact IS NOT NULL
                        AND 'profile_url' = ANY(fields));

  FOR v_row IN SELECT * FROM _ret_clear LOOP
    v_fields := v_row.fields;
    IF v_row.lead_type = 'creator' THEN
      SELECT to_jsonb(c) INTO v_old FROM outreach_creators c WHERE c.lead_id = v_row.lead_id FOR UPDATE;
      v_new_fs := coalesce(v_old->'field_sources', '{}'::jsonb) - v_fields;
      UPDATE outreach_creators c SET
        name              = CASE WHEN 'name' = ANY(v_fields) THEN NULL ELSE c.name END,
        profile_url       = CASE WHEN 'profile_url' = ANY(v_fields) THEN NULL ELSE c.profile_url END,
        country           = CASE WHEN 'country' = ANY(v_fields) THEN NULL ELSE c.country END,
        subscribers       = CASE WHEN 'subscribers' = ANY(v_fields) THEN NULL ELSE c.subscribers END,
        avg_views         = CASE WHEN 'avg_views' = ANY(v_fields) THEN NULL ELSE c.avg_views END,
        engagement_pct    = CASE WHEN 'engagement_pct' = ANY(v_fields) THEN NULL ELSE c.engagement_pct END,
        does_sponsorships = CASE WHEN 'does_sponsorships' = ANY(v_fields) THEN NULL ELSE c.does_sponsorships END,
        sponsor_brands    = CASE WHEN 'sponsor_brands' = ANY(v_fields) THEN NULL ELSE c.sponsor_brands END,
        extra = coalesce(c.extra, '{}'::jsonb) - ARRAY(SELECT substr(f, 7) FROM unnest(v_fields) f WHERE f LIKE 'extra.%'),
        field_sources = v_new_fs,
        yt_fetched_at = outreach_oldest_source_at(v_new_fs),
        yt_cleared_at = now()
      WHERE c.lead_id = v_row.lead_id;
    ELSE
      SELECT to_jsonb(b) INTO v_old FROM outreach_brands b WHERE b.lead_id = v_row.lead_id FOR UPDATE;
      v_new_fs := coalesce(v_old->'field_sources', '{}'::jsonb) - v_fields;
      UPDATE outreach_brands b SET
        why_them = CASE WHEN 'why_them' = ANY(v_fields) THEN NULL ELSE b.why_them END,
        extra = coalesce(b.extra, '{}'::jsonb) - ARRAY(SELECT substr(f, 7) FROM unnest(v_fields) f WHERE f LIKE 'extra.%'),
        field_sources = v_new_fs,
        yt_fetched_at = outreach_oldest_source_at(v_new_fs),
        yt_cleared_at = now()
      WHERE b.lead_id = v_row.lead_id;
    END IF;
    -- Edit history keeps who changed what, not the API value it replaced.
    IF cardinality(v_fields) > 0 THEN
      UPDATE outreach_activity a SET changes = (
        SELECT jsonb_object_agg(e.k, CASE
          WHEN e.k = ANY(v_fields) AND jsonb_typeof(e.v) = 'object' THEN e.v - 'old'
          WHEN e.k = 'extra' AND jsonb_typeof(e.v->'old') = 'object'
            THEN jsonb_set(e.v, '{old}', (e.v->'old') - ARRAY(SELECT substr(f, 7) FROM unnest(v_fields) f WHERE f LIKE 'extra.%'))
          ELSE e.v END)
        FROM jsonb_each(a.changes) e(k, v))
      WHERE a.lead_type = v_row.lead_type AND a.lead_id = v_row.lead_id AND a.action = 'edited'
        AND jsonb_typeof(a.changes) = 'object';
    END IF;
    INSERT INTO outreach_yt_state (lead_type, lead_id) VALUES (v_row.lead_type, v_row.lead_id) ON CONFLICT DO NOTHING;
    UPDATE outreach_yt_state SET
      raw = CASE WHEN v_row.reason = 'not_found' OR v_row.raw_stale THEN NULL ELSE raw END,
      cleared_reason = v_row.reason, updated_at = now()
    WHERE lead_type = v_row.lead_type AND lead_id = v_row.lead_id;
    INSERT INTO outreach_retention_log (run_id, lead_type, lead_id, action, fields, detail)
    VALUES (p_run_id, v_row.lead_type, v_row.lead_id, 'clear', v_fields,
            jsonb_build_object('reason', v_row.reason, 'raw_videos', v_row.reason = 'not_found' OR v_row.raw_stale));
  END LOOP;

  v_hashed := v_hashed + outreach_remember_key_hashes((
    SELECT jsonb_agg(jsonb_build_object('key_type', b.key_type, 'key_value', b.key_value, 'lead_type', 'creator'))
    FROM _ret_keys_before b
    WHERE NOT EXISTS (SELECT 1 FROM outreach_keys k WHERE k.key_type = b.key_type AND k.key_value = b.key_value)));

  -- b. Soft delete at 12 months: restorable for 30 days from the Deleted view.
  FOR v_row IN SELECT * FROM _ret_soft LOOP
    IF v_row.lead_type = 'creator' THEN
      UPDATE outreach_creators SET deleted_at = now(), deleted_by = NULL WHERE lead_id = v_row.lead_id AND deleted_at IS NULL;
    ELSIF v_row.lead_type = 'brand' THEN
      UPDATE outreach_brands SET deleted_at = now(), deleted_by = NULL WHERE lead_id = v_row.lead_id AND deleted_at IS NULL;
    ELSE
      UPDATE outreach_partners SET deleted_at = now(), deleted_by = NULL WHERE partner_id = v_row.lead_id AND deleted_at IS NULL;
    END IF;
    INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, changes)
    VALUES (v_row.lead_type, v_row.lead_id, NULL,
            CASE WHEN v_row.lead_type = 'partner' THEN 'partner_deleted' ELSE 'deleted' END,
            jsonb_build_object('rule', 'retention_12_months'));
    INSERT INTO outreach_retention_log (run_id, lead_type, lead_id, action, fields, detail)
    VALUES (p_run_id, v_row.lead_type, v_row.lead_id, 'soft_delete', ARRAY['deleted_at'],
            jsonb_build_object('reason', 'no_contact_12_months', 'since', v_row.since));
  END LOOP;

  -- c. Hard delete. Logged first (the log keeps the lead id after the row goes).
  INSERT INTO outreach_retention_log (run_id, lead_type, lead_id, action, detail)
  SELECT p_run_id, h.lead_type, h.id, 'delete',
         jsonb_build_object('reason', 'soft_deleted_30_days', 'deleted_at', h.deleted_at, 'brand_id', h.brand_id)
  FROM _ret_hard h;

  -- Removed contacts: fingerprint the ones we contacted, unlink activity, delete.
  v_hashed := v_hashed + outreach_remember_key_hashes((
    SELECT jsonb_agg(jsonb_build_object('key_type', k.key_type, 'key_value', k.key_value, 'lead_type', 'brand'))
    FROM outreach_keys k JOIN _ret_hard h ON h.lead_type = 'contact' AND h.id = k.contact_id
    WHERE h.last_contact IS NOT NULL));
  UPDATE outreach_activity SET contact_id = NULL, changes = NULL, prev_state = NULL, subject = NULL
  WHERE lead_type = 'brand' AND contact_id IN (SELECT id FROM _ret_hard WHERE lead_type = 'contact');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_unlinked := v_unlinked + v_n;
  DELETE FROM outreach_keys WHERE contact_id IN (SELECT id FROM _ret_hard WHERE lead_type = 'contact');
  DELETE FROM outreach_brand_contacts WHERE id IN (SELECT id FROM _ret_hard WHERE lead_type = 'contact');
  GET DIAGNOSTICS v_contacts = ROW_COUNT;

  SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM _ret_hard WHERE lead_type = 'creator';
  v_hashed := v_hashed + outreach_remember_key_hashes(outreach_fingerprint_keys('creator', v_ids));
  v_r := outreach_purge_leads('creator', v_ids, 'retention', false);
  v_unlinked := v_unlinked + (v_r->>'activity_unlinked')::int;

  SELECT coalesce(array_agg(id), '{}') INTO v_ids FROM _ret_hard WHERE lead_type = 'brand';
  v_hashed := v_hashed + outreach_remember_key_hashes(outreach_fingerprint_keys('brand', v_ids));
  v_r := outreach_purge_leads('brand', v_ids, 'retention', false);
  v_unlinked := v_unlinked + (v_r->>'activity_unlinked')::int;

  v_hashed := v_hashed + outreach_remember_key_hashes((
    SELECT jsonb_agg(jsonb_build_object('key_type', k.key_type, 'key_value', k.key_value, 'lead_type', 'partner'))
    FROM outreach_keys k JOIN _ret_hard h ON h.lead_type = 'partner' AND h.id = k.lead_id
    WHERE k.lead_type = 'partner' AND h.last_contact IS NOT NULL));
  DELETE FROM outreach_activity WHERE lead_type = 'partner' AND lead_id IN (SELECT id FROM _ret_hard WHERE lead_type = 'partner');
  DELETE FROM outreach_partners WHERE partner_id IN (SELECT id FROM _ret_hard WHERE lead_type = 'partner');
  GET DIAGNOSTICS v_partners = ROW_COUNT;

  -- Every fingerprint goes 12 months after removal (whole-table runs only).
  IF p_lead_ids IS NULL THEN
    DELETE FROM outreach_key_hashes h WHERE h.expires_at <= now();
    GET DIAGNOSTICS v_expired = ROW_COUNT;
  END IF;

  PERFORM set_config('outreach.allow_deleted_write', 'off', true);
  RETURN v_result || jsonb_build_object('activity_unlinked', v_unlinked, 'key_hashes_written', v_hashed,
                                        'key_hashes_expired', v_expired, 'contacts_deleted', v_contacts,
                                        'partners_deleted', v_partners);
END;
$fn$;


-- ── 6. Function grants (service_role only) ────────────────────────────────────
REVOKE ALL ON FUNCTION outreach_typed_fields(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_partner_last_contact(VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_retention_due_soon(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_youtube_source_fields(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_tag_youtube_fields(TEXT, JSONB, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_oldest_source_at(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_yt_can_write(JSONB, TEXT[], TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_yt_clear_fields(VARCHAR, VARCHAR, JSONB, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_stamp_youtube_sources() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_yt_metrics(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_yt_apply(VARCHAR, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_retention(BOOLEAN, VARCHAR, VARCHAR, TEXT[], TIMESTAMPTZ, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_schema_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_typed_fields(VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_partner_last_contact(VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_retention_due_soon(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_youtube_source_fields(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_tag_youtube_fields(TEXT, JSONB, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_oldest_source_at(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_yt_can_write(JSONB, TEXT[], TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_yt_clear_fields(VARCHAR, VARCHAR, JSONB, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_yt_metrics(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_yt_apply(VARCHAR, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_retention(BOOLEAN, VARCHAR, VARCHAR, TEXT[], TIMESTAMPTZ, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_schema_version() TO service_role;
