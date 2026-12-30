-- Brand signals, brand sightings and the "top brands to contact" list.
-- Schema version 25 (features.brandSignals). Run after
-- outreach_creator_block_migration.sql (schema 24); it stops when that one has
-- not run.
--
-- A signal is one sourced fact about a brand that says it is worth emailing.
-- Every signal has a public source URL and the date it was seen; nothing here
-- guesses or derives a signal. Kinds (scored by outreach_brand_signal_points(),
-- mirrored by signalPoints() in src/lib/outreach/brand-signals.ts: change both):
--   sponsors_creators  only from a brand sighting (below), 40 points for 180 days
--   competitor_of      a direct competitor of a brand we work with (Client
--                      Database stage active / past, or status won), 25 for 365 days
--   funding            a raise, dated by its announcement (event_on), 20 for 180 days
--   ai_saas_fit        the brand's own site shows an AI / SaaS / dev product, 15 for 365 days
--   yc                 a Y Combinator company page, 10, no expiry
--   launch             a product launch (event_on): first-line material for
--                      the brand email, 0 points
-- Each kind counts once per brand (its best row). Removed rows never count.
--
--   brand_sightings: a brand seen paying a creator, recorded by a person (or
--     Cuto) from the public page itself: the creator lead, the video / post
--     URL, the date seen and the evidence type (YouTube "Includes paid
--     promotion" label, #ad / #sponsored, "sponsored by", a sponsor link or
--     creator code, the Instagram / TikTok "Paid partnership" label). YouTube
--     API fields only point to videos worth opening; a sighting is never
--     made from them. Adding one also adds its sponsors_creators signal in
--     the same transaction. Hard-deleting or erasing the creator lead takes
--     its sightings (and their signals) with it (ON DELETE CASCADE).
--   brand_signals: one row per signal; sponsors_creators rows always point
--     to their sighting, the other kinds never do.
--   outreach_brand_sighting_add(): finds the brand by lead id or normalised
--     domain, or adds it as a Found brand on the sponsor list (source
--     sponsor_brands_sighting, unassigned) when the domain is new. A domain on
--     the do-not-contact list, a removed brand's fingerprint or a deleted
--     brand stops it with a plain reason. Duplicate sightings (same brand and
--     content URL) answer the existing row.
--   outreach_brand_top(): the brands still at Found with a score above 0,
--     split into "ready" (at least one Found contact with a work email that
--     is not on the do-not-contact list) and "needs contacts". Personal email
--     domains (outreach_personal_email_domain(), mirrored by
--     isPersonalEmailDomain()) never count as ready.
--   yc backfill: a yc signal for every YC brand with an https extra.yc_url
--     (the YC directory page), dated the day the brand was added. Brands
--     without one get nothing: no URL is ever made up.
-- New tables: RLS on, service_role only. Idempotent.

DO $$
BEGIN
  IF outreach_schema_version() < 24 THEN
    RAISE EXCEPTION 'Run supabase/outreach_creator_block_migration.sql first (schema 24), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 25 $fn$;

-- ── Helpers ───────────────────────────────────────────────────────────────────

-- Mailbox providers people use for themselves. Mirrored by
-- PERSONAL_EMAIL_DOMAIN in src/lib/outreach/brand-signals.ts.
CREATE OR REPLACE FUNCTION outreach_personal_email_domain(p_domain TEXT) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT lower(btrim(coalesce(p_domain, ''))) ~
    '^(gmail\.com|googlemail\.com|msn\.com|icloud\.com|me\.com|aol\.com|qq\.com|163\.com|proton\.me|protonmail\.com|protonmail\.ch|(yahoo|hotmail|outlook|live)\.[a-z]{2,}(\.[a-z]{2,})?)$'
$fn$;

-- Content and source URLs: host lower-cased without www, path kept as it is
-- (video ids are case-sensitive), query and fragment dropped, except that a
-- YouTube watch link keeps its video id and youtu.be becomes youtube.com.
-- Mirrored by normContentUrl() in brand-signals.ts.
CREATE OR REPLACE FUNCTION outreach_norm_content_url(p_url TEXT) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE
  v TEXT := btrim(coalesce(p_url, ''));
  v_host TEXT;
  v_rest TEXT;
  v_path TEXT;
  v_id TEXT;
