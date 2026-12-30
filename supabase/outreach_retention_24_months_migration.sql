-- Outreach: retention at 24 months without contact (schema stays 29).
--
-- Run after outreach_sending_migration.sql (schema 29).
--
-- The Privacy Policy now says outreach records are kept for up to 24 months
-- after the last contact. Replaces, copied from their latest versions:
--   outreach_retention()          (outreach_retention_backlog_migration.sql)
--   outreach_retention_due_soon() (outreach_field_sources_migration.sql)
-- Only change: 12 months -> 24 months for the soft delete of leads and
-- partners without contact (and the 30-day warning before it). Everything
-- else is unchanged: hard delete 30 days after the soft delete, the caps,
-- the pause rule, YouTube clears, Active / Paused partners exempt.
-- outreach_dnc is never touched, so do-not-contact entries stay for good.
--
-- Safe to run again: CREATE OR REPLACE.

-- ── 1. Retention (replaced) ───────────────────────────────────────────────────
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
  v_stale_cutoff := v_now - interval '24 months';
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

  -- b. 24 months without contact: soft delete (leads, and partners that are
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

  -- Oldest first, up to p_max_delete per call in every mode (schema 20): the
  -- rest waits for the next run. A backlog over the cap never pauses.
  CREATE TEMP TABLE _ret_hard ON COMMIT DROP AS
  SELECT * FROM _ret_hard_all WHERE NOT protected
  ORDER BY deleted_at, id
  LIMIT p_max_delete;

  SELECT count(*) INTO v_n_clear FROM _ret_clear_all;
  SELECT count(*) INTO v_n_soft FROM _ret_soft_all;
  SELECT count(*) INTO v_n_hard FROM _ret_hard_all WHERE NOT protected;

  -- Only 12-month soft deletes over the cap pause (cron and test runs). A
  -- pause holds back the soft deletes alone: YouTube clears and hard deletes
  -- of rows soft-deleted 30+ days ago still run (schema 20).
  IF p_mode <> 'manual' THEN
    IF v_n_soft > p_max_delete THEN
      v_reasons := v_reasons || format('%s soft deletes at 24 months (limit %s)', v_n_soft, p_max_delete);
    END IF;
  END IF;
  v_paused := cardinality(v_reasons) > 0;
  IF v_paused THEN
    DELETE FROM _ret_soft;
  END IF;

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

  -- b. Soft delete at 24 months: restorable for 30 days from the Deleted view.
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
            jsonb_build_object('rule', 'retention_24_months'));
    INSERT INTO outreach_retention_log (run_id, lead_type, lead_id, action, fields, detail)
    VALUES (p_run_id, v_row.lead_type, v_row.lead_id, 'soft_delete', ARRAY['deleted_at'],
            jsonb_build_object('reason', 'no_contact_24_months', 'since', v_row.since));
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

-- ── 2. Leads and partners reaching 24 months without contact (replaced) ──────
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
    WHERE last_at >= now() - interval '24 months'
      AND last_at <  now() - interval '24 months' + make_interval(days => p_days)
  ), bd AS (
    SELECT lead_id FROM b
    WHERE last_at >= now() - interval '24 months'
      AND last_at <  now() - interval '24 months' + make_interval(days => p_days)
  ), pd AS (
    SELECT lead_id FROM p
    WHERE last_at >= now() - interval '24 months'
      AND last_at <  now() - interval '24 months' + make_interval(days => p_days)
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

-- ── 3. Function grants (service_role only) ────────────────────────────────────
REVOKE ALL ON FUNCTION
  outreach_retention(BOOLEAN, VARCHAR, VARCHAR, TEXT[], TIMESTAMPTZ, INTEGER, INTEGER),
  outreach_retention_due_soon(INTEGER)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  outreach_retention(BOOLEAN, VARCHAR, VARCHAR, TEXT[], TIMESTAMPTZ, INTEGER, INTEGER),
  outreach_retention_due_soon(INTEGER)
TO service_role;
