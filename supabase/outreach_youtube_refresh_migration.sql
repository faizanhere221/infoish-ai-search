-- Outreach: YouTube refresh and retention safety rules (schema version 16).
-- Run after supabase/outreach_rate_formats_migration.sql, in the Supabase SQL Editor.
--
-- 1. outreach_yt_state: one row per lead the daily refresh checks. Raw API
--    values only (channel title, country, subscribers, total views, video
--    count, recent videos with title / views / likes / comments / publish
--    date / duration; for brands the example video). No computed scores:
--    median views, views-to-subscribers and engagement are calculated when
--    read (src/lib/outreach/youtube.ts).
--    not_found_days counts separate Karachi days the API answered "not
--    found / private" for that exact channel or video. A good answer resets
--    it. API errors never touch it.
-- 2. outreach_retention_log: one row per refresh, not-found check, clear,
--    soft delete and hard delete, with the lead id and the field names
--    changed. No values, so no personal data.
-- 3. outreach_retention_runs: one row per run (cron, manual, dry, test) with
--    its counts, quota used, pause reasons and before / after counts.
-- 4. outreach_yt_apply(): writes one refresh batch. Only YouTube fields no
--    person typed; stored scores (avg_views, engagement_pct and the computed
--    extra keys) are removed, not rewritten.
-- 5. outreach_retention(): replaced. The new rules:
--    a. YouTube fields are cleared ONLY after 3 separate not-found days.
--       Email, socials, notes, status, tags, owner, lists, Creator / Client
--       Database, rates, partners and brand contacts are never changed.
--       Nothing is deleted whole any more.
--    b. 12 months without contact: the lead is SOFT-deleted (restorable for
--       30 days). Creators signed_up and brands won are exempt. Partners
--       and single brand contacts are no longer touched by this rule.
--    c. Hard delete only for rows soft-deleted 30+ days ago (leads, removed
--       contacts, deleted partners). A lead with a Creator / Client Database
--       entry or a partner link is kept and counted (needs review).
--    d. Caps per run: at most p_max_clear clears and p_max_delete soft
--       deletes and p_max_delete hard deletes. Over a cap the cron run
--       writes NOTHING and reports paused. A manual run takes the oldest
--       p_max_delete hard deletes per call (the route repeats the call).
-- 6. outreach_last_contact() and outreach_retention_due_soon() for the
--    briefing line "N leads reach 12 months without contact in 30 days".

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 16 $$;


-- ── 1. Tables ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS outreach_yt_state (
  lead_type         VARCHAR(10) NOT NULL CHECK (lead_type IN ('creator', 'brand')),
  lead_id           VARCHAR(255) NOT NULL,
  target_id         VARCHAR(64),   -- YouTube channel id (creators) or video id (brands)
  raw               JSONB,         -- raw API values only
  last_ok_at        TIMESTAMPTZ,
  last_checked_on   DATE,          -- Karachi day of the last check, any result
  not_found_days    INTEGER NOT NULL DEFAULT 0,
  last_not_found_on DATE,
  last_error        TEXT,
  last_error_at     TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (lead_type, lead_id)
);
CREATE INDEX IF NOT EXISTS outreach_yt_state_not_found_idx ON outreach_yt_state (lead_type, not_found_days) WHERE not_found_days > 0;
ALTER TABLE outreach_yt_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_yt_state FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outreach_yt_state TO service_role;