BEGIN
  v := regexp_replace(v, '^[a-zA-Z][a-zA-Z0-9+.-]*://', '');
  IF v = '' THEN RETURN NULL; END IF;
  v_host := lower(split_part(regexp_replace(v, '[/?#].*$', ''), ':', 1));
  v_host := regexp_replace(v_host, '^(www\.|m\.)', '');
  v_rest := substr(v, char_length(regexp_replace(v, '[/?#].*$', '')) + 1);
  v_path := regexp_replace(regexp_replace(v_rest, '[?#].*$', ''), '/+$', '');
  IF v_host = 'youtu.be' THEN
    RETURN 'youtube.com/watch?v=' || regexp_replace(v_path, '^/', '');
  END IF;
  IF v_host = 'youtube.com' AND v_path = '/watch' THEN
    v_id := substring(v_rest FROM '[?&]v=([A-Za-z0-9_-]+)');
    IF v_id IS NOT NULL THEN RETURN 'youtube.com/watch?v=' || v_id; END IF;
  END IF;
  RETURN v_host || v_path;
END;
$fn$;

-- Points for one signal on p_today (see the header). Mirrored by signalPoints().
CREATE OR REPLACE FUNCTION outreach_brand_signal_points(p_kind TEXT, p_dated DATE, p_today DATE) RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE
    WHEN p_kind = 'sponsors_creators' AND p_today - p_dated < 180 THEN 40
    WHEN p_kind = 'competitor_of'     AND p_today - p_dated < 365 THEN 25
    WHEN p_kind = 'funding'           AND p_today - p_dated < 180 THEN 20
    WHEN p_kind = 'ai_saas_fit'       AND p_today - p_dated < 365 THEN 15
    WHEN p_kind = 'yc' THEN 10
    ELSE 0 END
$fn$;

-- A brand we work with: a Client Database entry at stage active or past
-- (not removed), or the lead at won.
CREATE OR REPLACE FUNCTION outreach_brand_works_with_us(p_lead_id VARCHAR) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $fn$
  SELECT EXISTS (SELECT 1 FROM outreach_brands b WHERE b.lead_id = p_lead_id AND b.deleted_at IS NULL AND b.status = 'won')
      OR EXISTS (SELECT 1 FROM outreach_brand_db d WHERE d.lead_id = p_lead_id AND d.removed_at IS NULL AND d.stage IN ('active', 'past'))
$fn$;

-- ── Tables ────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS brand_sightings (
  id               VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  brand_lead_id    VARCHAR(255) NOT NULL REFERENCES outreach_brands(lead_id) ON DELETE CASCADE,
  brand_name       VARCHAR(255) NOT NULL CHECK (char_length(btrim(brand_name)) BETWEEN 1 AND 255),
  brand_domain     TEXT, -- normalised, as outreach_norm_domain() makes it
  creator_lead_id  VARCHAR(255) NOT NULL REFERENCES outreach_creators(lead_id) ON DELETE CASCADE,
  content_url      TEXT NOT NULL CHECK (content_url ~ '^https://[^/[:space:]]+\.[^/[:space:]]+' AND char_length(content_url) <= 1000),
  content_url_norm TEXT NOT NULL,
  platform         VARCHAR(20) NOT NULL CHECK (platform IN ('youtube', 'instagram', 'tiktok', 'twitter', 'linkedin', 'other')),
  seen_on          DATE NOT NULL,
  evidence_type    VARCHAR(30) NOT NULL CHECK (evidence_type IN (
                     'yt_paid_label', 'ad_hashtag', 'sponsored_by', 'sponsor_link', 'creator_code', 'paid_partnership')),
  evidence_note    TEXT CHECK (char_length(evidence_note) <= 500),
  verified_via     VARCHAR(10) NOT NULL CHECK (verified_via IN ('person', 'cuto')),
  verified_by      VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at       TIMESTAMPTZ,
  removed_by       VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  remove_note      TEXT CHECK (char_length(remove_note) <= 500)
);
CREATE UNIQUE INDEX IF NOT EXISTS brand_sightings_active_idx ON brand_sightings (brand_lead_id, content_url_norm) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS brand_sightings_brand_idx ON brand_sightings (brand_lead_id, seen_on DESC);
CREATE INDEX IF NOT EXISTS brand_sightings_creator_idx ON brand_sightings (creator_lead_id);

ALTER TABLE brand_sightings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brand_sightings FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.brand_sightings TO service_role;

