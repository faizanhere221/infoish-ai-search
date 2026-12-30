-- Outreach: Cuto as the main discovery source (schema 30).
-- Run after supabase/outreach_sending_migration.sql (schema 29).
--
-- Cuto suggests creators and brands it found on public pages (never on
-- YouTube, Instagram, TikTok, X or LinkedIn pages themselves). The YouTube
-- API job becomes a backup that runs only while fewer than 20 creator
-- candidates wait for a check.
--
--   discovery_candidates: one row per suggestion (kind creator / brand), with
--     the agent key that sent it and the Karachi day. Every suggestion is
--     checked like an import: duplicates (outreach_keys), the do-not-contact
--     list, fingerprints of removed leads (outreach_key_hashes), deleted
--     brands and, for creators, creator blocks, a candidate of the same
--     channel already waiting, and one that failed the check in the last 12
--     months. A row that fails one of those is kept as `skipped` with the
--     reason (no email kept), so Cuto learns from it.
--     Creators: status pending_check -> passed (a Found creator lead on the
--     creators_cuto list, owned by the person who checked it, or by the
--     big-creator owner) | failed (with the reason; the email is cleared).
--     The check is a person's look at the platform page: real presenter,
--     fake views or comments, last upload, niche fit, a noted video (its
--     link and title: the creator first email opens with it) and any brand
--     sightings seen there. A person claims a candidate for 30 minutes
--     first, so two people never check the same one.
--     Brands: a new domain becomes a Found brand on the cuto list
--     (source cuto_discovery, unassigned) at once, with the signal Cuto
--     sourced when it sent one (funding, launch, yc, ai_saas_fit); without
--     one it waits for the homepage fit check. A brand the CRM already has
--     gets the signal when it lacks that kind (status signal_added), else
--     the row is skipped (in_crm).
--     Caps: 50 creator and 50 brand candidates per key per Karachi day
--     (skipped rows don't count), under one advisory lock per key and kind.
--   creator_requests: the niches and markets brands need (from a brief).
--     `found` moves when a candidate made for the request passes; at
--     `needed` the request is filled. Cuto's packet lists the open ones.
--   Lists: creators_cuto (creators) and cuto (brands), set from the source
--     cuto_discovery by outreach_list_from_source(). The brand list joins the
--     send queue's lists.
--   Sending: outreach_send_blocker() takes the creator email sources Cuto's
--     playbook uses (own_website, link_page, own_site_business_line) as well
--     as the step 3 ones; outreach_send_creator_queue() lists Found creators
--     with an email and a noted video for the creator first email (template
--     C1). Creator sending stays off until send_mode_creators is set.
-- Replaces outreach_list_from_source(), outreach_set_list(),
-- outreach_send_blocker() and outreach_send_queue() (copied from their
-- latest versions: outreach_contacts_lists_migration.sql and
-- outreach_sending_migration.sql).
-- New tables: RLS on, service_role only. Idempotent.

DO $$
BEGIN
  IF outreach_schema_version() < 29 THEN
    RAISE EXCEPTION 'Run supabase/outreach_sending_migration.sql first (schema 29), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 30 $fn$;

-- ── Helpers ───────────────────────────────────────────────────────────────────

-- A URL on one of the platforms Cuto never opens (or their short links).
-- Mirrored by isPlatformHost() in src/lib/outreach/discovery.ts.
CREATE OR REPLACE FUNCTION outreach_discovery_platform_host(p_url TEXT) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT coalesce(outreach_norm_domain(p_url), '') ~
    '(^|\.)(youtube\.com|youtu\.be|instagram\.com|instagr\.am|tiktok\.com|x\.com|twitter\.com|t\.co|linkedin\.com|lnkd\.in)$'
$fn$;

-- ── Lists ─────────────────────────────────────────────────────────────────────

ALTER TABLE outreach_creators DROP CONSTRAINT IF EXISTS outreach_creators_list_check;
ALTER TABLE outreach_creators ADD CONSTRAINT outreach_creators_list_check CHECK (list IN ('creators_new', 'creators_review', 'creators_cuto', 'manual'));
ALTER TABLE outreach_brands DROP CONSTRAINT IF EXISTS outreach_brands_list_check;
ALTER TABLE outreach_brands ADD CONSTRAINT outreach_brands_list_check CHECK (list IN ('yc', 'sponsor', 'apollo', 'cuto', 'manual'));

-- Mirrored by listFromSource() in src/lib/outreach/rules.ts.
CREATE OR REPLACE FUNCTION outreach_list_from_source(p_lead_type TEXT, p_source TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_lead_type = 'brand' AND s LIKE 'yc_brands%' THEN 'yc'
    WHEN p_lead_type = 'brand' AND s LIKE 'sponsor_brands%' THEN 'sponsor'
    WHEN p_lead_type = 'brand' AND s LIKE 'apollo%' THEN 'apollo'
    WHEN p_lead_type = 'brand' AND s LIKE 'cuto_discovery%' THEN 'cuto'
    WHEN p_lead_type = 'creator' AND s LIKE 'creators_review%' THEN 'creators_review'
    WHEN p_lead_type = 'creator' AND s LIKE 'cuto_discovery%' THEN 'creators_cuto'
    WHEN p_lead_type = 'creator' AND s LIKE 'creators%' THEN 'creators_new'
    ELSE 'manual'
  END
  FROM (SELECT lower(btrim(coalesce(p_source, ''))) AS s) x
$$;

-- Admin list change for up to 1,000 leads, one 'edited' row per lead that
-- changed. Returns the number changed.
CREATE OR REPLACE FUNCTION outreach_set_list(p_lead_type VARCHAR, p_lead_ids TEXT[], p_list VARCHAR, p_user_id VARCHAR)
RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
  v_n INTEGER;
BEGIN
  IF coalesce(array_length(p_lead_ids, 1), 0) > 1000 THEN RAISE EXCEPTION 'outreach_too_many'; END IF;
  IF p_lead_type = 'creator' THEN
    IF p_list NOT IN ('creators_new', 'creators_review', 'creators_cuto', 'manual') THEN RAISE EXCEPTION 'outreach_bad_field'; END IF;
    WITH prev AS (
      SELECT lead_id, list FROM outreach_creators WHERE lead_id = ANY (p_lead_ids) AND list <> p_list FOR UPDATE
    ), upd AS (
      UPDATE outreach_creators c SET list = p_list FROM prev WHERE c.lead_id = prev.lead_id RETURNING c.lead_id, prev.list AS old_list
    )
    INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, changes)
    SELECT 'creator', lead_id, p_user_id, 'edited', jsonb_build_object('list', jsonb_build_object('old', old_list, 'new', p_list)) FROM upd;
  ELSIF p_lead_type = 'brand' THEN
    IF p_list NOT IN ('yc', 'sponsor', 'apollo', 'cuto', 'manual') THEN RAISE EXCEPTION 'outreach_bad_field'; END IF;
    WITH prev AS (
      SELECT lead_id, list FROM outreach_brands WHERE lead_id = ANY (p_lead_ids) AND list <> p_list FOR UPDATE
    ), upd AS (
      UPDATE outreach_brands b SET list = p_list FROM prev WHERE b.lead_id = prev.lead_id RETURNING b.lead_id, prev.list AS old_list
    )
    INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, changes)
    SELECT 'brand', lead_id, p_user_id, 'edited', jsonb_build_object('list', jsonb_build_object('old', old_list, 'new', p_list)) FROM upd;
  ELSE
    RAISE EXCEPTION 'outreach_bad_action';
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- ── creator_requests ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS creator_requests (
  id              VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  brand_lead_id   VARCHAR(255) NOT NULL REFERENCES outreach_brands(lead_id) ON DELETE CASCADE,
  brief_id        VARCHAR(255) REFERENCES brand_briefs(id) ON DELETE SET NULL,
  platforms       TEXT[] NOT NULL DEFAULT '{}'
                    CHECK (platforms <@ ARRAY['youtube', 'linkedin', 'twitter', 'tiktok', 'instagram']::TEXT[]),
  niches          TEXT[] NOT NULL DEFAULT '{}',   -- NICHES names
  countries       TEXT[] NOT NULL DEFAULT '{}',   -- ISO codes ("US")
  sub_range       VARCHAR(60),                     -- as the brand stated it ("50K to 500K")
  face_to_camera  BOOLEAN,
  needed          INTEGER NOT NULL CHECK (needed BETWEEN 1 AND 50),
  found           INTEGER NOT NULL DEFAULT 0 CHECK (found >= 0),
  status          VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'filled', 'closed')),
  note            TEXT CHECK (char_length(note) <= 500),
  created_by      VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  filled_at       TIMESTAMPTZ,
  closed_at       TIMESTAMPTZ,
  closed_by       VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  CHECK (cardinality(niches) > 0 OR cardinality(countries) > 0)
);
CREATE INDEX IF NOT EXISTS creator_requests_open_idx ON creator_requests (status, created_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS creator_requests_brand_idx ON creator_requests (brand_lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS creator_requests_brief_idx ON creator_requests (brief_id) WHERE brief_id IS NOT NULL;

ALTER TABLE creator_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON creator_requests FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.creator_requests TO service_role;

-- ── discovery_candidates ──────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS discovery_candidates (
  id                VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  kind              VARCHAR(10) NOT NULL CHECK (kind IN ('creator', 'brand')),
  agent_key_id      VARCHAR(255),
  submitted_by      VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  submitted_on      DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Karachi')::date),
  status            VARCHAR(20) NOT NULL CHECK (status IN ('pending_check', 'passed', 'failed', 'added', 'signal_added', 'skipped')),
  skip_reason       VARCHAR(30),
  why_fits          TEXT NOT NULL CHECK (char_length(btrim(why_fits)) BETWEEN 1 AND 500),
  source_url        TEXT NOT NULL CHECK (source_url ~ '^https://[^/[:space:]]+\.[^/[:space:]]+' AND char_length(source_url) <= 1000
                                         AND NOT outreach_discovery_platform_host(source_url)),
  -- Creators
  channel_url       TEXT CHECK (char_length(channel_url) <= 1000),
  channel_url_norm  TEXT,
  platform          VARCHAR(20) CHECK (platform IN ('youtube', 'linkedin', 'twitter', 'tiktok', 'instagram')),
  name              VARCHAR(255),
  niche             VARCHAR(100),
  brief_id          VARCHAR(255) REFERENCES brand_briefs(id) ON DELETE SET NULL,
  request_id        VARCHAR(255) REFERENCES creator_requests(id) ON DELETE SET NULL,
  email             VARCHAR(255),
  email_norm        TEXT,
  email_found_on    VARCHAR(30) CHECK (email_found_on IN ('own_website', 'link_page', 'own_site_business_line')),
  email_found_url   TEXT CHECK (email_found_url ~ '^https://[^/[:space:]]+\.[^/[:space:]]+' AND char_length(email_found_url) <= 1000
                                AND NOT outreach_discovery_platform_host(email_found_url)),
  flags             TEXT CHECK (char_length(flags) <= 300),
  big_creator       BOOLEAN NOT NULL DEFAULT false,
  creator_lead_id   VARCHAR(255) REFERENCES outreach_creators(lead_id) ON DELETE CASCADE,
  claimed_by        VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  claim_expires_at  TIMESTAMPTZ,
  checked_by        VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  checked_at        TIMESTAMPTZ,
  check_result      JSONB,
  fail_reason       VARCHAR(30) CHECK (fail_reason IN ('not_real_presenter', 'fake_engagement', 'inactive_30_days', 'off_niche',
                                                       'not_found_private', 'duplicate', 'other')),
  fail_note         TEXT CHECK (char_length(fail_note) <= 500),
  -- Brands
  company           VARCHAR(255),
  domain            TEXT,
  domain_norm       TEXT,
  signal            JSONB,
  signal_id         VARCHAR(255) REFERENCES brand_signals(id) ON DELETE SET NULL,
  brand_lead_id     VARCHAR(255) REFERENCES outreach_brands(lead_id) ON DELETE CASCADE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (kind <> 'creator' OR (channel_url IS NOT NULL AND channel_url_norm IS NOT NULL AND platform IS NOT NULL AND niche IS NOT NULL)),
  CHECK (kind <> 'brand' OR (company IS NOT NULL AND domain_norm IS NOT NULL AND email IS NULL)),
  CHECK (kind = 'creator' OR status IN ('added', 'signal_added', 'skipped')),
  CHECK (kind = 'brand' OR status IN ('pending_check', 'passed', 'failed', 'skipped')),
  CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)),
  CHECK ((status = 'failed') = (fail_reason IS NOT NULL)),
  CHECK (email IS NULL OR (email_found_on IS NOT NULL AND email_found_url IS NOT NULL)),
  CHECK (status <> 'passed' OR creator_lead_id IS NOT NULL)
);
-- One waiting candidate per channel.
CREATE UNIQUE INDEX IF NOT EXISTS discovery_candidates_pending_idx ON discovery_candidates (channel_url_norm) WHERE status = 'pending_check';
CREATE INDEX IF NOT EXISTS discovery_candidates_queue_idx ON discovery_candidates (kind, status, created_at);
CREATE INDEX IF NOT EXISTS discovery_candidates_cap_idx ON discovery_candidates (agent_key_id, kind, submitted_on) WHERE status <> 'skipped';
CREATE INDEX IF NOT EXISTS discovery_candidates_url_idx ON discovery_candidates (channel_url_norm, status) WHERE channel_url_norm IS NOT NULL;
CREATE INDEX IF NOT EXISTS discovery_candidates_created_idx ON discovery_candidates (created_at DESC);
CREATE INDEX IF NOT EXISTS discovery_candidates_creator_idx ON discovery_candidates (creator_lead_id) WHERE creator_lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS discovery_candidates_brand_idx ON discovery_candidates (brand_lead_id) WHERE brand_lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS discovery_candidates_request_idx ON discovery_candidates (request_id) WHERE request_id IS NOT NULL;

