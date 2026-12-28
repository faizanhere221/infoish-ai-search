-- Block creators from campaigns. Schema version 24 (features.creatorBlock).
-- Run after outreach_vetting_migration.sql (schema 23); it stops when that one
-- has not run.
--
-- A block is separate from do-not-contact: the creator can still write to us,
-- opt out and bounce, and those are still recorded. A blocked creator is left
-- out of shortlists (dialog, shortlist approvals on add and on approve), the
-- Creator Database list and "Find matching creators" (unless an admin asks
-- for blocked creators), the claim pool, Today's follow-ups and Agent 5's
-- replies / Database updates / partner links. Marking one contacted or
-- followed up is refused.
--
--   creator_blocks: one row per block. lead_id references the creator lead
--     ON DELETE SET NULL, and profile_url_norm keeps the channel key, so the
--     block outlives a hard delete (retention, erase) and a re-import of the
--     same channel comes back blocked (outreach_creator_blocked() matches by
--     lead id or channel key). Unblocking keeps the row (unblocked_at / _by /
--     unblock_note), so the history stays. One active block per lead and per
--     channel key.
--   outreach_creator_block() / outreach_creator_unblock(): admins only (the
--     route checks the role); the routes log each with logAdminAction. Not in
--     outreach_activity: a block is not an outreach action and must never
--     become the "latest action" undo looks at.
--   outreach_claim_leads(), outreach_db_creator_search(): copied from their
--     latest versions (outreach_claim_migration.sql,
--     outreach_country_codes_migration.sql); only the block conditions added.
-- Idempotent.

DO $$
BEGIN
  IF outreach_schema_version() < 23 THEN
    RAISE EXCEPTION 'Run supabase/outreach_vetting_migration.sql first (schema 23), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 24 $fn$;

