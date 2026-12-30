-- Outreach: a daily cap on brands created through Cuto's sightings (schema 26).
-- Run after supabase/outreach_brand_signals_migration.sql (schema 25).
--
-- brand_sightings gains:
--   agent_key_id  the agent key that recorded the row (NULL for a person)
--   created_brand true on the sighting that added its brand to the CRM
-- outreach_brand_sighting_add() is replaced (two new arguments, the old
-- 11-argument signature dropped):
--   p_agent_key_id    the caller's agent key, NULL for a person
--   p_max_new_brands  new brands this key may create per Karachi day (the
--                     API sends 20, SIGHTING_NEW_BRANDS_PER_DAY in
--                     brand-signals.ts), NULL = no cap (people)
-- At the cap a row that would create a brand stops with
-- outreach_sighting_brand_cap (DETAIL "created/cap"); sightings of brands the
-- CRM already has still go in. One advisory lock per key, so two requests at
-- once never pass the cap.
-- A brand Cuto adds gets source 'sponsor_brands_sighting_cuto' (still the
-- sponsor list, outreach_list_from_source()), which the screens show as
-- "Added by Cuto" (addedByCuto() in brand-signals.ts).
-- Idempotent.

DO $$
BEGIN
  IF outreach_schema_version() < 25 THEN
    RAISE EXCEPTION 'Run supabase/outreach_brand_signals_migration.sql first (schema 25), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 26 $fn$;

ALTER TABLE brand_sightings ADD COLUMN IF NOT EXISTS agent_key_id VARCHAR(255);
ALTER TABLE brand_sightings ADD COLUMN IF NOT EXISTS created_brand BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS brand_sightings_key_created_idx ON brand_sightings (agent_key_id, created_at)
  WHERE created_brand AND agent_key_id IS NOT NULL;

-- Sightings recorded before this file: the first one on a brand a sighting
-- created marks created_brand (no key is known for those, so they never
-- count toward a cap).
UPDATE brand_sightings s SET created_brand = true
  FROM outreach_brands b
 WHERE b.lead_id = s.brand_lead_id
   AND b.source LIKE 'sponsor_brands_sighting%'
   AND s.created_brand = false
   AND s.id = (SELECT s2.id FROM brand_sightings s2 WHERE s2.brand_lead_id = s.brand_lead_id ORDER BY s2.created_at, s2.id LIMIT 1);

DROP FUNCTION IF EXISTS outreach_brand_sighting_add(VARCHAR, TEXT, TEXT, VARCHAR, TEXT, VARCHAR, DATE, VARCHAR, TEXT, VARCHAR, VARCHAR);

