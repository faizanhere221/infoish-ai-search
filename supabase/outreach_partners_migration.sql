-- ============================================================================
-- Outreach partners (schema version 12)
-- Run in the Supabase SQL Editor after outreach_import_batches_migration.sql.
--
-- Partners: agencies, talent managers and individual connectors who get us
-- creators in a country or niche (e.g. the manager of several top Indian
-- tech creators). Ids P-0001, P-0002, ... Same rules as leads:
--   * keys in outreach_keys (lead_type 'partner'): email → 'email',
--     LinkedIn → 'profile_url', website → 'domain' (the host), except on
--     shared link-page / social hosts (linktr.ee, linkedin.com, ...) where
--     the full URL is the key ('profile_url'). One email, URL or domain
--     exists once across creators, brands, contacts and partners.
--   * the do-not-contact list blocks inserts and key changes; a remembered
--     fingerprint blocks re-adding a removed partner.
--   * every write is a SQL function that logs outreach_activity
--     (lead_type 'partner', actions partner_*: never counted in lead stats).
--   * soft delete (super admins), undo of your own latest contact / status /
--     note within 10 minutes.
--   * retention: no contact for 12 months → deleted, except Active partner
--     and Paused; soft-deleted → deleted after 30 days.
-- Creator links: outreach_partner_creators (many-to-many with creator leads).
--
-- Replaces (copied from their latest versions): outreach_match_keys()
-- (outreach_retention_v2_migration.sql), outreach_retention()
-- (outreach_fingerprint_migration.sql).
-- ============================================================================

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 12 $$;

-- ── 0. 'partner' as a lead type for keys, activity and fingerprints ─────────
ALTER TABLE outreach_keys DROP CONSTRAINT IF EXISTS outreach_keys_lead_type_check;
ALTER TABLE outreach_keys ADD CONSTRAINT outreach_keys_lead_type_check CHECK (lead_type IN ('creator', 'brand', 'partner'));
ALTER TABLE outreach_activity DROP CONSTRAINT IF EXISTS outreach_activity_lead_type_check;
ALTER TABLE outreach_activity ADD CONSTRAINT outreach_activity_lead_type_check CHECK (lead_type IN ('creator', 'brand', 'partner'));
ALTER TABLE outreach_key_hashes DROP CONSTRAINT IF EXISTS outreach_key_hashes_lead_type_check;
ALTER TABLE outreach_key_hashes ADD CONSTRAINT outreach_key_hashes_lead_type_check CHECK (lead_type IN ('creator', 'brand', 'partner'));

ALTER TABLE outreach_activity DROP CONSTRAINT IF EXISTS outreach_activity_action_check;
ALTER TABLE outreach_activity ADD CONSTRAINT outreach_activity_action_check CHECK (action IN (
  'contacted', 'followed_up', 'replied', 'signed_up', 'call_booked', 'won',
  'not_interested', 'bounced', 'opted_out', 'no_reply',
  'status_changed', 'owner_changed', 'erased', 'edited', 'deleted', 'restored',
  'db_added', 'db_removed', 'db_edited',
  'contact_added', 'contact_edited', 'contact_removed', 'contact_restored',
  'partner_added', 'partner_edited', 'partner_contacted', 'partner_note', 'partner_status',
  'partner_linked', 'partner_unlinked', 'partner_deleted', 'partner_restored'));

-- ── 1. Tables ─────────────────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS outreach_partner_seq;