CREATE TABLE IF NOT EXISTS creator_blocks (
  id               VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  lead_id          VARCHAR(255) REFERENCES outreach_creators(lead_id) ON DELETE SET NULL,
  profile_url_norm TEXT, -- the channel key, as outreach_norm_url() makes it
  reason           VARCHAR(30) NOT NULL CHECK (reason IN ('paid_engagement', 'not_real_presenter', 'other')),
  note             TEXT CHECK (char_length(note) <= 1000),
  blocked_on       DATE NOT NULL,
  blocked_by       VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  unblocked_at     TIMESTAMPTZ,
  unblocked_by     VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  unblock_note     TEXT CHECK (char_length(unblock_note) <= 1000),
  -- A lead with no channel URL that is hard-deleted leaves a row with neither
  -- link: it matches nothing and stays as history.
  CHECK (reason <> 'other' OR char_length(btrim(coalesce(note, ''))) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS creator_blocks_active_lead_idx ON creator_blocks (lead_id)
  WHERE unblocked_at IS NULL AND lead_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS creator_blocks_active_url_idx ON creator_blocks (profile_url_norm)
  WHERE unblocked_at IS NULL AND profile_url_norm IS NOT NULL;
CREATE INDEX IF NOT EXISTS creator_blocks_lead_idx ON creator_blocks (lead_id, created_at DESC);

ALTER TABLE creator_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON creator_blocks FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.creator_blocks TO service_role;

-- True while an active block matches the lead id or its channel key.
CREATE OR REPLACE FUNCTION outreach_creator_blocked(p_lead_id VARCHAR, p_url_norm TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM creator_blocks b
    WHERE b.unblocked_at IS NULL
      AND (b.lead_id = p_lead_id OR (p_url_norm IS NOT NULL AND b.profile_url_norm = p_url_norm)))
$fn$;

-- Blocks one creator lead. blocked_on can't be in the future (Karachi day).
-- An active block for the lead or its channel answers outreach_already_blocked.
CREATE OR REPLACE FUNCTION outreach_creator_block(
  p_lead_id VARCHAR, p_user_id VARCHAR, p_reason VARCHAR, p_note TEXT, p_blocked_on DATE
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_lead outreach_creators%ROWTYPE;
  v_row creator_blocks%ROWTYPE;
BEGIN
  SELECT * INTO v_lead FROM outreach_creators WHERE lead_id = p_lead_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_lead_id; END IF;
  IF p_blocked_on IS NULL OR p_blocked_on > (now() AT TIME ZONE 'Asia/Karachi')::date THEN
    RAISE EXCEPTION 'outreach_block_bad_date' USING DETAIL = coalesce(p_blocked_on::text, '');
  END IF;
  IF p_reason = 'other' AND char_length(btrim(coalesce(p_note, ''))) = 0 THEN
    RAISE EXCEPTION 'outreach_block_note_required';
  END IF;
  -- One block at a time per lead: concurrent blocks wait here.
  PERFORM pg_advisory_xact_lock(hashtext('outreach_block:' || p_lead_id));
  IF outreach_creator_blocked(p_lead_id, v_lead.profile_url_norm) THEN
    RAISE EXCEPTION 'outreach_already_blocked' USING DETAIL = p_lead_id;
  END IF;
  INSERT INTO creator_blocks (lead_id, profile_url_norm, reason, note, blocked_on, blocked_by)
  VALUES (p_lead_id, v_lead.profile_url_norm, p_reason, nullif(btrim(coalesce(p_note, '')), ''), p_blocked_on, p_user_id)
  RETURNING * INTO v_row;
  RETURN to_jsonb(v_row);
END;
$$;

-- Ends every active block matching the lead or its channel key (one,
-- normally). Nothing active answers outreach_not_blocked.
CREATE OR REPLACE FUNCTION outreach_creator_unblock(p_lead_id VARCHAR, p_user_id VARCHAR, p_note TEXT) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_url TEXT;
  v_ids TEXT[];
BEGIN
  SELECT profile_url_norm INTO v_url FROM outreach_creators WHERE lead_id = p_lead_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_lead_id; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('outreach_block:' || p_lead_id));
  WITH u AS (
    UPDATE creator_blocks b
       SET unblocked_at = now(), unblocked_by = p_user_id, unblock_note = nullif(btrim(coalesce(p_note, '')), '')
     WHERE b.unblocked_at IS NULL AND (b.lead_id = p_lead_id OR (v_url IS NOT NULL AND b.profile_url_norm = v_url))
    RETURNING b.id
  ) SELECT array_agg(id) INTO v_ids FROM u;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'outreach_not_blocked' USING DETAIL = p_lead_id; END IF;
  RETURN jsonb_build_object('unblocked', cardinality(v_ids), 'ids', to_jsonb(v_ids));
END;
$$;

-- Copied from outreach_claim_migration.sql; only the blocked-creator condition added.
CREATE OR REPLACE FUNCTION outreach_claim_leads(
  p_lead_type VARCHAR, p_user_id VARCHAR, p_count INTEGER, p_list VARCHAR DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_table TEXT;
  v_cap   INTEGER;
  v_used  INTEGER;
  v_take  INTEGER;
  v_ids   TEXT[] := '{}';
  r       RECORD;
BEGIN
  IF p_lead_type NOT IN ('creator', 'brand') THEN RAISE EXCEPTION 'outreach_bad_action'; END IF;
  IF p_count IS NULL OR p_count < 1 OR p_count > 25 THEN RAISE EXCEPTION 'outreach_claim_too_many'; END IF;
  IF NOT EXISTS (SELECT 1 FROM outreach_team WHERE user_id = p_user_id AND is_active) THEN
    RAISE EXCEPTION 'outreach_bad_owner';
  END IF;

  -- One claim at a time per member, for the cap.
  PERFORM pg_advisory_xact_lock(hashtext('outreach_claim:' || p_user_id));

  v_cap := outreach_claim_daily_cap();
  v_used := outreach_claimed_today(p_user_id);
  v_take := least(p_count, v_cap - v_used);
  IF v_take <= 0 THEN
    RAISE EXCEPTION 'outreach_claim_cap' USING DETAIL = v_used || '/' || v_cap;
  END IF;

  v_table := CASE p_lead_type WHEN 'creator' THEN 'outreach_creators' ELSE 'outreach_brands' END;
  PERFORM set_config('outreach.assigning', 'on', true);

  -- Blocked creators never go out from the pool (creator_blocks).
  FOR r IN EXECUTE format(
    'SELECT lead_id FROM %I
     WHERE owner_user_id IS NULL AND deleted_at IS NULL
       AND status IN (''found'', ''contacted'', ''followed_up'', ''replied'', ''call_booked'')
       AND ($1 IS NULL OR list = $1)
       %s
     ORDER BY created_at, lead_id
     LIMIT $2
     FOR UPDATE SKIP LOCKED', v_table,
     CASE WHEN p_lead_type = 'creator' THEN 'AND NOT outreach_creator_blocked(lead_id, profile_url_norm)' ELSE '' END)
    USING p_list, v_take
  LOOP
    EXECUTE format(
      'UPDATE %I SET owner_user_id = $1, assigned_at = now(), assigned_by = $1 WHERE lead_id = $2', v_table)
      USING p_user_id, r.lead_id;

    INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, changes)
    VALUES (p_lead_type, r.lead_id, p_user_id, 'owner_changed',
      jsonb_build_object(
        'owner_user_id', jsonb_build_object('old', NULL, 'new', p_user_id),
        'rule', jsonb_build_object('old', NULL, 'new', 'claim')));

    v_ids := v_ids || r.lead_id::TEXT;
  END LOOP;

  PERFORM set_config('outreach.assigning', '', true);

  RETURN jsonb_build_object(
    'claimed', coalesce(array_length(v_ids, 1), 0),
    'lead_ids', to_jsonb(v_ids),
    'claimed_today', v_used + coalesce(array_length(v_ids, 1), 0),
    'cap', v_cap);
END;
$$;

-- Copied from outreach_country_codes_migration.sql; only v_blocked, the
-- blocked column and its condition added.
CREATE OR REPLACE FUNCTION outreach_db_creator_search(p JSONB, p_limit INTEGER, p_offset INTEGER)
RETURNS JSONB
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  v_q         TEXT    := nullif(btrim(p ->> 'q'), '');
  v_niches    TEXT[]  := outreach_jsonb_texts(p -> 'niches');
  v_countries TEXT[]  := (SELECT coalesce(array_agg(coalesce(outreach_country_code(x), upper(btrim(x)))), '{}')
                          FROM unnest(outreach_jsonb_texts(p -> 'countries')) x);
  v_platforms TEXT[]  := outreach_jsonb_texts(p -> 'platforms');
  v_formats   TEXT[]  := outreach_jsonb_texts(p -> 'formats');
  v_avail     TEXT[]  := outreach_jsonb_texts(p -> 'availability');
  v_tags      TEXT[]  := (SELECT coalesce(array_agg(lower(x)), '{}') FROM unnest(outreach_jsonb_texts(p -> 'tags')) x);
  v_max_price NUMERIC := nullif(p ->> 'max_price', '')::numeric;
  v_currency  TEXT    := upper(nullif(btrim(p ->> 'currency'), ''));
  v_rating    INTEGER := nullif(p ->> 'min_rating', '')::integer;
  v_owner     TEXT    := nullif(p ->> 'owner', '');
  -- 'exclude' (default): blocked creators left out; 'only': just them; 'include': all.
  v_blocked   TEXT    := coalesce(nullif(p ->> 'blocked', ''), 'exclude');
  v_sort      TEXT    := coalesce(p ->> 'sort', 'added');
  v_asc       BOOLEAN := (p ->> 'dir') = 'asc';
  v_limit     INTEGER := least(greatest(coalesce(p_limit, 50), 1), 10000);
  v_offset    INTEGER := greatest(coalesce(p_offset, 0), 0);
  v_result    JSONB;
BEGIN
  IF v_max_price IS NOT NULL AND v_currency IS NULL THEN v_currency := 'USD'; END IF;

  WITH c AS (
    SELECT
      l.lead_id, l.name, l.platform, outreach_platform_id(l.platform) AS platform_id, l.profile_url, l.country,
      l.niche, l.subscribers, l.email, l.email_norm, l.linkedin, l.instagram, l.x, l.tiktok, l.website, l.extra,
      l.status, l.owner_user_id, outreach_creator_blocked(l.lead_id, l.profile_url_norm) AS blocked,
      d.availability, d.next_available_date, d.min_lead_days, d.payment_methods, d.upfront_pct,
      d.audience_countries, d.audience_languages, d.past_collabs, d.followers, d.quality_rating, d.tags,
      d.notes AS db_notes, d.added_at, d.added_by, d.updated_at AS db_updated_at,
      (SELECT coalesce(sum(CASE WHEN f.value ~ '^[0-9]+$' THEN f.value::bigint ELSE 0 END), 0)
         FROM jsonb_each_text(d.followers) f)
        + CASE WHEN d.followers ? coalesce(outreach_platform_id(l.platform), '~') THEN 0 ELSE coalesce(l.subscribers, 0) END
        AS total_followers,
      ARRAY(
        SELECT DISTINCT x FROM (
          SELECT outreach_platform_id(l.platform) AS x
          UNION ALL SELECT jsonb_object_keys(d.followers)
          UNION ALL SELECT r.platform FROM outreach_creator_rates r WHERE r.lead_id = d.lead_id
        ) s WHERE x IS NOT NULL ORDER BY x
      ) AS all_platforms,
      (SELECT coalesce(jsonb_agg(to_jsonb(r) - 'lead_id' - 'created_by' ORDER BY r.platform, r.format, r.price), '[]'::jsonb)
         FROM outreach_creator_rates r WHERE r.lead_id = d.lead_id) AS rates,
      (SELECT max(r.quoted_at) FROM outreach_creator_rates r WHERE r.lead_id = d.lead_id) AS last_quoted_at,
      pr.rate_currency, pr.cheapest, pr.typical
    FROM outreach_creator_db d
    JOIN outreach_creators l ON l.lead_id = d.lead_id AND l.deleted_at IS NULL
    LEFT JOIN LATERAL (
      WITH m AS (
        SELECT r.currency, r.price FROM outreach_creator_rates r
        WHERE r.lead_id = d.lead_id
          AND (cardinality(v_formats) = 0 OR r.format = ANY (v_formats))
          AND (cardinality(v_platforms) = 0 OR r.platform = ANY (v_platforms))
      ), cur AS (
        SELECT coalesce(v_currency, (
          SELECT m.currency FROM m GROUP BY m.currency ORDER BY count(*) DESC, (m.currency = 'USD') DESC, m.currency LIMIT 1
        )) AS currency
      )
      SELECT cur.currency AS rate_currency, min(m.price) AS cheapest,
             (percentile_cont(0.5) WITHIN GROUP (ORDER BY m.price))::numeric(12, 2) AS typical
      FROM cur LEFT JOIN m ON m.currency = cur.currency
      GROUP BY cur.currency
    ) pr ON true
    WHERE d.removed_at IS NULL
  ), f AS (
    SELECT c.*, row_number() OVER (ORDER BY
      CASE WHEN v_sort = 'price' AND v_asc THEN c.cheapest END ASC NULLS LAST,
      CASE WHEN v_sort = 'price' AND NOT v_asc THEN c.cheapest END DESC NULLS LAST,
      CASE WHEN v_sort = 'followers' AND v_asc THEN c.total_followers END ASC NULLS LAST,
      CASE WHEN v_sort = 'followers' AND NOT v_asc THEN c.total_followers END DESC NULLS LAST,
      CASE WHEN v_sort = 'rating' AND v_asc THEN c.quality_rating END ASC NULLS LAST,
      CASE WHEN v_sort = 'rating' AND NOT v_asc THEN c.quality_rating END DESC NULLS LAST,
      CASE WHEN v_sort = 'rate_date' AND v_asc THEN c.last_quoted_at END ASC NULLS LAST,
      CASE WHEN v_sort = 'rate_date' AND NOT v_asc THEN c.last_quoted_at END DESC NULLS LAST,
      CASE WHEN v_sort = 'name' AND v_asc THEN lower(c.name) END ASC NULLS LAST,
      CASE WHEN v_sort = 'name' AND NOT v_asc THEN lower(c.name) END DESC NULLS LAST,
      CASE WHEN v_asc THEN c.added_at END ASC,
      c.added_at DESC,
      c.lead_id
    ) AS ord
    FROM c
    WHERE (v_q IS NULL OR concat_ws(' ', c.lead_id, c.name, c.email, c.profile_url, c.niche, c.country, c.db_notes,
             array_to_string(c.tags, ' '), array_to_string(c.past_collabs, ' ')) ILIKE '%' || v_q || '%')
      -- Lead niches are free text ("AI", "SaaS"), client niches come from
      -- NICHES ("AI & Machine Learning"): either one containing the other matches.
      AND (cardinality(v_niches) = 0 OR (coalesce(btrim(c.niche), '') <> '' AND EXISTS (
            SELECT 1 FROM unnest(v_niches) n
            WHERE c.niche ILIKE '%' || n || '%' OR n ILIKE '%' || btrim(c.niche) || '%')))
      -- Codes on both sides: the lead's country or an audience entry ("US 42%").
      AND (cardinality(v_countries) = 0 OR upper(c.country) = ANY (v_countries)
           OR EXISTS (SELECT 1 FROM unnest(c.audience_countries) a WHERE outreach_country_of_entry(a) = ANY (v_countries)))
      AND (cardinality(v_platforms) = 0 OR c.all_platforms && v_platforms)
      AND ((cardinality(v_formats) = 0 AND v_max_price IS NULL) OR EXISTS (
            SELECT 1 FROM outreach_creator_rates r
            WHERE r.lead_id = c.lead_id
              AND (cardinality(v_formats) = 0 OR r.format = ANY (v_formats))
              AND (cardinality(v_platforms) = 0 OR r.platform = ANY (v_platforms))
              AND (v_max_price IS NULL OR (r.currency = v_currency AND r.price <= v_max_price))))
      AND (cardinality(v_avail) = 0 OR c.availability = ANY (v_avail))
      AND (v_rating IS NULL OR c.quality_rating >= v_rating)
      AND (cardinality(v_tags) = 0 OR EXISTS (SELECT 1 FROM unnest(c.tags) t WHERE lower(t) = ANY (v_tags)))
      AND (v_owner IS NULL OR (v_owner = 'none' AND c.owner_user_id IS NULL) OR c.owner_user_id = v_owner)
      AND (v_blocked = 'include' OR (v_blocked = 'only') = c.blocked)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM f),
    'rows', coalesce((SELECT jsonb_agg(to_jsonb(f) - 'ord' ORDER BY f.ord) FROM f
                      WHERE f.ord > v_offset AND f.ord <= v_offset + v_limit), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$fn$;

REVOKE ALL ON FUNCTION
  outreach_schema_version(),
  outreach_creator_blocked(VARCHAR, TEXT),
  outreach_creator_block(VARCHAR, VARCHAR, VARCHAR, TEXT, DATE),
  outreach_creator_unblock(VARCHAR, VARCHAR, TEXT),
  outreach_claim_leads(VARCHAR, VARCHAR, INTEGER, VARCHAR),
  outreach_db_creator_search(JSONB, INTEGER, INTEGER)
FROM anon, authenticated, public;

GRANT EXECUTE ON FUNCTION
  outreach_schema_version(),
  outreach_creator_blocked(VARCHAR, TEXT),
  outreach_creator_block(VARCHAR, VARCHAR, VARCHAR, TEXT, DATE),
  outreach_creator_unblock(VARCHAR, VARCHAR, TEXT),
  outreach_claim_leads(VARCHAR, VARCHAR, INTEGER, VARCHAR),
  outreach_db_creator_search(JSONB, INTEGER, INTEGER)
TO service_role;
