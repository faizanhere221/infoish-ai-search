-- Outreach: countries stored as ISO codes (schema version 18).
--
-- Run after outreach_field_sources_migration.sql (schema 17).
--
-- 1. outreach_country_code(text): a country name, short form or code → the
--    ISO 3166 alpha-2 code ("United States", "USA", "us" → "US"; "UK" →
--    "GB"), NULL when the text is not one country ("Unknown (searched USA)",
--    "Europe", "India and UK"). Mirrored by countryCode() in
--    src/lib/outreach/database.ts: change both together.
-- 2. outreach_country_entry(text): the same for a list entry that carries a
--    share ("United States 42%" → "US 42%", "UK (no %)" → "GB (no %)");
--    entries that don't start with one country stay as written.
--    outreach_country_of_entry(text) gives just the code (or NULL).
-- 3. Triggers so every write path stores codes: lead country (creators,
--    brands), partner countries, Client Database target countries, Creator
--    Database audience countries. Text that is not one country is kept as
--    written. The creator / brand trigger runs after the YouTube source
--    stamp (trigger names sort alphabetically), so the raw value still
--    decides whether the country came from the API.
-- 4. Backfill of existing rows (deleted ones too), without activity rows:
--    this is a format change, not an edit, so no field becomes "typed".
-- 5. Database search and "Who can get me creators in X" compare codes.
--
-- The screens show full names (countryName() in database.ts); the stored
-- value stays the code. Safe to run again: CREATE OR REPLACE, DROP TRIGGER
-- IF EXISTS, and the backfill only changes values that are not codes yet.

-- ── 0. Schema version ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 18 $fn$;

-- ── 1. Name / short form / code → ISO code ────────────────────────────────────
CREATE OR REPLACE FUNCTION outreach_country_code(p TEXT) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE
  v TEXT := lower(btrim(regexp_replace(coalesce(p, ''), '[.]', '', 'g')));
BEGIN
  v := regexp_replace(v, '\s+', ' ', 'g');
  v := regexp_replace(v, '^the ', '');
  IF v = '' THEN RETURN NULL; END IF;
  RETURN CASE v
    WHEN 'united states' THEN 'US' WHEN 'united states of america' THEN 'US' WHEN 'usa' THEN 'US' WHEN 'america' THEN 'US'
    WHEN 'united kingdom' THEN 'GB' WHEN 'uk' THEN 'GB' WHEN 'great britain' THEN 'GB' WHEN 'britain' THEN 'GB'
    WHEN 'england' THEN 'GB' WHEN 'scotland' THEN 'GB' WHEN 'wales' THEN 'GB'
    WHEN 'canada' THEN 'CA' WHEN 'australia' THEN 'AU' WHEN 'aus' THEN 'AU'
    WHEN 'germany' THEN 'DE' WHEN 'netherlands' THEN 'NL' WHEN 'holland' THEN 'NL'
    WHEN 'india' THEN 'IN' WHEN 'pakistan' THEN 'PK' WHEN 'singapore' THEN 'SG'
    WHEN 'indonesia' THEN 'ID' WHEN 'thailand' THEN 'TH' WHEN 'costa rica' THEN 'CR' WHEN 'japan' THEN 'JP'
    WHEN 'brazil' THEN 'BR' WHEN 'morocco' THEN 'MA' WHEN 'turkey' THEN 'TR' WHEN 'türkiye' THEN 'TR' WHEN 'turkiye' THEN 'TR'
    WHEN 'czech republic' THEN 'CZ' WHEN 'czechia' THEN 'CZ' WHEN 'luxembourg' THEN 'LU' WHEN 'kenya' THEN 'KE'
    WHEN 'switzerland' THEN 'CH' WHEN 'russia' THEN 'RU' WHEN 'slovakia' THEN 'SK' WHEN 'austria' THEN 'AT'
    WHEN 'bangladesh' THEN 'BD' WHEN 'nigeria' THEN 'NG' WHEN 'finland' THEN 'FI' WHEN 'france' THEN 'FR'
    WHEN 'spain' THEN 'ES' WHEN 'italy' THEN 'IT' WHEN 'poland' THEN 'PL' WHEN 'ireland' THEN 'IE'
    WHEN 'new zealand' THEN 'NZ' WHEN 'south africa' THEN 'ZA'
    WHEN 'united arab emirates' THEN 'AE' WHEN 'uae' THEN 'AE' WHEN 'saudi arabia' THEN 'SA' WHEN 'ksa' THEN 'SA'
    WHEN 'mexico' THEN 'MX' WHEN 'philippines' THEN 'PH' WHEN 'malaysia' THEN 'MY' WHEN 'vietnam' THEN 'VN'
    WHEN 'egypt' THEN 'EG' WHEN 'sweden' THEN 'SE' WHEN 'norway' THEN 'NO' WHEN 'denmark' THEN 'DK'
    WHEN 'belgium' THEN 'BE' WHEN 'portugal' THEN 'PT' WHEN 'romania' THEN 'RO' WHEN 'ukraine' THEN 'UA'
    WHEN 'israel' THEN 'IL' WHEN 'south korea' THEN 'KR' WHEN 'korea' THEN 'KR' WHEN 'china' THEN 'CN'
    WHEN 'hong kong' THEN 'HK' WHEN 'taiwan' THEN 'TW' WHEN 'argentina' THEN 'AR' WHEN 'colombia' THEN 'CO'
    WHEN 'chile' THEN 'CL' WHEN 'sri lanka' THEN 'LK' WHEN 'nepal' THEN 'NP' WHEN 'greece' THEN 'GR'
    WHEN 'hungary' THEN 'HU'
    ELSE CASE WHEN v ~ '^[a-z]{2}$' THEN upper(v) END
  END;