-- Adds one sighting and its sponsors_creators signal. p_brand_lead_id, else
-- the brand by normalised domain, else a new Found brand on the sponsor list
-- (within the key's daily cap). Answers { sighting, signal, brand_lead_id,
-- brand_created, duplicate }.
CREATE OR REPLACE FUNCTION outreach_brand_sighting_add(
  p_brand_lead_id VARCHAR, p_brand_name TEXT, p_brand_domain TEXT, p_creator_lead_id VARCHAR,
  p_content_url TEXT, p_platform VARCHAR, p_seen_on DATE, p_evidence_type VARCHAR, p_note TEXT,
  p_via VARCHAR, p_user_id VARCHAR, p_agent_key_id VARCHAR, p_max_new_brands INTEGER
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_domain TEXT := outreach_norm_domain(p_brand_domain);
  v_norm TEXT := outreach_norm_content_url(p_content_url);
  v_brand outreach_brands%ROWTYPE;
  v_created BOOLEAN := false;
  v_made INTEGER;
  v_s brand_sightings%ROWTYPE;
  v_sig brand_signals%ROWTYPE;
  v_label TEXT;
BEGIN
  IF p_seen_on IS NULL OR p_seen_on > v_today THEN RAISE EXCEPTION 'outreach_signal_bad_date'; END IF;
  IF NOT EXISTS (SELECT 1 FROM outreach_creators WHERE lead_id = p_creator_lead_id AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'outreach_sighting_no_creator' USING DETAIL = coalesce(p_creator_lead_id, '');
  END IF;

  IF p_brand_lead_id IS NOT NULL THEN
    SELECT * INTO v_brand FROM outreach_brands WHERE lead_id = p_brand_lead_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_brand_lead_id; END IF;
  ELSE
    IF v_domain IS NULL OR v_domain !~ '\.' THEN RAISE EXCEPTION 'outreach_sighting_no_domain'; END IF;
    -- One brand per domain, whoever adds it at the same time.
    PERFORM pg_advisory_xact_lock(hashtext('brand_domain:' || v_domain));
    SELECT * INTO v_brand FROM outreach_brands WHERE domain_norm = v_domain;
    IF NOT FOUND THEN
      IF EXISTS (SELECT 1 FROM outreach_dnc WHERE key_type = 'domain' AND key_value = v_domain) THEN
        RAISE EXCEPTION 'outreach_dnc' USING DETAIL = 'domain:' || v_domain;
      END IF;
      IF EXISTS (SELECT 1 FROM outreach_key_hashes WHERE key_type = 'domain' AND key_hash = outreach_key_hash(v_domain)) THEN
        RAISE EXCEPTION 'outreach_previously_removed' USING DETAIL = v_domain;
      END IF;
      IF EXISTS (SELECT 1 FROM outreach_keys WHERE key_type = 'domain' AND key_value = v_domain) THEN
        RAISE EXCEPTION 'outreach_duplicate' USING DETAIL = 'domain:' || v_domain;
      END IF;
      -- The key's daily cap on new brands (domain lock first, then the key
      -- lock, in every call, so two calls never wait on each other in turn).
      IF p_agent_key_id IS NOT NULL AND p_max_new_brands IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('sighting_cap:' || p_agent_key_id));
        SELECT count(*) INTO v_made FROM brand_sightings
         WHERE agent_key_id = p_agent_key_id AND created_brand
           AND created_at >= (v_today::timestamp AT TIME ZONE 'Asia/Karachi');
        IF v_made >= p_max_new_brands THEN
          RAISE EXCEPTION 'outreach_sighting_brand_cap' USING DETAIL = v_made || '/' || p_max_new_brands;
        END IF;
      END IF;
      INSERT INTO outreach_brands (company, domain, website, source, owner_user_id)
      VALUES (btrim(p_brand_name), v_domain, 'https://' || v_domain,
              CASE WHEN p_via = 'cuto' THEN 'sponsor_brands_sighting_cuto' ELSE 'sponsor_brands_sighting' END, NULL)
      RETURNING * INTO v_brand;
      v_created := true;
    END IF;
  END IF;
  IF v_brand.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'outreach_deleted' USING DETAIL = v_brand.lead_id; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('brand_signal:' || v_brand.lead_id));
  SELECT * INTO v_s FROM brand_sightings
   WHERE brand_lead_id = v_brand.lead_id AND content_url_norm = v_norm AND removed_at IS NULL;
  IF FOUND THEN
    SELECT * INTO v_sig FROM brand_signals WHERE sighting_id = v_s.id AND removed_at IS NULL;
    RETURN jsonb_build_object('sighting', to_jsonb(v_s), 'signal', to_jsonb(v_sig), 'brand_lead_id', v_brand.lead_id,
                              'brand_created', false, 'duplicate', true);
  END IF;

  INSERT INTO brand_sightings (brand_lead_id, brand_name, brand_domain, creator_lead_id, content_url, content_url_norm,
                               platform, seen_on, evidence_type, evidence_note, verified_via, verified_by,
                               agent_key_id, created_brand)
  VALUES (v_brand.lead_id, btrim(p_brand_name), coalesce(v_domain, v_brand.domain_norm), p_creator_lead_id, btrim(p_content_url), v_norm,
          p_platform, p_seen_on, p_evidence_type, nullif(btrim(coalesce(p_note, '')), ''), p_via, p_user_id,
          p_agent_key_id, v_created)
  RETURNING * INTO v_s;

  v_label := CASE p_evidence_type
    WHEN 'yt_paid_label' THEN 'YouTube "Includes paid promotion" label'
    WHEN 'ad_hashtag' THEN '#ad or #sponsored in the description'
    WHEN 'sponsored_by' THEN '"Sponsored by" in the video or description'
    WHEN 'sponsor_link' THEN 'Sponsor link in the description'
    WHEN 'creator_code' THEN 'Creator discount code'
    ELSE '"Paid partnership" label' END;
  INSERT INTO brand_signals (lead_id, kind, source_url, source_url_norm, seen_on, evidence, detail, sighting_id, added_via, added_by)
  VALUES (v_brand.lead_id, 'sponsors_creators', v_s.content_url, v_norm, p_seen_on,
          left(v_label || coalesce('. ' || v_s.evidence_note, ''), 500),
          jsonb_build_object('creator_lead_id', p_creator_lead_id, 'evidence_type', p_evidence_type),
          v_s.id, p_via, p_user_id)
  ON CONFLICT (lead_id, kind, source_url_norm) WHERE removed_at IS NULL DO NOTHING
  RETURNING * INTO v_sig;

  RETURN jsonb_build_object('sighting', to_jsonb(v_s), 'signal', to_jsonb(v_sig), 'brand_lead_id', v_brand.lead_id,
                            'brand_created', v_created, 'duplicate', false);
END;
$$;

REVOKE ALL ON FUNCTION outreach_brand_sighting_add(VARCHAR, TEXT, TEXT, VARCHAR, TEXT, VARCHAR, DATE, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_schema_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_brand_sighting_add(VARCHAR, TEXT, TEXT, VARCHAR, TEXT, VARCHAR, DATE, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_schema_version() TO service_role;

NOTIFY pgrst, 'reload schema';