CREATE TABLE IF NOT EXISTS outreach_partners (
  partner_id      VARCHAR(255) PRIMARY KEY DEFAULT outreach_format_lead_id('P', nextval('outreach_partner_seq')),
  name            VARCHAR(255) NOT NULL,
  type            VARCHAR(20) NOT NULL DEFAULT 'talent_manager'
                    CHECK (type IN ('agency', 'talent_manager', 'connector')),
  company         VARCHAR(255),
  email           VARCHAR(255),
  phone           VARCHAR(50),
  linkedin        TEXT,
  website         TEXT,
  email_norm      TEXT,
  linkedin_norm   TEXT,
  site_key_type   VARCHAR(20),  -- 'domain' or 'profile_url' (shared hosts), see outreach_partner_site_key()
  site_key        TEXT,
  countries       TEXT[] NOT NULL DEFAULT '{}',  -- names from COUNTRIES (src/utils/constants.ts)
  platforms       TEXT[] NOT NULL DEFAULT '{}',  -- ids from PLATFORMS
  niches          TEXT[] NOT NULL DEFAULT '{}',  -- names from NICHES
  other_creators  TEXT,                          -- creators they represent who aren't leads yet
  source          VARCHAR(255),                  -- how we met
  introduced_by   VARCHAR(255) REFERENCES outreach_creators(lead_id) ON DELETE SET NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new', 'in_contact', 'active', 'paused', 'not_a_fit')),
  terms           TEXT,
  response_time   VARCHAR(100),
  owner_user_id   VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  last_contacted_at TIMESTAMPTZ,
  follow_up_date  DATE,
  notes           TEXT,
  created_by      VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at      TIMESTAMPTZ,
  deleted_by      VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS outreach_partners_owner_idx ON outreach_partners (owner_user_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS outreach_partners_status_idx ON outreach_partners (status);
CREATE INDEX IF NOT EXISTS outreach_partners_follow_up_idx ON outreach_partners (follow_up_date) WHERE follow_up_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS outreach_partners_countries_idx ON outreach_partners USING gin (countries);
CREATE INDEX IF NOT EXISTS outreach_partners_deleted_idx ON outreach_partners (deleted_at) WHERE deleted_at IS NOT NULL;
ALTER TABLE outreach_partners ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_partners FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outreach_partners TO service_role;
REVOKE ALL ON SEQUENCE outreach_partner_seq FROM anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE outreach_partner_seq TO service_role;

CREATE TABLE IF NOT EXISTS outreach_partner_creators (
  partner_id VARCHAR(255) NOT NULL REFERENCES outreach_partners(partner_id) ON DELETE CASCADE,
  lead_id    VARCHAR(255) NOT NULL REFERENCES outreach_creators(lead_id) ON DELETE CASCADE,
  created_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (partner_id, lead_id)
);
CREATE INDEX IF NOT EXISTS outreach_partner_creators_lead_idx ON outreach_partner_creators (lead_id);
ALTER TABLE outreach_partner_creators ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_partner_creators FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outreach_partner_creators TO service_role;

-- ── 2. Keys, do-not-contact, fingerprints, deleted guard ──────────────────────
-- Hosts where many people have a page: the full URL is the key, not the host.
-- Mirrored by SHARED_LINK_HOSTS / partnerSiteKey() in src/lib/outreach/rules.ts.
CREATE OR REPLACE FUNCTION outreach_partner_site_key(p_website TEXT, OUT key_type TEXT, OUT key_value TEXT)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_host TEXT := outreach_norm_domain(p_website);
BEGIN
  IF v_host IS NULL THEN RETURN; END IF;
  IF v_host IN ('linktr.ee', 'beacons.ai', 'bio.link', 'linkin.bio', 'campsite.bio', 'carrd.co', 'lnk.bio', 'taplink.cc',
                'linkedin.com', 'instagram.com', 'x.com', 'twitter.com', 'tiktok.com', 'youtube.com', 'facebook.com',
                'medium.com', 'substack.com', 'github.com', 'notion.site', 'sites.google.com', 'about.me')
     OR v_host LIKE '%.substack.com' OR v_host LIKE '%.notion.site' OR v_host LIKE '%.carrd.co' THEN
    key_type := 'profile_url';
    key_value := outreach_norm_url(p_website);
  ELSE
    key_type := 'domain';
    key_value := v_host;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION outreach_partners_before_write() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_site RECORD;
  v_hit  RECORD;
  v_keys_changed BOOLEAN;
BEGIN
  NEW.email_norm := outreach_norm_email(NEW.email);
  NEW.linkedin_norm := outreach_norm_url(NEW.linkedin);
  SELECT * INTO v_site FROM outreach_partner_site_key(NEW.website);
  NEW.site_key_type := v_site.key_type;
  NEW.site_key := v_site.key_value;
  NEW.updated_at := now();

  -- A deleted partner changes only through delete / restore / retention.
  IF TG_OP = 'UPDATE' AND OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NOT NULL
     AND coalesce(current_setting('outreach.allow_deleted_write', true), '') <> 'on' THEN
    RAISE EXCEPTION 'outreach_deleted' USING DETAIL = OLD.partner_id;
  END IF;

  v_keys_changed := TG_OP = 'INSERT' OR NEW.email_norm IS DISTINCT FROM OLD.email_norm
    OR NEW.linkedin_norm IS DISTINCT FROM OLD.linkedin_norm OR NEW.site_key IS DISTINCT FROM OLD.site_key;
  IF v_keys_changed THEN
    SELECT d.key_type, d.key_value INTO v_hit FROM outreach_dnc d
    WHERE (d.key_type = 'email' AND d.key_value = NEW.email_norm)
       OR (d.key_type = 'domain' AND d.key_value = split_part(NEW.email_norm, '@', 2))
       OR (d.key_type = 'profile_url' AND d.key_value IN (NEW.linkedin_norm, NEW.site_key))
       OR (d.key_type = 'domain' AND NEW.site_key_type = 'domain' AND d.key_value = NEW.site_key)
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'outreach_dnc' USING DETAIL = v_hit.key_type || ':' || v_hit.key_value;
    END IF;
  END IF;

  -- A key the retention job removed (fingerprint) is not added again.
  IF TG_OP = 'INSERT' THEN
    SELECT h.key_type INTO v_hit
    FROM (VALUES ('email', NEW.email_norm), ('profile_url', NEW.linkedin_norm), (NEW.site_key_type, NEW.site_key)) AS k(key_type, key_value)
    JOIN outreach_key_hashes h ON h.key_type = k.key_type AND h.key_hash = outreach_key_hash(k.key_value)
    WHERE k.key_value IS NOT NULL AND h.expires_at > now()
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'outreach_previously_removed' USING ERRCODE = 'unique_violation', DETAIL = v_hit.key_type;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION outreach_partners_sync_keys() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM outreach_keys WHERE lead_type = 'partner' AND lead_id = OLD.partner_id;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM outreach_keys
    WHERE lead_type = 'partner' AND lead_id = NEW.partner_id
      AND NOT ((key_type = 'email' AND key_value = NEW.email_norm)
            OR (key_type = 'profile_url' AND key_value = NEW.linkedin_norm)
            OR (key_type = NEW.site_key_type AND key_value = NEW.site_key));
  END IF;
  PERFORM outreach_claim_key('email', NEW.email_norm, 'partner', NEW.partner_id);
  PERFORM outreach_claim_key('profile_url', NEW.linkedin_norm, 'partner', NEW.partner_id);
  IF NEW.site_key_type IS NOT NULL THEN
    PERFORM outreach_claim_key(NEW.site_key_type, NEW.site_key, 'partner', NEW.partner_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS outreach_partners_before_write ON outreach_partners;
CREATE TRIGGER outreach_partners_before_write BEFORE INSERT OR UPDATE ON outreach_partners
  FOR EACH ROW EXECUTE FUNCTION outreach_partners_before_write();
DROP TRIGGER IF EXISTS outreach_partners_sync_keys ON outreach_partners;
CREATE TRIGGER outreach_partners_sync_keys AFTER INSERT OR UPDATE OR DELETE ON outreach_partners
  FOR EACH ROW EXECUTE FUNCTION outreach_partners_sync_keys();

-- ── 3. Writes (each logs one activity row) ────────────────────────────────────
-- Fields a save may set. owner_user_id: the API lets only admins change it.
CREATE OR REPLACE FUNCTION outreach_partner_save(p_partner_id VARCHAR, p_fields JSONB, p_user_id VARCHAR)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  c_text   CONSTANT TEXT[] := ARRAY['name', 'type', 'company', 'email', 'phone', 'linkedin', 'website', 'other_creators',
                                    'source', 'introduced_by', 'terms', 'response_time', 'owner_user_id', 'notes'];
  c_arrays CONSTANT TEXT[] := ARRAY['countries', 'platforms', 'niches'];
  k        TEXT;
  v_old    JSONB;
  v_new    JSONB;
  v_changes JSONB := '{}'::jsonb;
  v_id     VARCHAR;
BEGIN
  IF jsonb_typeof(p_fields) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'outreach_bad_field'; END IF;
  FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
    IF NOT (k = ANY (c_text) OR k = ANY (c_arrays) OR k = 'follow_up_date') THEN
      RAISE EXCEPTION 'outreach_bad_field' USING DETAIL = k;
    END IF;
  END LOOP;

  IF p_partner_id IS NULL THEN
    INSERT INTO outreach_partners (
      name, type, company, email, phone, linkedin, website, countries, platforms, niches, other_creators,
      source, introduced_by, terms, response_time, owner_user_id, follow_up_date, notes, created_by)
    VALUES (
      p_fields->>'name', coalesce(p_fields->>'type', 'talent_manager'), p_fields->>'company', p_fields->>'email',
      p_fields->>'phone', p_fields->>'linkedin', p_fields->>'website',
      coalesce(ARRAY(SELECT jsonb_array_elements_text(p_fields->'countries')), '{}'),
      coalesce(ARRAY(SELECT jsonb_array_elements_text(p_fields->'platforms')), '{}'),
      coalesce(ARRAY(SELECT jsonb_array_elements_text(p_fields->'niches')), '{}'),
      p_fields->>'other_creators', p_fields->>'source', nullif(p_fields->>'introduced_by', ''),
      p_fields->>'terms', p_fields->>'response_time', nullif(p_fields->>'owner_user_id', ''),
      (p_fields->>'follow_up_date')::date, p_fields->>'notes', p_user_id)
    RETURNING partner_id INTO v_id;
    INSERT INTO outreach_activity (lead_type, lead_id, user_id, action) VALUES ('partner', v_id, p_user_id, 'partner_added');
    RETURN (SELECT to_jsonb(p) FROM outreach_partners p WHERE partner_id = v_id);
  END IF;

  SELECT to_jsonb(p) INTO v_old FROM outreach_partners p WHERE partner_id = p_partner_id FOR UPDATE;
  IF v_old IS NULL THEN RAISE EXCEPTION 'outreach_not_found'; END IF;
  IF v_old->>'deleted_at' IS NOT NULL THEN RAISE EXCEPTION 'outreach_deleted' USING DETAIL = p_partner_id; END IF;

  UPDATE outreach_partners SET
    name = CASE WHEN p_fields ? 'name' THEN p_fields->>'name' ELSE name END,
    type = CASE WHEN p_fields ? 'type' THEN p_fields->>'type' ELSE type END,
    company = CASE WHEN p_fields ? 'company' THEN p_fields->>'company' ELSE company END,
    email = CASE WHEN p_fields ? 'email' THEN p_fields->>'email' ELSE email END,
    phone = CASE WHEN p_fields ? 'phone' THEN p_fields->>'phone' ELSE phone END,
    linkedin = CASE WHEN p_fields ? 'linkedin' THEN p_fields->>'linkedin' ELSE linkedin END,
    website = CASE WHEN p_fields ? 'website' THEN p_fields->>'website' ELSE website END,
    countries = CASE WHEN p_fields ? 'countries' THEN coalesce(ARRAY(SELECT jsonb_array_elements_text(p_fields->'countries')), '{}') ELSE countries END,
    platforms = CASE WHEN p_fields ? 'platforms' THEN coalesce(ARRAY(SELECT jsonb_array_elements_text(p_fields->'platforms')), '{}') ELSE platforms END,
    niches = CASE WHEN p_fields ? 'niches' THEN coalesce(ARRAY(SELECT jsonb_array_elements_text(p_fields->'niches')), '{}') ELSE niches END,
    other_creators = CASE WHEN p_fields ? 'other_creators' THEN p_fields->>'other_creators' ELSE other_creators END,
    source = CASE WHEN p_fields ? 'source' THEN p_fields->>'source' ELSE source END,
    introduced_by = CASE WHEN p_fields ? 'introduced_by' THEN nullif(p_fields->>'introduced_by', '') ELSE introduced_by END,
    terms = CASE WHEN p_fields ? 'terms' THEN p_fields->>'terms' ELSE terms END,
    response_time = CASE WHEN p_fields ? 'response_time' THEN p_fields->>'response_time' ELSE response_time END,
    owner_user_id = CASE WHEN p_fields ? 'owner_user_id' THEN nullif(p_fields->>'owner_user_id', '') ELSE owner_user_id END,
    follow_up_date = CASE WHEN p_fields ? 'follow_up_date' THEN (p_fields->>'follow_up_date')::date ELSE follow_up_date END,
    notes = CASE WHEN p_fields ? 'notes' THEN p_fields->>'notes' ELSE notes END
  WHERE partner_id = p_partner_id;

  SELECT to_jsonb(p) INTO v_new FROM outreach_partners p WHERE partner_id = p_partner_id;
  FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
    IF v_old->k IS DISTINCT FROM v_new->k THEN
      v_changes := v_changes || jsonb_build_object(k, jsonb_build_object('old', v_old->k, 'new', v_new->k));
    END IF;
  END LOOP;
  IF v_changes <> '{}'::jsonb THEN
    INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, changes)
    VALUES ('partner', p_partner_id, p_user_id, 'partner_edited', v_changes);
  END IF;
  RETURN v_new;
END;
$$;

-- Logged contact, note or status change. prev_state keeps what undo puts
-- back. Contacted: last_contacted_at = now, New → In contact, next
-- follow-up as given (NULL clears it). Note: text only (changes.note).
CREATE OR REPLACE FUNCTION outreach_partner_log(
  p_partner_id VARCHAR, p_action VARCHAR, p_user_id VARCHAR,
  p_status VARCHAR DEFAULT NULL, p_note TEXT DEFAULT NULL, p_channel VARCHAR DEFAULT NULL,
  p_follow_up DATE DEFAULT NULL, p_set_follow_up BOOLEAN DEFAULT false
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_p    RECORD;
  v_prev JSONB;
  v_id   VARCHAR;
BEGIN
  IF p_action NOT IN ('partner_contacted', 'partner_note', 'partner_status') THEN RAISE EXCEPTION 'outreach_bad_action'; END IF;
  SELECT * INTO v_p FROM outreach_partners WHERE partner_id = p_partner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_found'; END IF;
  IF v_p.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'outreach_deleted' USING DETAIL = p_partner_id; END IF;
  IF p_action = 'partner_status' AND (p_status IS NULL OR p_status NOT IN ('new', 'in_contact', 'active', 'paused', 'not_a_fit')) THEN
    RAISE EXCEPTION 'outreach_bad_field' USING DETAIL = 'status';
  END IF;
  IF p_action = 'partner_contacted' AND EXISTS (
    SELECT 1 FROM outreach_dnc d
    WHERE (d.key_type = 'email' AND d.key_value = v_p.email_norm)
       OR (d.key_type = 'domain' AND d.key_value = split_part(v_p.email_norm, '@', 2))) THEN
    RAISE EXCEPTION 'outreach_dnc';
  END IF;

  v_prev := jsonb_build_object('status', v_p.status, 'last_contacted_at', v_p.last_contacted_at, 'follow_up_date', v_p.follow_up_date);
  IF p_action = 'partner_contacted' THEN
    UPDATE outreach_partners SET
      last_contacted_at = now(),
      status = CASE WHEN status = 'new' THEN 'in_contact' ELSE status END,
      follow_up_date = CASE WHEN p_set_follow_up THEN p_follow_up ELSE follow_up_date END
    WHERE partner_id = p_partner_id;
  ELSIF p_action = 'partner_status' THEN
    UPDATE outreach_partners SET status = p_status,
      follow_up_date = CASE WHEN p_set_follow_up THEN p_follow_up ELSE follow_up_date END
    WHERE partner_id = p_partner_id;
  ELSIF p_set_follow_up THEN
    UPDATE outreach_partners SET follow_up_date = p_follow_up WHERE partner_id = p_partner_id;
  END IF;

  INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, channel, changes, prev_state)
  VALUES ('partner', p_partner_id, p_user_id, p_action, p_channel,
          CASE WHEN p_action = 'partner_status' THEN jsonb_build_object('status', jsonb_build_object('old', v_p.status, 'new', p_status))
               WHEN nullif(btrim(coalesce(p_note, '')), '') IS NOT NULL THEN jsonb_build_object('note', left(p_note, 2000))
               ELSE NULL END
          || CASE WHEN p_action = 'partner_status' AND nullif(btrim(coalesce(p_note, '')), '') IS NOT NULL
                  THEN jsonb_build_object('note', left(p_note, 2000)) ELSE '{}'::jsonb END,
          v_prev)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('activity_id', v_id, 'partner', (SELECT to_jsonb(p) FROM outreach_partners p WHERE partner_id = p_partner_id));
END;
$$;

-- Undo: same user, not undone, within 10 minutes, the latest contact / note /
-- status row on that partner. Puts status, last contact and follow-up back.
CREATE OR REPLACE FUNCTION outreach_partner_undo(p_activity_id VARCHAR, p_user_id VARCHAR)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_act    RECORD;
  v_latest VARCHAR;
BEGIN
  SELECT * INTO v_act FROM outreach_activity WHERE id = p_activity_id FOR UPDATE;
  IF NOT FOUND OR v_act.lead_type <> 'partner' THEN RAISE EXCEPTION 'outreach_not_found'; END IF;
  IF v_act.user_id IS DISTINCT FROM p_user_id THEN RAISE EXCEPTION 'outreach_undo_not_yours'; END IF;
  IF v_act.undone_at IS NOT NULL THEN RAISE EXCEPTION 'outreach_undo_done'; END IF;
  IF v_act.created_at < now() - interval '10 minutes' THEN RAISE EXCEPTION 'outreach_undo_expired'; END IF;
  IF v_act.prev_state IS NULL OR v_act.action NOT IN ('partner_contacted', 'partner_note', 'partner_status') THEN
    RAISE EXCEPTION 'outreach_undo_unsupported';
  END IF;
  PERFORM 1 FROM outreach_partners WHERE partner_id = v_act.lead_id FOR UPDATE;
  SELECT id INTO v_latest FROM outreach_activity
  WHERE lead_type = 'partner' AND lead_id = v_act.lead_id AND undone_at IS NULL
    AND action IN ('partner_contacted', 'partner_note', 'partner_status')
  ORDER BY created_at DESC, id DESC LIMIT 1;
  IF v_latest IS DISTINCT FROM p_activity_id THEN RAISE EXCEPTION 'outreach_undo_not_latest'; END IF;

  UPDATE outreach_partners SET
    status = v_act.prev_state->>'status',
    last_contacted_at = (v_act.prev_state->>'last_contacted_at')::timestamptz,
    follow_up_date = (v_act.prev_state->>'follow_up_date')::date
  WHERE partner_id = v_act.lead_id;
  UPDATE outreach_activity SET undone_at = now() WHERE id = p_activity_id;
  RETURN jsonb_build_object('partner_id', v_act.lead_id);
END;
$$;

-- Links a creator lead to a partner (p_link true) or removes the link.
-- Idempotent: nothing is logged when nothing changes.
CREATE OR REPLACE FUNCTION outreach_partner_link(p_partner_id VARCHAR, p_lead_id VARCHAR, p_link BOOLEAN, p_user_id VARCHAR)
RETURNS BOOLEAN
LANGUAGE plpgsql AS $$
DECLARE
  v_n INTEGER;
BEGIN
  PERFORM 1 FROM outreach_partners WHERE partner_id = p_partner_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_found'; END IF;
  IF p_link THEN
    PERFORM 1 FROM outreach_creators WHERE lead_id = p_lead_id AND deleted_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'outreach_not_found'; END IF;
    INSERT INTO outreach_partner_creators (partner_id, lead_id, created_by) VALUES (p_partner_id, p_lead_id, p_user_id)
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM outreach_partner_creators WHERE partner_id = p_partner_id AND lead_id = p_lead_id;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN
    INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, changes)
    VALUES ('partner', p_partner_id, p_user_id, CASE WHEN p_link THEN 'partner_linked' ELSE 'partner_unlinked' END,
            jsonb_build_object('creator', p_lead_id));
  END IF;
  RETURN v_n > 0;
END;
$$;

-- Soft delete / restore (super admins, checked in the API). Keys stay, so a
-- deleted partner still blocks duplicates until it is purged.
CREATE OR REPLACE FUNCTION outreach_partner_set_deleted(p_partner_ids TEXT[], p_deleted BOOLEAN, p_user_id VARCHAR)
RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
  v_ids TEXT[];
BEGIN
  IF coalesce(array_length(p_partner_ids, 1), 0) > 1000 THEN RAISE EXCEPTION 'outreach_too_many'; END IF;
  PERFORM set_config('outreach.allow_deleted_write', 'on', true);
  WITH changed AS (
    UPDATE outreach_partners SET
      deleted_at = CASE WHEN p_deleted THEN now() ELSE NULL END,
      deleted_by = CASE WHEN p_deleted THEN p_user_id ELSE NULL END
    WHERE partner_id = ANY(p_partner_ids) AND (deleted_at IS NULL) = p_deleted
    RETURNING partner_id
  )
  SELECT coalesce(array_agg(partner_id), '{}') INTO v_ids FROM changed;
  INSERT INTO outreach_activity (lead_type, lead_id, user_id, action)
  SELECT 'partner', x, p_user_id, CASE WHEN p_deleted THEN 'partner_deleted' ELSE 'partner_restored' END FROM unnest(v_ids) x;
  PERFORM set_config('outreach.allow_deleted_write', 'off', true);
  RETURN cardinality(v_ids);
END;
$$;

-- "Who can get me creators in X": partners covering the country, most
-- linked creators first. p_owner limits it to one owner (members).
CREATE OR REPLACE FUNCTION outreach_partners_for_country(p_country TEXT, p_owner VARCHAR)
RETURNS TABLE (partner_id VARCHAR, linked_creators BIGINT, linked_in_country BIGINT)
LANGUAGE sql STABLE AS $$
  SELECT p.partner_id,
         count(pc.lead_id) AS linked_creators,
         count(pc.lead_id) FILTER (WHERE lower(c.country) = lower(p_country)) AS linked_in_country
  FROM outreach_partners p
  LEFT JOIN outreach_partner_creators pc ON pc.partner_id = p.partner_id
  LEFT JOIN outreach_creators c ON c.lead_id = pc.lead_id AND c.deleted_at IS NULL
  WHERE p.deleted_at IS NULL AND p_country = ANY(p.countries)
    AND (p_owner IS NULL OR p.owner_user_id = p_owner)
  GROUP BY p.partner_id
  ORDER BY count(pc.lead_id) FILTER (WHERE lower(c.country) = lower(p_country)) DESC, count(pc.lead_id) DESC, p.partner_id
$$;

-- ── 4. Duplicates name partners too ───────────────────────────────────────────
-- Replaced: a key held by a partner reports its owner, status and deleted flag.
CREATE OR REPLACE FUNCTION outreach_match_keys(p_values TEXT[]) RETURNS JSONB
LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'leads', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'key_type', k.key_type, 'key_value', k.key_value, 'lead_type', k.lead_type, 'lead_id', k.lead_id,
        'owner_user_id', coalesce(c.owner_user_id, b.owner_user_id, p.owner_user_id), 'status', coalesce(c.status, b.status, p.status),
        'deleted', coalesce(c.deleted_at, b.deleted_at, p.deleted_at) IS NOT NULL,
        'contact_id', k.contact_id, 'contact_removed', bc.deleted_at IS NOT NULL))
      FROM outreach_keys k
      LEFT JOIN outreach_creators c ON k.lead_type = 'creator' AND c.lead_id = k.lead_id
      LEFT JOIN outreach_brands b ON k.lead_type = 'brand' AND b.lead_id = k.lead_id
      LEFT JOIN outreach_partners p ON k.lead_type = 'partner' AND p.partner_id = k.lead_id
      LEFT JOIN outreach_brand_contacts bc ON bc.id = k.contact_id
      WHERE k.key_value = ANY(p_values)), '[]'::jsonb),
    'dnc', coalesce((
      SELECT jsonb_agg(jsonb_build_object('key_type', d.key_type, 'key_value', d.key_value, 'reason', d.reason))
      FROM outreach_dnc d WHERE d.key_value = ANY(p_values)), '[]'::jsonb),
    'removed', coalesce((
      SELECT jsonb_agg(jsonb_build_object('key_type', h.key_type, 'key_value', v.val, 'lead_type', h.lead_type))
      FROM unnest(p_values) AS v(val)
      JOIN outreach_key_hashes h ON h.key_hash = outreach_key_hash(v.val)
      WHERE v.val IS NOT NULL AND h.expires_at > now()), '[]'::jsonb)
  )