ALTER TABLE discovery_candidates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON discovery_candidates FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.discovery_candidates TO service_role;

-- ── Submit ────────────────────────────────────────────────────────────────────
-- One suggestion, already checked for format by the API (validateCreatorCandidate()
-- / validateBrandCandidate() in discovery.ts). Answers
-- { id, status, skip_reason, creator_lead_id?, brand_lead_id?, signal_id? }.
-- At the key's daily cap: outreach_discovery_cap (DETAIL "used/cap").
CREATE OR REPLACE FUNCTION outreach_discovery_submit(
  p_kind TEXT, p JSONB, p_key_id VARCHAR, p_user_id VARCHAR, p_cap INTEGER
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_url TEXT;
  v_email TEXT;
  v_dom TEXT;
  v_edom TEXT;
  v_skip TEXT;
  v_used INTEGER;
  v_brand outreach_brands%ROWTYPE;
  v_has_brand BOOLEAN := false;
  v_sig JSONB;
  v_sig_id VARCHAR;
  v_status TEXT;
  v_row discovery_candidates%ROWTYPE;
BEGIN
  IF p_kind = 'creator' THEN
    v_url := outreach_norm_url(p ->> 'channel_url');
    v_email := outreach_norm_email(p ->> 'email');
    v_edom := split_part(coalesce(v_email, ''), '@', 2);
    IF v_url IS NULL THEN RAISE EXCEPTION 'outreach_bad_field' USING DETAIL = 'channel_url'; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('discovery_url:' || v_url));
    v_skip := CASE
      WHEN EXISTS (SELECT 1 FROM outreach_keys k WHERE k.key_type = 'profile_url' AND k.key_value = v_url) THEN 'in_crm'
      WHEN EXISTS (SELECT 1 FROM outreach_dnc d WHERE d.key_type = 'profile_url' AND d.key_value = v_url) THEN 'do_not_contact'
      WHEN EXISTS (SELECT 1 FROM outreach_key_hashes h WHERE h.key_type = 'profile_url' AND h.key_hash = outreach_key_hash(v_url)) THEN 'previously_removed'
      WHEN outreach_creator_blocked(NULL, v_url) THEN 'blocked'
      WHEN v_email IS NOT NULL AND EXISTS (SELECT 1 FROM outreach_keys k WHERE k.key_type = 'email' AND k.key_value = v_email) THEN 'email_in_crm'
      WHEN v_email IS NOT NULL AND EXISTS (SELECT 1 FROM outreach_dnc d WHERE (d.key_type = 'email' AND d.key_value = v_email)
                                            OR (d.key_type = 'domain' AND d.key_value = v_edom)) THEN 'do_not_contact'
      WHEN v_email IS NOT NULL AND EXISTS (SELECT 1 FROM outreach_key_hashes h WHERE h.key_type = 'email' AND h.key_hash = outreach_key_hash(v_email)) THEN 'previously_removed'
      WHEN EXISTS (SELECT 1 FROM discovery_candidates c WHERE c.channel_url_norm = v_url AND c.status = 'pending_check') THEN 'already_suggested'
      WHEN EXISTS (SELECT 1 FROM discovery_candidates c WHERE c.channel_url_norm = v_url AND c.status = 'failed'
                   AND c.checked_at > now() - interval '12 months') THEN 'failed_before'
      ELSE NULL END;
    IF v_skip IS NULL AND p_cap IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtext('discovery_cap:creator:' || coalesce(p_key_id, '')));
      SELECT count(*) INTO v_used FROM discovery_candidates
       WHERE kind = 'creator' AND agent_key_id IS NOT DISTINCT FROM p_key_id AND submitted_on = v_today AND status <> 'skipped';
      IF v_used >= p_cap THEN RAISE EXCEPTION 'outreach_discovery_cap' USING DETAIL = v_used || '/' || p_cap; END IF;
    END IF;
    INSERT INTO discovery_candidates (kind, agent_key_id, submitted_by, status, skip_reason, why_fits, source_url,
      channel_url, channel_url_norm, platform, name, niche, brief_id, request_id,
      email, email_norm, email_found_on, email_found_url, flags, big_creator)
    VALUES ('creator', p_key_id, p_user_id, CASE WHEN v_skip IS NULL THEN 'pending_check' ELSE 'skipped' END, v_skip,
      btrim(p ->> 'why_fits'), btrim(p ->> 'source_url'),
      btrim(p ->> 'channel_url'), v_url, p ->> 'platform', nullif(btrim(coalesce(p ->> 'name', '')), ''), p ->> 'niche',
      nullif(p ->> 'brief_id', ''), nullif(p ->> 'request_id', ''),
      -- A skipped row keeps no email.
      CASE WHEN v_skip IS NULL THEN nullif(btrim(coalesce(p ->> 'email', '')), '') END,
      CASE WHEN v_skip IS NULL THEN v_email END,
      CASE WHEN v_skip IS NULL AND v_email IS NOT NULL THEN p ->> 'email_found_on' END,
      CASE WHEN v_skip IS NULL AND v_email IS NOT NULL THEN p ->> 'email_found_url' END,
      nullif(btrim(coalesce(p ->> 'flags', '')), ''), coalesce((p ->> 'big_creator')::boolean, false))
    RETURNING * INTO v_row;
    RETURN jsonb_build_object('id', v_row.id, 'status', v_row.status, 'skip_reason', v_row.skip_reason);
  END IF;

  IF p_kind <> 'brand' THEN RAISE EXCEPTION 'outreach_bad_action'; END IF;
  v_dom := outreach_norm_domain(p ->> 'domain');
  IF v_dom IS NULL OR v_dom !~ '\.' THEN RAISE EXCEPTION 'outreach_bad_field' USING DETAIL = 'domain'; END IF;
  -- One brand per domain, whoever adds it at the same time (the lock sightings use).
  PERFORM pg_advisory_xact_lock(hashtext('brand_domain:' || v_dom));
  SELECT * INTO v_brand FROM outreach_brands WHERE domain_norm = v_dom;
  v_has_brand := FOUND;
  IF v_has_brand THEN
    IF v_brand.deleted_at IS NOT NULL THEN v_skip := 'previously_deleted';
    ELSIF p -> 'signal' IS NULL OR jsonb_typeof(p -> 'signal') <> 'object' THEN v_skip := 'in_crm';
    ELSIF EXISTS (SELECT 1 FROM brand_signals s WHERE s.lead_id = v_brand.lead_id AND s.kind = p #>> '{signal,kind}' AND s.removed_at IS NULL) THEN v_skip := 'in_crm';
    END IF;
  ELSE
    v_skip := CASE
      WHEN EXISTS (SELECT 1 FROM outreach_dnc d WHERE d.key_type = 'domain' AND d.key_value = v_dom) THEN 'do_not_contact'
      WHEN EXISTS (SELECT 1 FROM outreach_key_hashes h WHERE h.key_type = 'domain' AND h.key_hash = outreach_key_hash(v_dom)) THEN 'previously_removed'
      WHEN EXISTS (SELECT 1 FROM outreach_keys k WHERE k.key_type = 'domain' AND k.key_value = v_dom) THEN 'in_crm'
      ELSE NULL END;
  END IF;

  IF v_skip IS NULL AND p_cap IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('discovery_cap:brand:' || coalesce(p_key_id, '')));
    SELECT count(*) INTO v_used FROM discovery_candidates
     WHERE kind = 'brand' AND agent_key_id IS NOT DISTINCT FROM p_key_id AND submitted_on = v_today AND status <> 'skipped';
    IF v_used >= p_cap THEN RAISE EXCEPTION 'outreach_discovery_cap' USING DETAIL = v_used || '/' || p_cap; END IF;
  END IF;

  IF v_skip IS NULL THEN
    IF NOT v_has_brand THEN
      INSERT INTO outreach_brands (company, domain, website, source, owner_user_id, why_them)
      VALUES (btrim(p ->> 'company'), v_dom, 'https://' || v_dom, 'cuto_discovery', NULL, left(btrim(p ->> 'why_fits'), 500))
      RETURNING * INTO v_brand;
      v_status := 'added';
    ELSE
      v_status := 'signal_added';
    END IF;
    IF p -> 'signal' IS NOT NULL AND jsonb_typeof(p -> 'signal') = 'object' THEN
      v_sig := outreach_brand_signal_add(v_brand.lead_id, p #>> '{signal,kind}', p #>> '{signal,source_url}',
                 (p #>> '{signal,seen_on}')::date, nullif(p #>> '{signal,event_on}', '')::date,
                 p #>> '{signal,evidence}', coalesce(p #> '{signal,detail}', '{}'::jsonb), 'cuto', p_user_id);
      v_sig_id := v_sig ->> 'id';
    END IF;
  END IF;

  INSERT INTO discovery_candidates (kind, agent_key_id, submitted_by, status, skip_reason, why_fits, source_url,
    company, domain, domain_norm, signal, signal_id, brand_lead_id)
  VALUES ('brand', p_key_id, p_user_id, coalesce(v_status, 'skipped'), v_skip, btrim(p ->> 'why_fits'), btrim(p ->> 'source_url'),
    btrim(p ->> 'company'), btrim(p ->> 'domain'), v_dom, CASE WHEN jsonb_typeof(p -> 'signal') = 'object' THEN p -> 'signal' END, v_sig_id,
    CASE WHEN v_skip IS NULL THEN v_brand.lead_id END)
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('id', v_row.id, 'status', v_row.status, 'skip_reason', v_row.skip_reason,
                            'brand_lead_id', v_row.brand_lead_id, 'signal_id', v_row.signal_id);
END;
$$;

-- ── The Check queue ───────────────────────────────────────────────────────────

-- A person takes a waiting creator candidate for 30 minutes. Their own claim
-- is renewed; someone else's live claim answers outreach_discovery_taken.
CREATE OR REPLACE FUNCTION outreach_discovery_claim(p_id VARCHAR, p_user_id VARCHAR) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v_row discovery_candidates%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM discovery_candidates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR v_row.kind <> 'creator' THEN RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_id; END IF;
  IF v_row.status <> 'pending_check' THEN RAISE EXCEPTION 'outreach_discovery_closed' USING DETAIL = v_row.status; END IF;
  IF v_row.claimed_by IS NOT NULL AND v_row.claimed_by <> p_user_id AND v_row.claim_expires_at > now() THEN
    RAISE EXCEPTION 'outreach_discovery_taken' USING DETAIL = v_row.claimed_by;
  END IF;
  UPDATE discovery_candidates SET claimed_by = p_user_id, claim_expires_at = now() + interval '30 minutes', updated_at = now()
   WHERE id = p_id RETURNING * INTO v_row;
  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION outreach_discovery_release(p_id VARCHAR, p_user_id VARCHAR) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v_row discovery_candidates%ROWTYPE;
BEGIN
  UPDATE discovery_candidates SET claimed_by = NULL, claim_expires_at = NULL, updated_at = now()
   WHERE id = p_id AND status = 'pending_check' AND claimed_by = p_user_id RETURNING * INTO v_row;
  RETURN to_jsonb(v_row);
END;
$$;

-- Passes the check: a Found creator lead (list creators_cuto) owned by
-- p_owner, with what the person saw in extra (the noted video, last upload,
-- the presenter's first name, where the email was found), plus the brand
-- sightings they recorded on the page (each its own savepoint: a sighting
-- that can't go in is reported, never fails the pass). p (checked by the
-- API, validateCheck()): { name, country, email, email_found_on,
-- email_found_url, first_name, last_upload_on, noted_video_url,
-- noted_video_title, presenter_real, fake_engagement, niche_fit, note,
-- sightings: [{brand_name, brand_domain, content_url, platform, seen_on,
-- evidence_type, note}] }. The lead's own triggers check duplicates and
-- the do-not-contact list again. Moves the request's found count.
CREATE OR REPLACE FUNCTION outreach_discovery_pass(p_id VARCHAR, p_user_id VARCHAR, p JSONB, p_owner VARCHAR) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_row discovery_candidates%ROWTYPE;
  v_lead outreach_creators%ROWTYPE;
  v_email TEXT := nullif(btrim(coalesce(p ->> 'email', '')), '');
  v_extra JSONB;
  v_s JSONB;
  v_res JSONB;
  v_sightings JSONB := '[]'::jsonb;
  v_check JSONB;
BEGIN
  SELECT * INTO v_row FROM discovery_candidates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR v_row.kind <> 'creator' THEN RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_id; END IF;
  IF v_row.status <> 'pending_check' THEN RAISE EXCEPTION 'outreach_discovery_closed' USING DETAIL = v_row.status; END IF;
  IF v_row.claimed_by IS DISTINCT FROM p_user_id OR coalesce(v_row.claim_expires_at, '-infinity'::timestamptz) <= now() THEN
    RAISE EXCEPTION 'outreach_discovery_not_claimed';
  END IF;
  IF outreach_creator_blocked(NULL, v_row.channel_url_norm) THEN RAISE EXCEPTION 'outreach_blocked'; END IF;

  v_extra := jsonb_strip_nulls(jsonb_build_object(
    'noted_video_url', p ->> 'noted_video_url',
    'noted_video_title', p ->> 'noted_video_title',
    'first_name', nullif(btrim(coalesce(p ->> 'first_name', '')), ''),
    'last_upload_on', p ->> 'last_upload_on',
    'email_found_on', CASE WHEN v_email IS NOT NULL THEN p ->> 'email_found_on' END,
    'email_found_url', CASE WHEN v_email IS NOT NULL THEN p ->> 'email_found_url' END,
    'discovery_candidate_id', v_row.id,
    'discovery_source_url', v_row.source_url,
    'discovery_flags', v_row.flags,
    'big_creator', CASE WHEN v_row.big_creator THEN true END));

  INSERT INTO outreach_creators (name, platform, profile_url, niche, country, email, owner_user_id, assigned_at, assigned_by,
                                 source, extra, notes)
  VALUES (coalesce(nullif(btrim(coalesce(p ->> 'name', '')), ''), v_row.name), v_row.platform, v_row.channel_url, v_row.niche,
          nullif(p ->> 'country', ''), v_email, p_owner, CASE WHEN p_owner IS NOT NULL THEN now() END,
          CASE WHEN p_owner IS NOT NULL THEN p_user_id END,
          'cuto_discovery', v_extra, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 2000))
  RETURNING * INTO v_lead;

  FOR v_s IN SELECT * FROM jsonb_array_elements(coalesce(p -> 'sightings', '[]'::jsonb)) LOOP
    BEGIN
      v_res := outreach_brand_sighting_add(NULL, v_s ->> 'brand_name', v_s ->> 'brand_domain', v_lead.lead_id,
                 v_s ->> 'content_url', v_s ->> 'platform', (v_s ->> 'seen_on')::date, v_s ->> 'evidence_type',
                 v_s ->> 'note', 'person', p_user_id, NULL, NULL);
      v_sightings := v_sightings || jsonb_build_object('ok', true, 'brand_lead_id', v_res ->> 'brand_lead_id',
                                                       'brand_created', v_res -> 'brand_created');
    EXCEPTION WHEN others THEN
      v_sightings := v_sightings || jsonb_build_object('ok', false, 'brand_domain', v_s ->> 'brand_domain', 'error', SQLERRM);
    END;
  END LOOP;

  v_check := jsonb_strip_nulls(jsonb_build_object(
    'presenter_real', p -> 'presenter_real', 'fake_engagement', p -> 'fake_engagement', 'niche_fit', p -> 'niche_fit',
    'last_upload_on', p ->> 'last_upload_on', 'noted_video_url', p ->> 'noted_video_url',
    'noted_video_title', p ->> 'noted_video_title', 'sightings', v_sightings, 'note', p ->> 'note'));
  UPDATE discovery_candidates SET status = 'passed', creator_lead_id = v_lead.lead_id, checked_by = p_user_id, checked_at = now(),
    check_result = v_check, claimed_by = NULL, claim_expires_at = NULL, updated_at = now()
   WHERE id = p_id;

  IF v_row.request_id IS NOT NULL THEN
    UPDATE creator_requests SET found = found + 1, updated_at = now(),
      status = CASE WHEN found + 1 >= needed THEN 'filled' ELSE status END,
      filled_at = CASE WHEN found + 1 >= needed THEN now() ELSE filled_at END
     WHERE id = v_row.request_id AND status = 'open';
  END IF;
  RETURN jsonb_build_object('lead_id', v_lead.lead_id, 'owner_user_id', v_lead.owner_user_id, 'sightings', v_sightings);
END;
$$;

-- Fails the check with a reason. The email Cuto sent is cleared (never kept
-- for someone we won't contact); the channel stays, so the same suggestion
-- is skipped for 12 months (failed_before).
CREATE OR REPLACE FUNCTION outreach_discovery_fail(p_id VARCHAR, p_user_id VARCHAR, p_reason VARCHAR, p_note TEXT, p_check JSONB) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v_row discovery_candidates%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM discovery_candidates WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR v_row.kind <> 'creator' THEN RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_id; END IF;
  IF v_row.status <> 'pending_check' THEN RAISE EXCEPTION 'outreach_discovery_closed' USING DETAIL = v_row.status; END IF;
  IF v_row.claimed_by IS DISTINCT FROM p_user_id OR coalesce(v_row.claim_expires_at, '-infinity'::timestamptz) <= now() THEN
    RAISE EXCEPTION 'outreach_discovery_not_claimed';
  END IF;
  UPDATE discovery_candidates SET status = 'failed', fail_reason = p_reason, fail_note = nullif(btrim(coalesce(p_note, '')), ''),
    check_result = p_check, checked_by = p_user_id, checked_at = now(), claimed_by = NULL, claim_expires_at = NULL,
    email = NULL, email_norm = NULL, email_found_on = NULL, email_found_url = NULL, updated_at = now()
   WHERE id = p_id RETURNING * INTO v_row;
  RETURN to_jsonb(v_row);
END;
$$;

-- Daily: candidates that never became leads (skipped, failed) go after 12
-- months; a passed one goes with its lead (ON DELETE CASCADE). Returns the
-- number deleted.
CREATE OR REPLACE FUNCTION outreach_discovery_retention() RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE v_n INTEGER;
BEGIN
  DELETE FROM discovery_candidates
   WHERE status IN ('skipped', 'failed') AND coalesce(checked_at, created_at) < now() - interval '12 months';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

-- ── Sending: the blocker and the queues ───────────────────────────────────────

-- Why a send can never go (it is then cancelled), or null.
CREATE OR REPLACE FUNCTION outreach_send_blocker(p_send outreach_sends) RETURNS TEXT
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_dom TEXT := split_part(p_send.to_email_norm, '@', 2);
  v_lead RECORD;
  v_contact RECORD;
BEGIN
  IF EXISTS (SELECT 1 FROM outreach_dnc d
             WHERE (d.key_type = 'email' AND d.key_value = p_send.to_email_norm)
                OR (d.key_type = 'domain' AND d.key_value = v_dom)) THEN
    RETURN 'do_not_contact';
  END IF;
  IF EXISTS (SELECT 1 FROM outreach_key_hashes h WHERE h.key_type = 'email' AND h.key_hash = outreach_key_hash(p_send.to_email_norm)) THEN
    RETURN 'previously_removed';
  END IF;
  -- Personal domains (gmail and the like): brand contacts never. A creator's
  -- only when found on their own website, About page, link page or business
  -- line on their own site, with the page recorded (extra.email_found_on /
  -- email_found_url). Mirrors creatorEmailProblem() in src/lib/outreach/sending.ts.
  IF p_send.stream = 'brand' AND outreach_personal_email_domain(v_dom) THEN RETURN 'personal_email'; END IF;

  IF p_send.stream = 'brand' THEN
    SELECT lead_id, status, deleted_at, domain_norm INTO v_lead FROM outreach_brands WHERE lead_id = p_send.brand_lead_id;
    IF NOT FOUND OR v_lead.deleted_at IS NOT NULL THEN RETURN 'lead_deleted'; END IF;
    IF EXISTS (SELECT 1 FROM outreach_dnc d WHERE d.key_type = 'domain' AND d.key_value = v_lead.domain_norm) THEN RETURN 'do_not_contact'; END IF;
    IF v_lead.status IN ('replied', 'call_booked', 'won', 'not_interested', 'opted_out') THEN RETURN 'company_' || v_lead.status; END IF;
    IF EXISTS (SELECT 1 FROM outreach_brand_contacts c WHERE c.lead_id = p_send.brand_lead_id
               AND c.status IN ('replied', 'bounced', 'opted_out', 'not_interested')) THEN
      RETURN 'company_stopped';
    END IF;
    SELECT status, deleted_at INTO v_contact FROM outreach_brand_contacts WHERE id = p_send.contact_id;
    IF NOT FOUND OR v_contact.deleted_at IS NOT NULL THEN RETURN 'contact_removed'; END IF;
    IF p_send.kind = 'first' AND v_contact.status <> 'found' THEN RETURN 'already_contacted'; END IF;
    IF p_send.kind = 'follow_up' AND v_contact.status <> 'contacted' THEN RETURN 'not_due'; END IF;
  ELSE
    SELECT lead_id, status, deleted_at, profile_url_norm, extra INTO v_lead FROM outreach_creators WHERE lead_id = p_send.creator_lead_id;
    IF NOT FOUND OR v_lead.deleted_at IS NOT NULL THEN RETURN 'lead_deleted'; END IF;
    IF EXISTS (SELECT 1 FROM outreach_dnc d WHERE d.key_type = 'profile_url' AND d.key_value = v_lead.profile_url_norm) THEN RETURN 'do_not_contact'; END IF;
    IF outreach_personal_email_domain(v_dom)
       AND NOT (coalesce(v_lead.extra ->> 'email_found_on', '') IN ('about_page', 'website', 'link_page', 'own_website', 'own_site_business_line')
                AND coalesce(v_lead.extra ->> 'email_found_url', '') ~* '^https://[^[:space:]/]+\.[^[:space:]]+') THEN
      RETURN 'personal_email_no_source';
    END IF;
    IF outreach_creator_blocked(v_lead.lead_id, v_lead.profile_url_norm) THEN RETURN 'creator_blocked'; END IF;
    IF v_lead.status IN ('replied', 'signed_up', 'not_interested', 'opted_out', 'bounced') THEN RETURN 'creator_' || v_lead.status; END IF;
    IF p_send.kind = 'first' AND v_lead.status <> 'found' THEN RETURN 'already_contacted'; END IF;
    IF p_send.kind = 'follow_up' AND v_lead.status <> 'contacted' THEN RETURN 'not_due'; END IF;
  END IF;
  RETURN NULL;
END;
$$;

-- The brand queue, as in outreach_sending_migration.sql, with the cuto list.
CREATE OR REPLACE FUNCTION outreach_send_queue(p_limit INTEGER, p_offset INTEGER, p_ready_only BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_result JSONB;
BEGIN
  WITH per_kind AS (
    SELECT s.lead_id, s.kind,
           max(outreach_brand_signal_points(s.kind, coalesce(s.event_on, s.seen_on), v_today)) AS points,
           max(coalesce(s.event_on, s.seen_on)) AS latest_on
    FROM brand_signals s WHERE s.removed_at IS NULL GROUP BY s.lead_id, s.kind
  ), scored AS (
    SELECT lead_id, sum(points)::integer AS score, max(latest_on) AS latest_on FROM per_kind GROUP BY lead_id
  ), pool AS (
    SELECT b.lead_id, b.company, b.domain, b.website, b.country, b.list,
           coalesce(sc.score, 0) AS score, sc.latest_on,
           (SELECT jsonb_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'title', c.title,
                                      'email', c.email, 'email_norm', c.email_norm, 'role_tag', c.role_tag)
            FROM outreach_brand_contacts c
            WHERE c.lead_id = b.lead_id AND c.deleted_at IS NULL AND c.status = 'found' AND c.email_norm IS NOT NULL
              AND NOT outreach_personal_email_domain(split_part(c.email_norm, '@', 2))
              AND NOT EXISTS (SELECT 1 FROM outreach_dnc d WHERE (d.key_type = 'email' AND d.key_value = c.email_norm)
                              OR (d.key_type = 'domain' AND d.key_value = split_part(c.email_norm, '@', 2)))
              AND NOT EXISTS (SELECT 1 FROM outreach_key_hashes h WHERE h.key_type = 'email' AND h.key_hash = outreach_key_hash(c.email_norm))
            ORDER BY CASE c.role_tag WHEN 'decision_maker' THEN 0 WHEN 'marketing' THEN 1 WHEN 'partnerships' THEN 2 ELSE 3 END,
                     c.is_primary DESC, c.created_at, c.id
            LIMIT 1) AS contact,
           (SELECT jsonb_build_object('id', s.id, 'kind', s.kind, 'source_url', s.source_url, 'evidence', s.evidence,
                                      'detail', s.detail, 'seen_on', s.seen_on, 'event_on', s.event_on,
                                      'platform', bs.platform, 'sighting_seen_on', bs.seen_on)
            FROM brand_signals s LEFT JOIN brand_sightings bs ON bs.id = s.sighting_id
            WHERE s.lead_id = b.lead_id AND s.removed_at IS NULL AND s.kind <> 'competitor_of'
              AND (outreach_brand_signal_points(s.kind, coalesce(s.event_on, s.seen_on), v_today) > 0
                   OR (s.kind = 'launch' AND coalesce(s.event_on, s.seen_on) > v_today - 180))
            ORDER BY CASE s.kind WHEN 'sponsors_creators' THEN 0 WHEN 'funding' THEN 1 WHEN 'launch' THEN 2 WHEN 'ai_saas_fit' THEN 3 WHEN 'yc' THEN 4 ELSE 9 END,
                     coalesce(s.event_on, s.seen_on) DESC, s.id
            LIMIT 1) AS line,
           (SELECT jsonb_build_object('outcome', f.outcome, 'category', f.category, 'decision', f.decision, 'checked_on', f.checked_on)
            FROM brand_fit_checks f WHERE f.lead_id = b.lead_id ORDER BY f.created_at DESC LIMIT 1) AS fit
    FROM outreach_brands b
    LEFT JOIN scored sc ON sc.lead_id = b.lead_id
    WHERE b.deleted_at IS NULL AND b.status = 'found' AND b.list IN ('yc', 'apollo', 'sponsor', 'cuto', 'manual')
      AND NOT EXISTS (SELECT 1 FROM outreach_dnc d WHERE d.key_type = 'domain' AND d.key_value = b.domain_norm)
      AND NOT EXISTS (SELECT 1 FROM outreach_sends o WHERE o.brand_lead_id = b.lead_id)
  ), shaped AS (
    SELECT p.*,
      CASE
        WHEN p.contact IS NULL THEN 'no_work_email'
        WHEN p.fit IS NOT NULL AND (p.fit ->> 'decision' = 'confirmed_not_fit'
             OR (p.fit ->> 'outcome' = 'not_fit' AND coalesce(p.fit ->> 'decision', '') <> 'marked_fit')) THEN 'not_fit'
        WHEN p.line IS NULL THEN 'no_line'
        ELSE NULL END AS waiting
    FROM pool p
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM shaped WHERE waiting IS DISTINCT FROM 'no_work_email'),
    'ready', (SELECT count(*) FROM shaped WHERE waiting IS NULL),
    'waiting', (SELECT coalesce(jsonb_object_agg(w, n), '{}'::jsonb) FROM (SELECT waiting AS w, count(*) AS n FROM shaped WHERE waiting IS NOT NULL GROUP BY waiting) x),
    'items', coalesce((
      SELECT jsonb_agg(to_jsonb(q) ORDER BY q.score DESC, q.latest_on DESC NULLS LAST, q.lead_id)
      FROM (SELECT * FROM shaped
            WHERE waiting IS DISTINCT FROM 'no_work_email' AND (NOT coalesce(p_ready_only, false) OR waiting IS NULL)
            ORDER BY score DESC, latest_on DESC NULLS LAST, lead_id
            LIMIT least(greatest(coalesce(p_limit, 50), 1), 500) OFFSET greatest(coalesce(p_offset, 0), 0)) q), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END;
$fn$;

-- The creator queue for the creator first email (template C1): Found
-- creators with an email we may write to (not on the do-not-contact list,
-- no fingerprint, not blocked, a personal domain only with its source page
-- recorded) and no email drafted or sent yet, oldest first. A creator waits
-- with a reason instead of being drafted: no noted video (link and title),
-- no first name, no niche. Every list, not only creators_cuto.
CREATE OR REPLACE FUNCTION outreach_send_creator_queue(p_limit INTEGER) RETURNS JSONB
LANGUAGE plpgsql STABLE AS $fn$
DECLARE v_result JSONB;
BEGIN
  WITH pool AS (
    SELECT c.lead_id, c.name, c.niche, c.country, c.email, c.email_norm, c.list, c.created_at,
           nullif(btrim(coalesce(c.extra ->> 'first_name', '')), '') AS first_name,
           nullif(btrim(coalesce(c.extra ->> 'noted_video_url', '')), '') AS noted_video_url,
           nullif(btrim(coalesce(c.extra ->> 'noted_video_title', '')), '') AS noted_video_title
    FROM outreach_creators c
    WHERE c.deleted_at IS NULL AND c.status = 'found' AND c.email_norm IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM outreach_sends o WHERE o.creator_lead_id = c.lead_id)
      AND NOT outreach_creator_blocked(c.lead_id, c.profile_url_norm)
      AND NOT EXISTS (SELECT 1 FROM outreach_dnc d WHERE (d.key_type = 'email' AND d.key_value = c.email_norm)
                      OR (d.key_type = 'domain' AND d.key_value = split_part(c.email_norm, '@', 2))
                      OR (d.key_type = 'profile_url' AND d.key_value = c.profile_url_norm))
      AND NOT EXISTS (SELECT 1 FROM outreach_key_hashes h WHERE h.key_type = 'email' AND h.key_hash = outreach_key_hash(c.email_norm))
      AND (NOT outreach_personal_email_domain(split_part(c.email_norm, '@', 2))
           OR (coalesce(c.extra ->> 'email_found_on', '') IN ('about_page', 'website', 'link_page', 'own_website', 'own_site_business_line')
               AND coalesce(c.extra ->> 'email_found_url', '') ~* '^https://[^[:space:]/]+\.[^[:space:]]+'))
  ), shaped AS (
    SELECT p.*,
      CASE
        WHEN p.noted_video_url IS NULL OR p.noted_video_title IS NULL THEN 'no_video'
        WHEN p.first_name IS NULL THEN 'no_first_name'
        WHEN p.niche IS NULL OR btrim(p.niche) = '' THEN 'no_niche'
        ELSE NULL END AS waiting
    FROM pool p
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM shaped),
    'ready', (SELECT count(*) FROM shaped WHERE waiting IS NULL),
    'waiting', (SELECT coalesce(jsonb_object_agg(w, n), '{}'::jsonb) FROM (SELECT waiting AS w, count(*) AS n FROM shaped WHERE waiting IS NOT NULL GROUP BY waiting) x),
    'items', coalesce((
      SELECT jsonb_agg(to_jsonb(q) ORDER BY q.created_at, q.lead_id)
      FROM (SELECT lead_id, name, niche, country, email, email_norm, list, first_name, noted_video_url, noted_video_title, created_at
            FROM shaped WHERE waiting IS NULL ORDER BY created_at, lead_id
            LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)) q), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END;
$fn$;

-- ── Grants ────────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION outreach_schema_version() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_discovery_platform_host(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_list_from_source(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_set_list(VARCHAR, TEXT[], VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_discovery_submit(TEXT, JSONB, VARCHAR, VARCHAR, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_discovery_claim(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_discovery_release(VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_discovery_pass(VARCHAR, VARCHAR, JSONB, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_discovery_fail(VARCHAR, VARCHAR, VARCHAR, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_discovery_retention() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_blocker(outreach_sends) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_queue(INTEGER, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_creator_queue(INTEGER) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION outreach_schema_version() TO service_role;
GRANT EXECUTE ON FUNCTION outreach_discovery_platform_host(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_list_from_source(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_set_list(VARCHAR, TEXT[], VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_discovery_submit(TEXT, JSONB, VARCHAR, VARCHAR, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_discovery_claim(VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_discovery_release(VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_discovery_pass(VARCHAR, VARCHAR, JSONB, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_discovery_fail(VARCHAR, VARCHAR, VARCHAR, TEXT, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_discovery_retention() TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_blocker(outreach_sends) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_queue(INTEGER, INTEGER, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_creator_queue(INTEGER) TO service_role;

NOTIFY pgrst, 'reload schema';