END;
$fn$;

-- The country part of a list entry: everything before a share, a dash,
-- colon, tilde or bracket ("US ~70%" → "US", "UK (no %)" → "UK").
CREATE OR REPLACE FUNCTION outreach_country_of_entry(p TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT outreach_country_code(btrim(regexp_replace(coalesce(p, ''), '\s*([-:~(]|[0-9]).*$', '')))
$fn$;

CREATE OR REPLACE FUNCTION outreach_country_entry(p TEXT) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE
  v_name TEXT := btrim(regexp_replace(coalesce(p, ''), '\s*([-:~(]|[0-9]).*$', ''));
  v_code TEXT := outreach_country_code(v_name);
BEGIN
  IF p IS NULL OR v_code IS NULL OR v_name = '' THEN RETURN p; END IF;
  RETURN v_code || substr(ltrim(p), length(v_name) + 1);
END;
$fn$;

CREATE OR REPLACE FUNCTION outreach_country_entries(p TEXT[]) RETURNS TEXT[]
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT CASE WHEN p IS NULL THEN NULL ELSE coalesce(
    (SELECT array_agg(outreach_country_entry(x) ORDER BY i) FROM unnest(p) WITH ORDINALITY AS t(x, i)), '{}') END
$fn$;

-- ── 2. Triggers: every write stores codes ─────────────────────────────────────
CREATE OR REPLACE FUNCTION outreach_lead_country_code() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.country IS NOT NULL THEN
    NEW.country := coalesce(outreach_country_code(NEW.country), NEW.country);
  END IF;
  RETURN NEW;
END;
$fn$;

-- "to_country_code" sorts after "stamp_youtube_sources": the stamp sees the raw value.
DROP TRIGGER IF EXISTS outreach_creators_to_country_code ON outreach_creators;
CREATE TRIGGER outreach_creators_to_country_code BEFORE INSERT OR UPDATE OF country ON outreach_creators
  FOR EACH ROW EXECUTE FUNCTION outreach_lead_country_code();
DROP TRIGGER IF EXISTS outreach_brands_to_country_code ON outreach_brands;
CREATE TRIGGER outreach_brands_to_country_code BEFORE INSERT OR UPDATE OF country ON outreach_brands
  FOR EACH ROW EXECUTE FUNCTION outreach_lead_country_code();

CREATE OR REPLACE FUNCTION outreach_partner_country_codes() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  NEW.countries := outreach_country_entries(NEW.countries);
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS outreach_partners_to_country_code ON outreach_partners;
CREATE TRIGGER outreach_partners_to_country_code BEFORE INSERT OR UPDATE OF countries ON outreach_partners
  FOR EACH ROW EXECUTE FUNCTION outreach_partner_country_codes();

CREATE OR REPLACE FUNCTION outreach_brand_db_country_codes() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  NEW.target_countries := outreach_country_entries(NEW.target_countries);
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS outreach_brand_db_to_country_code ON outreach_brand_db;
CREATE TRIGGER outreach_brand_db_to_country_code BEFORE INSERT OR UPDATE OF target_countries ON outreach_brand_db
  FOR EACH ROW EXECUTE FUNCTION outreach_brand_db_country_codes();

CREATE OR REPLACE FUNCTION outreach_creator_db_country_codes() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  NEW.audience_countries := outreach_country_entries(NEW.audience_countries);
  RETURN NEW;
END;
$fn$;
DROP TRIGGER IF EXISTS outreach_creator_db_to_country_code ON outreach_creator_db;
CREATE TRIGGER outreach_creator_db_to_country_code BEFORE INSERT OR UPDATE OF audience_countries ON outreach_creator_db
  FOR EACH ROW EXECUTE FUNCTION outreach_creator_db_country_codes();

-- ── 3. Backfill (deleted rows too; no activity rows) ──────────────────────────
DO $fn$
BEGIN
  PERFORM set_config('outreach.allow_deleted_write', 'on', true);
  UPDATE outreach_creators SET country = outreach_country_code(country)
    WHERE country IS NOT NULL AND outreach_country_code(country) IS DISTINCT FROM country AND outreach_country_code(country) IS NOT NULL;
  UPDATE outreach_brands SET country = outreach_country_code(country)
    WHERE country IS NOT NULL AND outreach_country_code(country) IS DISTINCT FROM country AND outreach_country_code(country) IS NOT NULL;
  UPDATE outreach_partners SET countries = outreach_country_entries(countries)
    WHERE countries IS DISTINCT FROM outreach_country_entries(countries);
  UPDATE outreach_brand_db SET target_countries = outreach_country_entries(target_countries)
    WHERE target_countries IS DISTINCT FROM outreach_country_entries(target_countries);
  UPDATE outreach_creator_db SET audience_countries = outreach_country_entries(audience_countries)
    WHERE audience_countries IS DISTINCT FROM outreach_country_entries(audience_countries);
  PERFORM set_config('outreach.allow_deleted_write', 'off', true);
END;
$fn$;

-- ── 4. Database search compares codes ─────────────────────────────────────────
-- Copied from outreach_database_migration.sql; only v_countries and the
-- country condition changed.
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
      l.status, l.owner_user_id,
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
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM f),
    'rows', coalesce((SELECT jsonb_agg(to_jsonb(f) - 'ord' ORDER BY f.ord) FROM f
                      WHERE f.ord > v_offset AND f.ord <= v_offset + v_limit), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$fn$;

-- Copied from outreach_contact_soft_delete_migration.sql; only v_countries
-- and the country condition changed.
CREATE OR REPLACE FUNCTION outreach_db_brand_search(p JSONB, p_limit INTEGER, p_offset INTEGER)
RETURNS JSONB
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  v_q          TEXT    := nullif(btrim(p ->> 'q'), '');
  v_stages     TEXT[]  := outreach_jsonb_texts(p -> 'stages');
  v_countries  TEXT[]  := (SELECT coalesce(array_agg(coalesce(outreach_country_code(x), upper(btrim(x)))), '{}')
                           FROM unnest(outreach_jsonb_texts(p -> 'countries')) x);
  v_niches     TEXT[]  := outreach_jsonb_texts(p -> 'niches');
  v_platforms  TEXT[]  := outreach_jsonb_texts(p -> 'platforms');
  v_min_budget NUMERIC := nullif(p ->> 'min_budget', '')::numeric;
  v_currency   TEXT    := upper(coalesce(nullif(btrim(p ->> 'currency'), ''), 'USD'));
  v_owner      TEXT    := nullif(p ->> 'owner', '');
  v_sort       TEXT    := coalesce(p ->> 'sort', 'added');
  v_asc        BOOLEAN := (p ->> 'dir') = 'asc';
  v_limit      INTEGER := least(greatest(coalesce(p_limit, 50), 1), 10000);
  v_offset     INTEGER := greatest(coalesce(p_offset, 0), 0);
  v_result     JSONB;
BEGIN
  WITH c AS (
    SELECT
      l.lead_id, l.company, l.website, l.domain, l.country, l.product, l.contact_name, l.role, l.email, l.linkedin,
      l.status, l.owner_user_id, l.extra,
      d.promotes, d.target_countries, d.niches, d.platforms, d.budget_min, d.budget_max, d.budget_currency,
      d.creator_sizes, d.stage, d.start_date, d.payment_terms, d.notes AS db_notes, d.added_at, d.added_by,
      d.updated_at AS db_updated_at,
      (SELECT count(*) FROM outreach_brand_contacts x WHERE x.lead_id = d.lead_id AND x.deleted_at IS NULL) AS extra_contacts,
      (SELECT count(*) FROM outreach_brand_campaigns x WHERE x.lead_id = d.lead_id) AS campaigns_count,
      (SELECT max(x.run_date) FROM outreach_brand_campaigns x WHERE x.lead_id = d.lead_id) AS last_campaign_date
    FROM outreach_brand_db d
    JOIN outreach_brands l ON l.lead_id = d.lead_id AND l.deleted_at IS NULL
    WHERE d.removed_at IS NULL
  ), f AS (
    SELECT c.*, row_number() OVER (ORDER BY
      CASE WHEN v_sort = 'company' AND v_asc THEN lower(c.company) END ASC NULLS LAST,
      CASE WHEN v_sort = 'company' AND NOT v_asc THEN lower(c.company) END DESC NULLS LAST,
      CASE WHEN v_sort = 'budget' AND v_asc THEN coalesce(c.budget_max, c.budget_min) END ASC NULLS LAST,
      CASE WHEN v_sort = 'budget' AND NOT v_asc THEN coalesce(c.budget_max, c.budget_min) END DESC NULLS LAST,
      CASE WHEN v_sort = 'start_date' AND v_asc THEN c.start_date END ASC NULLS LAST,
      CASE WHEN v_sort = 'start_date' AND NOT v_asc THEN c.start_date END DESC NULLS LAST,
      CASE WHEN v_asc THEN c.added_at END ASC,
      c.added_at DESC,
      c.lead_id
    ) AS ord
    FROM c
    WHERE (v_q IS NULL OR concat_ws(' ', c.lead_id, c.company, c.domain, c.website, c.contact_name, c.email, c.product,
             c.promotes, c.db_notes, c.payment_terms) ILIKE '%' || v_q || '%')
      AND (cardinality(v_stages) = 0 OR c.stage = ANY (v_stages))
      AND (cardinality(v_countries) = 0 OR upper(c.country) = ANY (v_countries)
           OR EXISTS (SELECT 1 FROM unnest(c.target_countries) a WHERE outreach_country_of_entry(a) = ANY (v_countries)))
      AND (cardinality(v_niches) = 0 OR c.niches && v_niches)
      AND (cardinality(v_platforms) = 0 OR c.platforms && v_platforms)
      AND (v_min_budget IS NULL OR (c.budget_currency = v_currency AND coalesce(c.budget_max, c.budget_min) >= v_min_budget))
      AND (v_owner IS NULL OR (v_owner = 'none' AND c.owner_user_id IS NULL) OR c.owner_user_id = v_owner)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM f),
    'rows', coalesce((SELECT jsonb_agg(to_jsonb(f) - 'ord' ORDER BY f.ord) FROM f
                      WHERE f.ord > v_offset AND f.ord <= v_offset + v_limit), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$fn$;

-- ── 5. "Who can get me creators in X" compares codes ──────────────────────────
-- Copied from outreach_partners_migration.sql; the country is a code on
-- both sides now (before, partner names never matched creator codes).
CREATE OR REPLACE FUNCTION outreach_partners_for_country(p_country TEXT, p_owner VARCHAR)
RETURNS TABLE (partner_id VARCHAR, linked_creators BIGINT, linked_in_country BIGINT)
LANGUAGE sql STABLE AS $fn$
  WITH k AS (SELECT coalesce(outreach_country_code(p_country), upper(btrim(p_country))) AS code)
  SELECT p.partner_id,
         count(pc.lead_id) AS linked_creators,
         count(pc.lead_id) FILTER (WHERE upper(c.country) = k.code) AS linked_in_country
  FROM k, outreach_partners p
  LEFT JOIN outreach_partner_creators pc ON pc.partner_id = p.partner_id
  LEFT JOIN outreach_creators c ON c.lead_id = pc.lead_id AND c.deleted_at IS NULL
  WHERE p.deleted_at IS NULL AND k.code = ANY(p.countries)
    AND (p_owner IS NULL OR p.owner_user_id = p_owner)
  GROUP BY p.partner_id, k.code
  ORDER BY count(pc.lead_id) FILTER (WHERE upper(c.country) = k.code) DESC, count(pc.lead_id) DESC, p.partner_id
$fn$;

-- ── 6. Function grants (service_role only) ────────────────────────────────────
REVOKE ALL ON FUNCTION
  outreach_schema_version(),
  outreach_country_code(TEXT),
  outreach_country_of_entry(TEXT),
  outreach_country_entry(TEXT),
  outreach_country_entries(TEXT[]),
  outreach_lead_country_code(),
  outreach_partner_country_codes(),
  outreach_brand_db_country_codes(),
  outreach_creator_db_country_codes(),
  outreach_db_creator_search(JSONB, INTEGER, INTEGER),
  outreach_db_brand_search(JSONB, INTEGER, INTEGER),
  outreach_partners_for_country(TEXT, VARCHAR)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  outreach_schema_version(),
  outreach_country_code(TEXT),
  outreach_country_of_entry(TEXT),
  outreach_country_entry(TEXT),
  outreach_country_entries(TEXT[]),
  outreach_lead_country_code(),
  outreach_partner_country_codes(),
  outreach_brand_db_country_codes(),
  outreach_creator_db_country_codes(),
  outreach_db_creator_search(JSONB, INTEGER, INTEGER),
  outreach_db_brand_search(JSONB, INTEGER, INTEGER),
  outreach_partners_for_country(TEXT, VARCHAR)
TO service_role;