CREATE TABLE IF NOT EXISTS outreach_retention_log (
  id         BIGSERIAL PRIMARY KEY,
  run_id     VARCHAR(64),
  lead_type  VARCHAR(10) NOT NULL CHECK (lead_type IN ('creator', 'brand', 'contact', 'partner')),
  lead_id    VARCHAR(255) NOT NULL,  -- C-0001 / B-0001 / contact id / P-0001
  action     VARCHAR(20) NOT NULL CHECK (action IN ('refresh', 'not_found', 'clear', 'soft_delete', 'delete')),
  fields     TEXT[] NOT NULL DEFAULT '{}',
  detail     JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outreach_retention_log_lead_idx ON outreach_retention_log (lead_type, lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS outreach_retention_log_run_idx ON outreach_retention_log (run_id);
ALTER TABLE outreach_retention_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_retention_log FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outreach_retention_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE outreach_retention_log_id_seq TO service_role;

CREATE TABLE IF NOT EXISTS outreach_retention_runs (
  id            VARCHAR(64) PRIMARY KEY,
  trigger       VARCHAR(10) NOT NULL CHECK (trigger IN ('cron', 'manual', 'dry', 'test')),
  mode          VARCHAR(10) NOT NULL CHECK (mode IN ('counting', 'live')),
  paused        BOOLEAN NOT NULL DEFAULT false,
  pause_reasons TEXT[] NOT NULL DEFAULT '{}',
  counts        JSONB,
  youtube       JSONB,
  before_counts JSONB,
  after_counts  JSONB,
  error         TEXT,
  started_by    VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS outreach_retention_runs_started_idx ON outreach_retention_runs (started_at DESC);
ALTER TABLE outreach_retention_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_retention_runs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outreach_retention_runs TO service_role;

-- A lead deleted by any path (retention, purge, erase) takes its refresh
-- state with it.
CREATE OR REPLACE FUNCTION outreach_yt_state_cleanup() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM outreach_yt_state WHERE lead_type = TG_ARGV[0] AND lead_id = OLD.lead_id;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS outreach_creators_yt_state_cleanup ON outreach_creators;
CREATE TRIGGER outreach_creators_yt_state_cleanup AFTER DELETE ON outreach_creators
  FOR EACH ROW EXECUTE FUNCTION outreach_yt_state_cleanup('creator');
DROP TRIGGER IF EXISTS outreach_brands_yt_state_cleanup ON outreach_brands;
CREATE TRIGGER outreach_brands_yt_state_cleanup AFTER DELETE ON outreach_brands
  FOR EACH ROW EXECUTE FUNCTION outreach_yt_state_cleanup('brand');


-- ── 2. Helpers ────────────────────────────────────────────────────────────────
-- Fields a person typed: named by a not-undone `edited` activity row.
CREATE OR REPLACE FUNCTION outreach_typed_fields(p_lead_type VARCHAR, p_lead_id VARCHAR) RETURNS TEXT[]
LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(DISTINCT k), '{}')
  FROM outreach_activity a, jsonb_object_keys(a.changes) k
  WHERE a.lead_type = p_lead_type AND a.lead_id = p_lead_id AND a.action = 'edited'
    AND a.undone_at IS NULL AND jsonb_typeof(a.changes) = 'object'
$$;

-- Last time we contacted the lead (or a brand's contact) or they answered.
-- NULL = never.
CREATE OR REPLACE FUNCTION outreach_last_contact(p_lead_type VARCHAR, p_lead_id VARCHAR) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE AS $$
  SELECT GREATEST(
    (SELECT GREATEST(c.date_contacted::timestamptz, c.followed_up_date::timestamptz, c.replied_at)
       FROM outreach_creators c WHERE p_lead_type = 'creator' AND c.lead_id = p_lead_id),
    (SELECT GREATEST(b.date_contacted::timestamptz, b.followed_up_date::timestamptz, b.replied_at)
       FROM outreach_brands b WHERE p_lead_type = 'brand' AND b.lead_id = p_lead_id),
    (SELECT max(GREATEST(x.date_contacted::timestamptz, x.followed_up_date::timestamptz, x.replied_at))
       FROM outreach_brand_contacts x WHERE p_lead_type = 'brand' AND x.lead_id = p_lead_id),
    (SELECT max(a.created_at) FROM outreach_activity a
      WHERE a.lead_type = p_lead_type AND a.lead_id = p_lead_id AND a.undone_at IS NULL
        AND a.action IN ('contacted', 'followed_up', 'replied', 'call_booked', 'won',
                         'signed_up', 'not_interested', 'opted_out', 'bounced')))
$$;

-- Leads that reach 12 months without contact within p_days (and are not
-- there yet): counts and up to 1,000 ids per type, for the briefing line
-- and the retention_due=1 table filter.
CREATE OR REPLACE FUNCTION outreach_retention_due_soon(p_days INTEGER DEFAULT 30) RETURNS JSONB
LANGUAGE sql STABLE AS $$
  WITH c AS (
    SELECT lead_id, coalesce(outreach_last_contact('creator', lead_id), created_at) AS last_at
    FROM outreach_creators WHERE deleted_at IS NULL AND status <> 'signed_up'
  ), b AS (
    SELECT lead_id, coalesce(outreach_last_contact('brand', lead_id), created_at) AS last_at
    FROM outreach_brands WHERE deleted_at IS NULL AND status <> 'won'
  ), cd AS (
    SELECT lead_id FROM c
    WHERE last_at >= now() - interval '12 months'
      AND last_at <  now() - interval '12 months' + make_interval(days => p_days)
  ), bd AS (
    SELECT lead_id FROM b
    WHERE last_at >= now() - interval '12 months'
      AND last_at <  now() - interval '12 months' + make_interval(days => p_days)
  )
  SELECT jsonb_build_object(
    'days', p_days,
    'creators', jsonb_build_object('count', (SELECT count(*) FROM cd),
                                   'ids', coalesce((SELECT jsonb_agg(lead_id) FROM (SELECT lead_id FROM cd ORDER BY lead_id LIMIT 1000) x), '[]'::jsonb)),
    'brands', jsonb_build_object('count', (SELECT count(*) FROM bd),
                                 'ids', coalesce((SELECT jsonb_agg(lead_id) FROM (SELECT lead_id FROM bd ORDER BY lead_id LIMIT 1000) x), '[]'::jsonb)))
$$;


-- ── 3. Refresh writes ─────────────────────────────────────────────────────────
-- p_items: [{lead_type, lead_id, result: 'ok' | 'not_found' | 'error',
--   checked_on?: 'YYYY-MM-DD' (Karachi day; default today), target_id?,
--   error?: text, raw?: {...},
--   fields?: creators {name, subscribers, country}, brands {example_video_title}}]
-- 'error' (quota, key, network, timeout) only notes the error: no counter,
-- no field. 'not_found' adds one per separate day. 'ok' resets the counter,
-- stores raw, writes the fields no person typed, removes stored scores,
-- and moves yt_fetched_at to now. Deleted and cleared leads are skipped.
CREATE OR REPLACE FUNCTION outreach_yt_apply(p_run_id VARCHAR, p_items JSONB) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  c_creator_scores CONSTANT TEXT[] := ARRAY['views_to_subs_pct', 'avg_views_last10', 'uploads_last_30_days',
                                            'days_since_last_upload', 'recent_video_titles'];
  v_item    JSONB;
  v_type    TEXT;
  v_id      TEXT;
  v_result  TEXT;
  v_on      DATE;
  v_lead    JSONB;
  v_typed   TEXT[];
  v_f       JSONB;
  v_changed TEXT[];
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
      SELECT to_jsonb(c) INTO v_lead FROM outreach_creators c
      WHERE c.lead_id = v_id AND c.deleted_at IS NULL AND c.yt_cleared_at IS NULL FOR UPDATE;
    ELSE
      SELECT to_jsonb(b) INTO v_lead FROM outreach_brands b
      WHERE b.lead_id = v_id AND b.deleted_at IS NULL AND b.yt_cleared_at IS NULL FOR UPDATE;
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
      IF v_type = 'creator' THEN
        SELECT coalesce(array_agg(f), '{}') INTO v_changed FROM (
          SELECT 'name' AS f WHERE v_f ? 'name' AND NULLIF(v_f->>'name', '') IS NOT NULL AND NOT ('name' = ANY(v_typed))
            AND (v_lead->>'name') IS DISTINCT FROM (v_f->>'name')
          UNION ALL
          SELECT 'subscribers' WHERE v_f ? 'subscribers' AND jsonb_typeof(v_f->'subscribers') = 'number'
            AND NOT ('subscribers' = ANY(v_typed))
            AND (v_lead->>'subscribers')::numeric IS DISTINCT FROM (v_f->>'subscribers')::numeric
          UNION ALL
          -- Country is filled when empty, never replaced (the API gives a
          -- code; a value already there was picked by the finder or a person).
          SELECT 'country' WHERE NULLIF(v_f->>'country', '') IS NOT NULL AND NULLIF(v_lead->>'country', '') IS NULL
            AND NOT ('country' = ANY(v_typed))
          UNION ALL
          SELECT 'avg_views' WHERE (v_lead->>'avg_views') IS NOT NULL AND NOT ('avg_views' = ANY(v_typed))
          UNION ALL
          SELECT 'engagement_pct' WHERE (v_lead->>'engagement_pct') IS NOT NULL AND NOT ('engagement_pct' = ANY(v_typed))
          UNION ALL
          SELECT 'extra.' || k FROM unnest(c_creator_scores) k
          WHERE coalesce(v_lead->'extra', '{}'::jsonb) ? k AND NOT (('extra.' || k) = ANY(v_typed))
        ) s;

        UPDATE outreach_creators SET
          name           = CASE WHEN 'name' = ANY(v_changed) THEN v_f->>'name' ELSE name END,
          subscribers    = CASE WHEN 'subscribers' = ANY(v_changed) THEN round((v_f->>'subscribers')::numeric)::bigint ELSE subscribers END,
          country        = CASE WHEN 'country' = ANY(v_changed) THEN v_f->>'country' ELSE country END,
          avg_views      = CASE WHEN 'avg_views' = ANY(v_changed) THEN NULL ELSE avg_views END,
          engagement_pct = CASE WHEN 'engagement_pct' = ANY(v_changed) THEN NULL ELSE engagement_pct END,
          extra = coalesce(extra, '{}'::jsonb) - ARRAY(SELECT substr(f, 7) FROM unnest(v_changed) f WHERE f LIKE 'extra.%'),
          yt_fetched_at  = now()
        WHERE lead_id = v_id;
      ELSE
        SELECT coalesce(array_agg(f), '{}') INTO v_changed FROM (
          SELECT 'extra.example_video_title' AS f
          WHERE NULLIF(v_f->>'example_video_title', '') IS NOT NULL
            AND NOT ('extra.example_video_title' = ANY(v_typed))
            AND (v_lead->'extra'->>'example_video_title') IS DISTINCT FROM (v_f->>'example_video_title')
        ) s;
        UPDATE outreach_brands SET
          extra = CASE WHEN 'extra.example_video_title' = ANY(v_changed)
                       THEN coalesce(extra, '{}'::jsonb) || jsonb_build_object('example_video_title', v_f->>'example_video_title')
                       ELSE extra END,
          yt_fetched_at = now()
        WHERE lead_id = v_id;
      END IF;

      UPDATE outreach_yt_state SET
        target_id = coalesce(NULLIF(v_item->>'target_id', ''), target_id),
        raw = v_item->'raw', last_ok_at = now(), last_checked_on = v_on,
        not_found_days = 0, last_not_found_on = NULL, last_error = NULL, updated_at = now()
      WHERE lead_type = v_type AND lead_id = v_id;
      INSERT INTO outreach_retention_log (run_id, lead_type, lead_id, action, fields)
      VALUES (p_run_id, v_type, v_id, 'refresh', v_changed || ARRAY['yt_fetched_at']);
      v_ok := v_ok + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('refreshed', v_ok, 'not_found', v_nf, 'errors', v_err, 'skipped', v_skip);
END;
$$;


-- ── 4. Retention ──────────────────────────────────────────────────────────────
-- Replaced (from outreach_partners_migration.sql). See the header for the
-- rules. p_mode: 'cron' (over any cap: paused, nothing written), 'manual'
-- (hard deletes: the oldest p_max_delete; clears and soft deletes still
-- pause), 'test' (p_lead_ids required, p_now honoured; the route allows it
-- only on leads with source 'outreach-check'). Defaults keep an old caller
-- (p_dry_run only) working as a cron dry run.
DROP FUNCTION IF EXISTS outreach_retention(BOOLEAN);
CREATE OR REPLACE FUNCTION outreach_retention(
  p_dry_run    BOOLEAN DEFAULT true,
  p_run_id     VARCHAR DEFAULT NULL,
  p_mode       VARCHAR DEFAULT 'cron',
  p_lead_ids   TEXT[] DEFAULT NULL,
  p_now        TIMESTAMPTZ DEFAULT NULL,
  p_max_clear  INTEGER DEFAULT 25,
  p_max_delete INTEGER DEFAULT 100
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_now            TIMESTAMPTZ;
  v_stale_cutoff   TIMESTAMPTZ;
  v_deleted_cutoff TIMESTAMPTZ;
  c_creator_clear  CONSTANT TEXT[] := ARRAY['name', 'profile_url', 'country', 'subscribers', 'avg_views',
                                            'engagement_pct', 'does_sponsorships', 'sponsor_brands'];
  c_creator_extra  CONSTANT TEXT[] := ARRAY['views_to_subs_pct', 'recent_video_titles', 'uploads_last_30_days',
                                            'days_since_last_upload', 'avg_views_last10', 'fetched_at'];
  c_brand_extra    CONSTANT TEXT[] := ARRAY['creators', 'creators_count', 'example_video_url', 'example_video_title',
                                            'evidence', 'sponsor_link', 'first_seen', 'fetched_at'];
  v_reasons   TEXT[] := '{}';
  v_paused    BOOLEAN;
  v_n_clear   INTEGER;
  v_n_soft    INTEGER;
  v_n_hard    INTEGER;
  v_result    JSONB;
  v_backlog   JSONB := NULL;
  v_row       RECORD;
  v_old       JSONB;
  v_typed     TEXT[];
  v_fields    TEXT[];
  v_ids       TEXT[];
  v_r         JSONB;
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

  -- One run at a time.
  PERFORM pg_advisory_xact_lock(hashtext('outreach_retention'));
  DROP TABLE IF EXISTS _ret_c, _ret_b, _ret_clear, _ret_soft, _ret_hard_all, _ret_hard, _ret_keys_before;

  CREATE TEMP TABLE _ret_c ON COMMIT DROP AS
  SELECT c.lead_id, c.status, c.list, c.created_at, c.deleted_at, c.deleted_by, c.yt_cleared_at,
         outreach_last_contact('creator', c.lead_id) AS last_contact,
         EXISTS (SELECT 1 FROM outreach_creator_db d WHERE d.lead_id = c.lead_id) AS in_db,
         EXISTS (SELECT 1 FROM outreach_partner_creators pc WHERE pc.lead_id = c.lead_id) AS partner_linked,
         coalesce(s.not_found_days, 0) AS not_found_days
  FROM outreach_creators c
  LEFT JOIN outreach_yt_state s ON s.lead_type = 'creator' AND s.lead_id = c.lead_id
  WHERE p_lead_ids IS NULL OR c.lead_id = ANY(p_lead_ids);

  CREATE TEMP TABLE _ret_b ON COMMIT DROP AS
  SELECT b.lead_id, b.status, b.list, b.created_at, b.deleted_at, b.deleted_by, b.yt_cleared_at,
         outreach_last_contact('brand', b.lead_id) AS last_contact,
         EXISTS (SELECT 1 FROM outreach_brand_db d WHERE d.lead_id = b.lead_id) AS in_db,
         false AS partner_linked,
         coalesce(s.not_found_days, 0) AS not_found_days
  FROM outreach_brands b
  LEFT JOIN outreach_yt_state s ON s.lead_type = 'brand' AND s.lead_id = b.lead_id
  WHERE p_lead_ids IS NULL OR b.lead_id = ANY(p_lead_ids);

  -- a. YouTube clear: 3+ separate not-found days.
  CREATE TEMP TABLE _ret_clear ON COMMIT DROP AS
  SELECT 'creator'::text AS lead_type, lead_id, last_contact FROM _ret_c
  WHERE deleted_at IS NULL AND yt_cleared_at IS NULL AND not_found_days >= 3
  UNION ALL
  SELECT 'brand', lead_id, last_contact FROM _ret_b
  WHERE deleted_at IS NULL AND yt_cleared_at IS NULL AND not_found_days >= 3;

  -- b. 12 months without contact: soft delete.
  CREATE TEMP TABLE _ret_soft ON COMMIT DROP AS
  SELECT 'creator'::text AS lead_type, lead_id, coalesce(last_contact, created_at) AS since FROM _ret_c
  WHERE deleted_at IS NULL AND status <> 'signed_up' AND coalesce(last_contact, created_at) < v_stale_cutoff
  UNION ALL
  SELECT 'brand', lead_id, coalesce(last_contact, created_at) FROM _ret_b
  WHERE deleted_at IS NULL AND status <> 'won' AND coalesce(last_contact, created_at) < v_stale_cutoff;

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
  -- Partners a super admin deleted 30+ days ago (whole-table runs only).
  SELECT 'partner', p.partner_id, NULL, p.deleted_at, p.last_contacted_at, false
  FROM outreach_partners p
  WHERE p_lead_ids IS NULL AND p.deleted_at < v_deleted_cutoff;

  CREATE TEMP TABLE _ret_hard ON COMMIT DROP AS
  SELECT * FROM _ret_hard_all WHERE NOT protected
  ORDER BY deleted_at, id
  LIMIT CASE WHEN p_mode = 'manual' THEN p_max_delete ELSE NULL END;

  SELECT count(*) INTO v_n_clear FROM _ret_clear;
  SELECT count(*) INTO v_n_soft FROM _ret_soft;
  SELECT count(*) INTO v_n_hard FROM _ret_hard_all WHERE NOT protected;

  IF v_n_clear > p_max_clear THEN
    v_reasons := v_reasons || format('%s YouTube clears (limit %s)', v_n_clear, p_max_clear);
  END IF;
  IF v_n_soft > p_max_delete THEN
    v_reasons := v_reasons || format('%s soft deletes at 12 months (limit %s)', v_n_soft, p_max_delete);
  END IF;
  IF v_n_hard > p_max_delete AND p_mode <> 'manual' THEN
    v_reasons := v_reasons || format('%s hard deletes (limit %s)', v_n_hard, p_max_delete);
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
      'brands',   (SELECT count(*) FROM _ret_clear WHERE lead_type = 'brand')),
    'soft_deleted', jsonb_build_object(
      'creators', (SELECT count(*) FROM _ret_soft WHERE lead_type = 'creator'),
      'brands',   (SELECT count(*) FROM _ret_soft WHERE lead_type = 'brand')),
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
    -- What the hard-delete backlog is made of, for the one-time review.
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
          GROUP BY 1) s), '{}'::jsonb))
    INTO v_backlog
    FROM _ret_hard_all h WHERE NOT h.protected;
    RETURN v_result || jsonb_build_object('backlog', v_backlog);
  END IF;

  IF v_paused THEN
    RETURN v_result;
  END IF;

  -- This transaction only: lets the job touch soft-deleted leads.
  PERFORM set_config('outreach.allow_deleted_write', 'on', true);

  -- a. Clear YouTube fields (never email, socials, notes, status, tags,
  --    owner, lists or anything a person typed). Keys the clear removes from
  --    a contacted lead (its channel URL) are fingerprinted.
  CREATE TEMP TABLE _ret_keys_before ON COMMIT DROP AS
  SELECT k.key_type, k.key_value FROM outreach_keys k
  WHERE k.lead_type = 'creator' AND k.contact_id IS NULL
    AND k.lead_id IN (SELECT lead_id FROM _ret_clear WHERE lead_type = 'creator' AND last_contact IS NOT NULL);

  FOR v_row IN SELECT * FROM _ret_clear LOOP
    v_typed := outreach_typed_fields(v_row.lead_type, v_row.lead_id);
    IF v_row.lead_type = 'creator' THEN
      SELECT to_jsonb(c) INTO v_old FROM outreach_creators c WHERE c.lead_id = v_row.lead_id FOR UPDATE;
      SELECT coalesce(array_agg(f), '{}') INTO v_fields FROM (
        SELECT f FROM unnest(c_creator_clear) f WHERE v_old->>f IS NOT NULL AND NOT (f = ANY(v_typed))
        UNION ALL
        SELECT 'extra.' || k FROM unnest(c_creator_extra) k
        WHERE coalesce(v_old->'extra', '{}'::jsonb) ? k AND NOT (('extra.' || k) = ANY(v_typed))) s;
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
        yt_fetched_at = NULL,
        yt_cleared_at = now()
      WHERE c.lead_id = v_row.lead_id;
    ELSE
      SELECT to_jsonb(b) INTO v_old FROM outreach_brands b WHERE b.lead_id = v_row.lead_id FOR UPDATE;
      SELECT coalesce(array_agg(f), '{}') INTO v_fields FROM (
        SELECT 'why_them' AS f WHERE v_old->>'why_them' IS NOT NULL AND NOT ('why_them' = ANY(v_typed))
        UNION ALL
        SELECT 'extra.' || k FROM unnest(c_brand_extra) k
        WHERE coalesce(v_old->'extra', '{}'::jsonb) ? k AND NOT (('extra.' || k) = ANY(v_typed))) s;
      UPDATE outreach_brands b SET
        why_them = CASE WHEN 'why_them' = ANY(v_fields) THEN NULL ELSE b.why_them END,
        extra = coalesce(b.extra, '{}'::jsonb) - ARRAY(SELECT substr(f, 7) FROM unnest(v_fields) f WHERE f LIKE 'extra.%'),
        yt_fetched_at = NULL,
        yt_cleared_at = now()
      WHERE b.lead_id = v_row.lead_id;
    END IF;
    -- Edit history keeps who changed what, not the API value it replaced.
    UPDATE outreach_activity a SET changes = (
      SELECT jsonb_object_agg(e.k, CASE WHEN e.k = ANY(c_creator_clear || ARRAY['why_them']) AND jsonb_typeof(e.v) = 'object'
                                        THEN e.v - 'old' ELSE e.v END)
      FROM jsonb_each(a.changes) e(k, v))
    WHERE a.lead_type = v_row.lead_type AND a.lead_id = v_row.lead_id AND a.action = 'edited'
      AND jsonb_typeof(a.changes) = 'object';
    UPDATE outreach_yt_state SET raw = NULL, updated_at = now()
    WHERE lead_type = v_row.lead_type AND lead_id = v_row.lead_id;
    INSERT INTO outreach_retention_log (run_id, lead_type, lead_id, action, fields, detail)
    VALUES (p_run_id, v_row.lead_type, v_row.lead_id, 'clear', v_fields, jsonb_build_object('reason', 'not_found_3_days'));
  END LOOP;

  v_hashed := v_hashed + outreach_remember_key_hashes((
    SELECT jsonb_agg(jsonb_build_object('key_type', b.key_type, 'key_value', b.key_value, 'lead_type', 'creator'))
    FROM _ret_keys_before b
    WHERE NOT EXISTS (SELECT 1 FROM outreach_keys k WHERE k.key_type = b.key_type AND k.key_value = b.key_value)));

  -- b. Soft delete at 12 months: restorable for 30 days from the Deleted view.
  FOR v_row IN SELECT * FROM _ret_soft LOOP
    IF v_row.lead_type = 'creator' THEN
      UPDATE outreach_creators SET deleted_at = now(), deleted_by = NULL WHERE lead_id = v_row.lead_id AND deleted_at IS NULL;
    ELSE
      UPDATE outreach_brands SET deleted_at = now(), deleted_by = NULL WHERE lead_id = v_row.lead_id AND deleted_at IS NULL;
    END IF;
    INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, changes)
    VALUES (v_row.lead_type, v_row.lead_id, NULL, 'deleted', jsonb_build_object('rule', 'retention_12_months'));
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
$$;


-- ── 5. Function grants (service_role only) ────────────────────────────────────
REVOKE ALL ON FUNCTION outreach_yt_state_cleanup() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_typed_fields(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_last_contact(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_retention_due_soon(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_yt_apply(VARCHAR, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_retention(BOOLEAN, VARCHAR, VARCHAR, TEXT[], TIMESTAMPTZ, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_schema_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_typed_fields(VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_last_contact(VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_retention_due_soon(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_yt_apply(VARCHAR, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_retention(BOOLEAN, VARCHAR, VARCHAR, TEXT[], TIMESTAMPTZ, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_schema_version() TO service_role;