$$;


-- ── 5. Retention ──────────────────────────────────────────────────────────────
-- Replaced (from outreach_fingerprint_migration.sql). Same rules, plus
-- partners: no contact for 12 months → deleted (Active partner and Paused
-- exempt); soft-deleted 30+ days → deleted. Contacted partners leave
-- fingerprints like leads.
CREATE OR REPLACE FUNCTION outreach_retention(p_dry_run BOOLEAN DEFAULT true) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_yt_cutoff      CONSTANT TIMESTAMPTZ := now() - interval '28 days';
  v_stale_cutoff   CONSTANT TIMESTAMPTZ := now() - interval '12 months';
  v_deleted_cutoff CONSTANT TIMESTAMPTZ := now() - interval '30 days';
  -- Actions where we contacted the person, or they answered.
  c_contact CONSTANT TEXT[] := ARRAY['contacted', 'followed_up', 'replied', 'call_booked', 'won',
                                     'signed_up', 'not_interested', 'opted_out', 'bounced'];
  -- Creator fields the finder filled from the API.
  c_creator_api CONSTANT TEXT[] := ARRAY['name', 'profile_url', 'country', 'subscribers', 'avg_views',
                                         'engagement_pct', 'does_sponsorships', 'sponsor_brands', 'email',
                                         'instagram', 'x', 'linkedin', 'tiktok', 'website'];
  -- A creator lead with one of these typed by a person is kept (cleared, not deleted).
  c_creator_identity CONSTANT TEXT[] := ARRAY['name', 'profile_url', 'email', 'instagram', 'x', 'linkedin',
                                              'tiktok', 'website'];
  c_creator_extra CONSTANT TEXT[] := ARRAY['views_to_subs_pct', 'recent_video_titles', 'uploads_last_30_days',
                                           'days_since_last_upload', 'avg_views_last10', 'fetched_at'];
  c_brand_extra CONSTANT TEXT[] := ARRAY['creators', 'creators_count', 'example_video_url', 'example_video_title',
                                         'evidence', 'sponsor_link', 'first_seen', 'fetched_at'];
  v_result   JSONB;
  v_ids      TEXT[];
  v_r        JSONB;
  v_unlinked INTEGER := 0;
  v_hashed   INTEGER := 0;
  v_expired  INTEGER := 0;
  v_n        INTEGER;
  v_partners INTEGER := 0;