CREATE TABLE IF NOT EXISTS brand_signals (
  id              VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  lead_id         VARCHAR(255) NOT NULL REFERENCES outreach_brands(lead_id) ON DELETE CASCADE,
  kind            VARCHAR(30) NOT NULL CHECK (kind IN ('sponsors_creators', 'competitor_of', 'funding', 'ai_saas_fit', 'yc', 'launch')),
  source_url      TEXT NOT NULL CHECK (source_url ~ '^https://[^/[:space:]]+\.[^/[:space:]]+' AND char_length(source_url) <= 1000),
  source_url_norm TEXT NOT NULL,
  seen_on         DATE NOT NULL,               -- the day someone read the source
  event_on        DATE,                        -- funding / launch: the date the source gives
  evidence        TEXT NOT NULL CHECK (char_length(btrim(evidence)) BETWEEN 1 AND 500), -- what the page says
  detail          JSONB NOT NULL DEFAULT '{}'::jsonb, -- per kind, checked by the API (validateSignal())
  sighting_id     VARCHAR(255) REFERENCES brand_sightings(id) ON DELETE CASCADE,
  added_via       VARCHAR(10) NOT NULL CHECK (added_via IN ('person', 'cuto', 'backfill', 'agent')),
  added_by        VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at      TIMESTAMPTZ,
  removed_by      VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  remove_note     TEXT CHECK (char_length(remove_note) <= 500),
  CHECK ((kind = 'sponsors_creators') = (sighting_id IS NOT NULL)),
  CHECK (kind NOT IN ('funding', 'launch') OR event_on IS NOT NULL),
  CHECK (event_on IS NULL OR event_on <= seen_on)
);
CREATE UNIQUE INDEX IF NOT EXISTS brand_signals_active_idx ON brand_signals (lead_id, kind, source_url_norm) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS brand_signals_lead_idx ON brand_signals (lead_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS brand_signals_sighting_idx ON brand_signals (sighting_id) WHERE sighting_id IS NOT NULL;

ALTER TABLE brand_signals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brand_signals FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.brand_signals TO service_role;

-- ── Writes ────────────────────────────────────────────────────────────────────

-- Adds one signal (any kind but sponsors_creators, which comes from a
-- sighting). The API validated the values (validateSignal()); this checks the
-- brand, the dates and the competitor, and answers an existing active row with
-- the same kind and source as { duplicate: true }.
CREATE OR REPLACE FUNCTION outreach_brand_signal_add(
  p_lead_id VARCHAR, p_kind VARCHAR, p_source_url TEXT, p_seen_on DATE, p_event_on DATE,
  p_evidence TEXT, p_detail JSONB, p_via VARCHAR, p_user_id VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_norm TEXT := outreach_norm_content_url(p_source_url);
  v_row brand_signals%ROWTYPE;
  v_other VARCHAR;
BEGIN
  IF p_kind NOT IN ('competitor_of', 'funding', 'ai_saas_fit', 'yc', 'launch') THEN
    RAISE EXCEPTION 'outreach_signal_bad_kind' USING DETAIL = coalesce(p_kind, '');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM outreach_brands WHERE lead_id = p_lead_id) THEN
    RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_lead_id;
  END IF;
  IF EXISTS (SELECT 1 FROM outreach_brands WHERE lead_id = p_lead_id AND deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'outreach_deleted' USING DETAIL = p_lead_id;
  END IF;
  IF p_seen_on IS NULL OR p_seen_on > v_today OR (p_event_on IS NOT NULL AND p_event_on > p_seen_on) THEN
    RAISE EXCEPTION 'outreach_signal_bad_date';
  END IF;
  IF p_kind = 'competitor_of' THEN
    v_other := p_detail ->> 'competitor_of';
    IF v_other IS NULL OR v_other = p_lead_id OR NOT outreach_brand_works_with_us(v_other) THEN
      RAISE EXCEPTION 'outreach_signal_not_client' USING DETAIL = coalesce(v_other, '');
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('brand_signal:' || p_lead_id));
  SELECT * INTO v_row FROM brand_signals
   WHERE lead_id = p_lead_id AND kind = p_kind AND source_url_norm = v_norm AND removed_at IS NULL;
  IF FOUND THEN RETURN to_jsonb(v_row) || jsonb_build_object('duplicate', true); END IF;

  INSERT INTO brand_signals (lead_id, kind, source_url, source_url_norm, seen_on, event_on, evidence, detail, added_via, added_by)
  VALUES (p_lead_id, p_kind, btrim(p_source_url), v_norm, p_seen_on, p_event_on, btrim(p_evidence), coalesce(p_detail, '{}'::jsonb), p_via, p_user_id)
  RETURNING * INTO v_row;
  RETURN to_jsonb(v_row) || jsonb_build_object('duplicate', false);
END;
$$;

-- Adds one sighting and its sponsors_creators signal. p_brand_lead_id, else
-- the brand by normalised domain, else a new Found brand on the sponsor list.
-- Answers { sighting, signal, brand_lead_id, brand_created, duplicate }.
CREATE OR REPLACE FUNCTION outreach_brand_sighting_add(
  p_brand_lead_id VARCHAR, p_brand_name TEXT, p_brand_domain TEXT, p_creator_lead_id VARCHAR,
  p_content_url TEXT, p_platform VARCHAR, p_seen_on DATE, p_evidence_type VARCHAR, p_note TEXT,
  p_via VARCHAR, p_user_id VARCHAR
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_domain TEXT := outreach_norm_domain(p_brand_domain);
  v_norm TEXT := outreach_norm_content_url(p_content_url);
  v_brand outreach_brands%ROWTYPE;
  v_created BOOLEAN := false;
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
      INSERT INTO outreach_brands (company, domain, website, source, owner_user_id)
      VALUES (btrim(p_brand_name), v_domain, 'https://' || v_domain, 'sponsor_brands_sighting', NULL)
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
                               platform, seen_on, evidence_type, evidence_note, verified_via, verified_by)
  VALUES (v_brand.lead_id, btrim(p_brand_name), coalesce(v_domain, v_brand.domain_norm), p_creator_lead_id, btrim(p_content_url), v_norm,
          p_platform, p_seen_on, p_evidence_type, nullif(btrim(coalesce(p_note, '')), ''), p_via, p_user_id)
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

-- Removes a signal (soft). A sponsors_creators signal goes with its sighting
-- only (outreach_brand_sighting_remove()).
CREATE OR REPLACE FUNCTION outreach_brand_signal_remove(p_id VARCHAR, p_user_id VARCHAR, p_note TEXT) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v_row brand_signals%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM brand_signals WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_signal_not_found' USING DETAIL = p_id; END IF;
  IF v_row.kind = 'sponsors_creators' THEN RAISE EXCEPTION 'outreach_signal_from_sighting' USING DETAIL = p_id; END IF;
  IF v_row.removed_at IS NOT NULL THEN RETURN to_jsonb(v_row); END IF;
  UPDATE brand_signals SET removed_at = now(), removed_by = p_user_id, remove_note = nullif(btrim(coalesce(p_note, '')), '')
   WHERE id = p_id RETURNING * INTO v_row;
  RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION outreach_brand_sighting_remove(p_id VARCHAR, p_user_id VARCHAR, p_note TEXT) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v_row brand_sightings%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM brand_sightings WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_signal_not_found' USING DETAIL = p_id; END IF;
  IF v_row.removed_at IS NOT NULL THEN RETURN to_jsonb(v_row); END IF;
  UPDATE brand_sightings SET removed_at = now(), removed_by = p_user_id, remove_note = nullif(btrim(coalesce(p_note, '')), '')
   WHERE id = p_id RETURNING * INTO v_row;
  UPDATE brand_signals SET removed_at = now(), removed_by = p_user_id, remove_note = 'Sighting removed'
   WHERE sighting_id = p_id AND removed_at IS NULL;
  RETURN to_jsonb(v_row);
END;
$$;

-- ── The top list ──────────────────────────────────────────────────────────────

-- p: { limit 1..100 (30), view 'ready' | 'needs_contacts' | 'all' ('ready'),
--      owner (a user id: only that person's brands), lists (default
--      apollo / yc / sponsor / manual) }.
-- Answers { ready_total, needs_contacts_total, items: [{ lead_id, company,
-- domain, list, country, owner_user_id, score, latest_on, work_contacts,
-- personal_contacts, kinds: [{ kind, points }] }] }, highest score first, then
-- the newest signal, then the lead id.
CREATE OR REPLACE FUNCTION outreach_brand_top(p JSONB) RETURNS JSONB
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_limit INTEGER := least(greatest(coalesce(nullif(p ->> 'limit', '')::integer, 30), 1), 100);
  v_view TEXT := coalesce(nullif(p ->> 'view', ''), 'ready');
  v_owner TEXT := nullif(p ->> 'owner', '');
  v_lists TEXT[] := coalesce(nullif(outreach_jsonb_texts(p -> 'lists'), '{}'), ARRAY['apollo', 'yc', 'sponsor', 'manual']);
  v_result JSONB;
BEGIN
  WITH per_kind AS (
    SELECT s.lead_id, s.kind,
           max(outreach_brand_signal_points(s.kind, coalesce(s.event_on, s.seen_on), v_today)) AS points,
           max(coalesce(s.event_on, s.seen_on)) AS latest_on
    FROM brand_signals s
    WHERE s.removed_at IS NULL
    GROUP BY s.lead_id, s.kind
  ), scored AS (
    SELECT lead_id, sum(points)::integer AS score, max(latest_on) AS latest_on,
           jsonb_agg(jsonb_build_object('kind', kind, 'points', points) ORDER BY points DESC, kind) AS kinds
    FROM per_kind GROUP BY lead_id HAVING sum(points) > 0
  ), cand AS (
    SELECT b.lead_id, b.company, b.domain, b.list, b.country, b.owner_user_id, sc.score, sc.latest_on, sc.kinds,
      (SELECT count(*) FROM outreach_brand_contacts c
        WHERE c.lead_id = b.lead_id AND c.deleted_at IS NULL AND c.status = 'found' AND c.email_norm IS NOT NULL
          AND NOT outreach_personal_email_domain(split_part(c.email_norm, '@', 2))
          AND NOT EXISTS (SELECT 1 FROM outreach_dnc d
                          WHERE (d.key_type = 'email' AND d.key_value = c.email_norm)
                             OR (d.key_type = 'domain' AND d.key_value = split_part(c.email_norm, '@', 2))))::integer AS work_contacts,
      (SELECT count(*) FROM outreach_brand_contacts c
        WHERE c.lead_id = b.lead_id AND c.deleted_at IS NULL AND c.status = 'found' AND c.email_norm IS NOT NULL
          AND outreach_personal_email_domain(split_part(c.email_norm, '@', 2)))::integer AS personal_contacts
    FROM outreach_brands b
    JOIN scored sc ON sc.lead_id = b.lead_id
    WHERE b.deleted_at IS NULL AND b.status = 'found' AND b.list = ANY(v_lists)
      AND (v_owner IS NULL OR b.owner_user_id = v_owner)
      AND NOT EXISTS (SELECT 1 FROM outreach_dnc d WHERE d.key_type = 'domain' AND d.key_value = b.domain_norm)
  )
  SELECT jsonb_build_object(
    'ready_total', (SELECT count(*) FROM cand WHERE work_contacts > 0),
    'needs_contacts_total', (SELECT count(*) FROM cand WHERE work_contacts = 0),
    'items', coalesce((
      SELECT jsonb_agg(to_jsonb(x) ORDER BY x.score DESC, x.latest_on DESC, x.lead_id)
      FROM (SELECT * FROM cand
            WHERE v_view = 'all' OR (v_view = 'ready' AND work_contacts > 0) OR (v_view = 'needs_contacts' AND work_contacts = 0)
            ORDER BY score DESC, latest_on DESC, lead_id
            LIMIT v_limit) x), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END;
$fn$;

-- ── YC backfill ───────────────────────────────────────────────────────────────
-- Only brands that carry their YC directory page. Re-running adds nothing new.
INSERT INTO brand_signals (lead_id, kind, source_url, source_url_norm, seen_on, evidence, added_via)
SELECT b.lead_id, 'yc', btrim(b.extra ->> 'yc_url'), outreach_norm_content_url(b.extra ->> 'yc_url'),
       (b.created_at AT TIME ZONE 'Asia/Karachi')::date, 'Listed in the Y Combinator company directory', 'backfill'
FROM outreach_brands b
WHERE b.list = 'yc' AND b.deleted_at IS NULL
  AND (b.extra ->> 'yc_url') ~ '^https://(www\.)?ycombinator\.com/companies/[^/[:space:]]+'
ON CONFLICT (lead_id, kind, source_url_norm) WHERE removed_at IS NULL DO NOTHING;

-- ── Grants ────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION outreach_personal_email_domain(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_norm_content_url(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_brand_signal_points(TEXT, DATE, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_brand_works_with_us(VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_brand_signal_add(VARCHAR, VARCHAR, TEXT, DATE, DATE, TEXT, JSONB, VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_brand_sighting_add(VARCHAR, TEXT, TEXT, VARCHAR, TEXT, VARCHAR, DATE, VARCHAR, TEXT, VARCHAR, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_brand_signal_remove(VARCHAR, VARCHAR, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_brand_sighting_remove(VARCHAR, VARCHAR, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_brand_top(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_schema_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_personal_email_domain(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_norm_content_url(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_brand_signal_points(TEXT, DATE, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_brand_works_with_us(VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_brand_signal_add(VARCHAR, VARCHAR, TEXT, DATE, DATE, TEXT, JSONB, VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_brand_sighting_add(VARCHAR, TEXT, TEXT, VARCHAR, TEXT, VARCHAR, DATE, VARCHAR, TEXT, VARCHAR, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_brand_signal_remove(VARCHAR, VARCHAR, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_brand_sighting_remove(VARCHAR, VARCHAR, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_brand_top(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_schema_version() TO service_role;

NOTIFY pgrst, 'reload schema';