BEGIN
  -- One run at a time (a manual dry run next to the cron is fine: it waits).
  PERFORM pg_advisory_xact_lock(hashtext('outreach_retention'));

  DROP TABLE IF EXISTS _ret_c, _ret_b, _ret_bc, _ret_c_purge, _ret_c_clear, _ret_b_purge, _ret_b_clear, _ret_bc_purge, _ret_keys_before, _ret_p, _ret_p_purge;

  -- Creators: last contact and the fields a person typed.
  CREATE TEMP TABLE _ret_c ON COMMIT DROP AS
  SELECT c.lead_id, c.status, c.channel, c.created_at, c.deleted_at, c.yt_fetched_at,
         GREATEST(c.date_contacted::timestamptz, c.followed_up_date::timestamptz, c.replied_at,
                  (SELECT max(a.created_at) FROM outreach_activity a
                   WHERE a.lead_type = 'creator' AND a.lead_id = c.lead_id
                     AND a.undone_at IS NULL AND a.action = ANY(c_contact))) AS last_contact,
         coalesce((SELECT array_agg(DISTINCT k) FROM outreach_activity a, jsonb_object_keys(a.changes) k
                   WHERE a.lead_type = 'creator' AND a.lead_id = c.lead_id AND a.action = 'edited'
                     AND a.undone_at IS NULL AND jsonb_typeof(a.changes) = 'object'), '{}') AS typed,
         EXISTS (SELECT 1 FROM outreach_creator_db d WHERE d.lead_id = c.lead_id AND d.removed_at IS NULL) AS in_db
  FROM outreach_creators c;

  CREATE TEMP TABLE _ret_c_purge ON COMMIT DROP AS
  SELECT lead_id, 'deleted'::text AS reason FROM _ret_c WHERE deleted_at < v_deleted_cutoff
  UNION
  SELECT lead_id, 'stale' FROM _ret_c
  WHERE (deleted_at IS NULL OR deleted_at >= v_deleted_cutoff)
    AND status <> 'signed_up' AND coalesce(last_contact, created_at) < v_stale_cutoff
  UNION
  SELECT lead_id, 'youtube' FROM _ret_c
  WHERE (deleted_at IS NULL OR deleted_at >= v_deleted_cutoff)
    AND NOT (status <> 'signed_up' AND coalesce(last_contact, created_at) < v_stale_cutoff)
    AND yt_fetched_at < v_yt_cutoff AND last_contact IS NULL AND status = 'found'
    AND NOT in_db AND NOT (typed && c_creator_identity);

  CREATE TEMP TABLE _ret_c_clear ON COMMIT DROP AS
  SELECT r.* FROM _ret_c r
  WHERE r.yt_fetched_at < v_yt_cutoff AND NOT EXISTS (SELECT 1 FROM _ret_c_purge p WHERE p.lead_id = r.lead_id);

  -- Brands: last contact over the brand and all its contacts.
  CREATE TEMP TABLE _ret_bc ON COMMIT DROP AS
  SELECT bc.id, bc.lead_id, bc.created_at, bc.deleted_at,
         GREATEST(bc.date_contacted::timestamptz, bc.followed_up_date::timestamptz, bc.replied_at,
                  (SELECT max(a.created_at) FROM outreach_activity a
                   WHERE a.lead_type = 'brand' AND a.contact_id = bc.id
                     AND a.undone_at IS NULL AND a.action = ANY(c_contact))) AS last_contact
  FROM outreach_brand_contacts bc;

  CREATE TEMP TABLE _ret_b ON COMMIT DROP AS
  SELECT b.lead_id, b.status, b.created_at, b.deleted_at, b.yt_fetched_at,
         GREATEST(b.date_contacted::timestamptz, b.followed_up_date::timestamptz, b.replied_at,
                  (SELECT max(a.created_at) FROM outreach_activity a
                   WHERE a.lead_type = 'brand' AND a.lead_id = b.lead_id
                     AND a.undone_at IS NULL AND a.action = ANY(c_contact)),
                  (SELECT max(x.last_contact) FROM _ret_bc x WHERE x.lead_id = b.lead_id)) AS last_contact,
         coalesce((SELECT array_agg(DISTINCT k) FROM outreach_activity a, jsonb_object_keys(a.changes) k
                   WHERE a.lead_type = 'brand' AND a.lead_id = b.lead_id AND a.action = 'edited'
                     AND a.undone_at IS NULL AND jsonb_typeof(a.changes) = 'object'), '{}') AS typed
  FROM outreach_brands b;

  CREATE TEMP TABLE _ret_b_purge ON COMMIT DROP AS
  SELECT lead_id, 'deleted'::text AS reason FROM _ret_b WHERE deleted_at < v_deleted_cutoff
  UNION
  SELECT lead_id, 'stale' FROM _ret_b
  WHERE (deleted_at IS NULL OR deleted_at >= v_deleted_cutoff)
    AND status <> 'won' AND coalesce(last_contact, created_at) < v_stale_cutoff;

  CREATE TEMP TABLE _ret_b_clear ON COMMIT DROP AS
  SELECT r.* FROM _ret_b r
  WHERE r.yt_fetched_at < v_yt_cutoff AND NOT EXISTS (SELECT 1 FROM _ret_b_purge p WHERE p.lead_id = r.lead_id);

  -- Contacts of brands that stay: removed 30+ days ago, or no contact for 12 months.
  CREATE TEMP TABLE _ret_bc_purge ON COMMIT DROP AS
  SELECT x.id, x.lead_id, CASE WHEN x.deleted_at < v_deleted_cutoff THEN 'removed' ELSE 'stale' END AS reason
  FROM _ret_bc x JOIN _ret_b b ON b.lead_id = x.lead_id
  WHERE NOT EXISTS (SELECT 1 FROM _ret_b_purge p WHERE p.lead_id = x.lead_id)
    AND (x.deleted_at < v_deleted_cutoff
         OR (b.status <> 'won' AND coalesce(x.last_contact, x.created_at) < v_stale_cutoff));

  -- Partners: last contact = the latest of last_contacted_at and logged
  -- contacts. Active partner and Paused are exempt from the 12-month rule.
  CREATE TEMP TABLE _ret_p ON COMMIT DROP AS
  SELECT p.partner_id, p.status, p.created_at, p.deleted_at,
         GREATEST(p.last_contacted_at,
                  (SELECT max(a.created_at) FROM outreach_activity a
                   WHERE a.lead_type = 'partner' AND a.lead_id = p.partner_id
                     AND a.undone_at IS NULL AND a.action = 'partner_contacted')) AS last_contact
  FROM outreach_partners p;

  CREATE TEMP TABLE _ret_p_purge ON COMMIT DROP AS
  SELECT partner_id, last_contact, 'deleted'::text AS reason FROM _ret_p WHERE deleted_at < v_deleted_cutoff
  UNION
  SELECT partner_id, last_contact, 'stale' FROM _ret_p
  WHERE (deleted_at IS NULL OR deleted_at >= v_deleted_cutoff)
    AND status NOT IN ('active', 'paused') AND coalesce(last_contact, created_at) < v_stale_cutoff;

  v_result := jsonb_build_object(
    'dry_run', p_dry_run,
    'creators', jsonb_build_object(
      'youtube_cleared', (SELECT count(*) FROM _ret_c_clear),
      'youtube_deleted', (SELECT count(*) FROM _ret_c_purge WHERE reason = 'youtube'),
      'stale_deleted',   (SELECT count(*) FROM _ret_c_purge WHERE reason = 'stale'),
      'soft_deleted_deleted', (SELECT count(*) FROM _ret_c_purge WHERE reason = 'deleted')),
    'brands', jsonb_build_object(
      'youtube_cleared', (SELECT count(*) FROM _ret_b_clear),
      'stale_deleted',   (SELECT count(*) FROM _ret_b_purge WHERE reason = 'stale'),
      'soft_deleted_deleted', (SELECT count(*) FROM _ret_b_purge WHERE reason = 'deleted'),
      'contacts_stale_deleted',   (SELECT count(*) FROM _ret_bc_purge WHERE reason = 'stale'),
      'contacts_removed_deleted', (SELECT count(*) FROM _ret_bc_purge WHERE reason = 'removed')),
    'activity_unlinked', (SELECT count(*) FROM outreach_activity a
                          WHERE (a.lead_type = 'creator' AND a.lead_id IN (SELECT lead_id FROM _ret_c_purge))
                             OR (a.lead_type = 'brand' AND a.lead_id IN (SELECT lead_id FROM _ret_b_purge))
                             OR (a.lead_type = 'brand' AND a.contact_id IN (SELECT id FROM _ret_bc_purge))),
    'key_hashes_expired', (SELECT count(*) FROM outreach_key_hashes h WHERE h.expires_at <= now()),
    'partners', jsonb_build_object(
      'stale_deleted', (SELECT count(*) FROM _ret_p_purge WHERE reason = 'stale'),
      'soft_deleted_deleted', (SELECT count(*) FROM _ret_p_purge WHERE reason = 'deleted')),
    'dnc_entries_kept', (SELECT count(*) FROM outreach_dnc));

  IF p_dry_run THEN
    RETURN v_result;
  END IF;

  -- This transaction only: lets the job touch soft-deleted leads.
  PERFORM set_config('outreach.allow_deleted_write', 'on', true);

  -- A. Clear YouTube API fields. Never-contacted leads also lose description
  --    emails and socials; contacted leads keep every contact detail.
  --    Keys the clear removes from a CONTACTED lead (its channel URL) are
  --    fingerprinted, so the same channel isn't imported and contacted
  --    again. A never-contacted lead leaves no fingerprint.
  CREATE TEMP TABLE _ret_keys_before ON COMMIT DROP AS
  SELECT k.key_type, k.key_value, k.lead_id FROM outreach_keys k
  WHERE k.lead_type = 'creator' AND k.contact_id IS NULL
    AND k.lead_id IN (SELECT lead_id FROM _ret_c_clear WHERE last_contact IS NOT NULL);

  UPDATE outreach_creators c SET
    name              = CASE WHEN 'name' = ANY(r.typed) THEN c.name END,
    profile_url       = CASE WHEN 'profile_url' = ANY(r.typed) THEN c.profile_url END,
    country           = CASE WHEN 'country' = ANY(r.typed) THEN c.country END,
    subscribers       = CASE WHEN 'subscribers' = ANY(r.typed) THEN c.subscribers END,
    avg_views         = CASE WHEN 'avg_views' = ANY(r.typed) THEN c.avg_views END,
    engagement_pct    = CASE WHEN 'engagement_pct' = ANY(r.typed) THEN c.engagement_pct END,
    does_sponsorships = CASE WHEN 'does_sponsorships' = ANY(r.typed) THEN c.does_sponsorships END,
    sponsor_brands    = CASE WHEN 'sponsor_brands' = ANY(r.typed) THEN c.sponsor_brands END,
    email     = CASE WHEN r.last_contact IS NOT NULL OR 'email' = ANY(r.typed) THEN c.email END,
    instagram = CASE WHEN r.last_contact IS NOT NULL OR 'instagram' = ANY(r.typed) THEN c.instagram END,
    x         = CASE WHEN r.last_contact IS NOT NULL OR 'x' = ANY(r.typed) THEN c.x END,
    linkedin  = CASE WHEN r.last_contact IS NOT NULL OR 'linkedin' = ANY(r.typed) THEN c.linkedin END,
    tiktok    = CASE WHEN r.last_contact IS NOT NULL OR 'tiktok' = ANY(r.typed) THEN c.tiktok END,
    website   = CASE WHEN r.last_contact IS NOT NULL OR 'website' = ANY(r.typed) THEN c.website END,
    extra = coalesce(c.extra, '{}'::jsonb) - c_creator_extra,
    yt_fetched_at = NULL,
    yt_cleared_at = now()
  FROM _ret_c_clear r
  WHERE r.lead_id = c.lead_id;

  v_hashed := v_hashed + outreach_remember_key_hashes((
    SELECT jsonb_agg(jsonb_build_object('key_type', b.key_type, 'key_value', b.key_value, 'lead_type', 'creator'))
    FROM _ret_keys_before b
    WHERE NOT EXISTS (SELECT 1 FROM outreach_keys k WHERE k.key_type = b.key_type AND k.key_value = b.key_value)));

  UPDATE outreach_activity a SET changes = (
    SELECT jsonb_object_agg(e.k, CASE WHEN e.k = ANY(c_creator_api) AND jsonb_typeof(e.v) = 'object' THEN e.v - 'old' ELSE e.v END)
    FROM jsonb_each(a.changes) e(k, v))
  WHERE a.lead_type = 'creator' AND a.action = 'edited' AND jsonb_typeof(a.changes) = 'object'
    AND a.lead_id IN (SELECT lead_id FROM _ret_c_clear);

  UPDATE outreach_brands b SET
    why_them = CASE WHEN 'why_them' = ANY(r.typed) THEN b.why_them END,
    extra = coalesce(b.extra, '{}'::jsonb) - c_brand_extra,
    yt_fetched_at = NULL,
    yt_cleared_at = now()
  FROM _ret_b_clear r
  WHERE r.lead_id = b.lead_id;

  UPDATE outreach_activity a SET changes = (
    SELECT jsonb_object_agg(e.k, CASE WHEN e.k = 'why_them' AND jsonb_typeof(e.v) = 'object' THEN e.v - 'old' ELSE e.v END)
    FROM jsonb_each(a.changes) e(k, v))
  WHERE a.lead_type = 'brand' AND a.action = 'edited' AND jsonb_typeof(a.changes) = 'object'
    AND a.lead_id IN (SELECT lead_id FROM _ret_b_clear);

  -- B + C. Contacts of brands that stay: fingerprint the emails of the ones
  --    we contacted, unlink their activity from the contact (the brand link
  --    stays), delete them.
  v_hashed := v_hashed + outreach_remember_key_hashes((
    SELECT jsonb_agg(jsonb_build_object('key_type', k.key_type, 'key_value', k.key_value, 'lead_type', 'brand'))
    FROM outreach_keys k
    WHERE k.contact_id IN (SELECT p.id FROM _ret_bc_purge p JOIN _ret_bc x ON x.id = p.id
                           WHERE x.last_contact IS NOT NULL)));
  UPDATE outreach_activity
  SET contact_id = NULL, changes = NULL, prev_state = NULL, subject = NULL
  WHERE lead_type = 'brand' AND contact_id IN (SELECT id FROM _ret_bc_purge);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_unlinked := v_unlinked + v_n;
  DELETE FROM outreach_brand_contacts WHERE id IN (SELECT id FROM _ret_bc_purge);
  DELETE FROM outreach_keys WHERE contact_id IN (SELECT id FROM _ret_bc_purge);

  -- Leads deleted for good: tombstone, unlinked activity. Keys are
  -- fingerprinted first (contacted leads / contacts only), then the purge
  -- runs without remembering keys itself.
  SELECT coalesce(array_agg(lead_id), '{}') INTO v_ids FROM _ret_c_purge;
  v_hashed := v_hashed + outreach_remember_key_hashes(outreach_fingerprint_keys('creator', v_ids));
  v_r := outreach_purge_leads('creator', v_ids, 'retention', false);
  v_unlinked := v_unlinked + (v_r->>'activity_unlinked')::int;

  SELECT coalesce(array_agg(lead_id), '{}') INTO v_ids FROM _ret_b_purge;
  v_hashed := v_hashed + outreach_remember_key_hashes(outreach_fingerprint_keys('brand', v_ids));
  v_r := outreach_purge_leads('brand', v_ids, 'retention', false);
  v_unlinked := v_unlinked + (v_r->>'activity_unlinked')::int;

  -- Partners deleted for good: fingerprints for the ones we contacted, then
  -- the row (keys go by trigger, creator links by cascade) and its activity
  -- (no stats read partner activity).
  v_hashed := v_hashed + outreach_remember_key_hashes((
    SELECT jsonb_agg(jsonb_build_object('key_type', k.key_type, 'key_value', k.key_value, 'lead_type', 'partner'))
    FROM outreach_keys k JOIN _ret_p_purge x ON x.partner_id = k.lead_id
    WHERE k.lead_type = 'partner' AND x.last_contact IS NOT NULL));
  DELETE FROM outreach_activity WHERE lead_type = 'partner' AND lead_id IN (SELECT partner_id FROM _ret_p_purge);
  DELETE FROM outreach_partners WHERE partner_id IN (SELECT partner_id FROM _ret_p_purge);
  GET DIAGNOSTICS v_partners = ROW_COUNT;

  -- Every fingerprint goes 12 months after removal, DNC or not.
  DELETE FROM outreach_key_hashes h WHERE h.expires_at <= now();
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  PERFORM set_config('outreach.allow_deleted_write', 'off', true);
  RETURN v_result || jsonb_build_object('activity_unlinked', v_unlinked, 'key_hashes_written', v_hashed, 'partners_deleted', v_partners,
                                        'key_hashes_expired', v_expired);
END;
$$;


-- ── 6. Function grants (service_role only) ────────────────────────────────────
REVOKE ALL ON FUNCTION outreach_partner_site_key(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_partner_save(VARCHAR, JSONB, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_partner_log(VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT, VARCHAR, DATE, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_partner_undo(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_partner_link(VARCHAR, VARCHAR, BOOLEAN, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_partner_set_deleted(TEXT[], BOOLEAN, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_partners_for_country(TEXT, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_match_keys(TEXT[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_retention(BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_partner_site_key(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_partner_save(VARCHAR, JSONB, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_partner_log(VARCHAR, VARCHAR, VARCHAR, VARCHAR, TEXT, VARCHAR, DATE, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_partner_undo(VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_partner_link(VARCHAR, VARCHAR, BOOLEAN, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_partner_set_deleted(TEXT[], BOOLEAN, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_partners_for_country(TEXT, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_match_keys(TEXT[]) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_retention(BOOLEAN) TO service_role;
