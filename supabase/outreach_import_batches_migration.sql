-- ============================================================================
-- Outreach import batches (schema version 11)
-- Run in the Supabase SQL Editor after outreach_fingerprint_migration.sql.
--
-- A 1,174-row Apollo file failed with 57014 "canceling statement due to
-- statement timeout": the whole file ran as one outreach_import_contacts()
-- call. The app now sends imports in batches of 200 rows (each its own
-- call and transaction). This migration:
--
-- 1. Indexes the two brand lookups that scanned every brand per row:
--    website match (outreach_norm_url(website)) and exact company match
--    (lower(btrim(company))). Both normalisers are IMMUTABLE. The other
--    lookups already use indexes: outreach_keys (primary key), outreach_dnc
--    (UNIQUE key_type, key_value), outreach_key_hashes (primary key),
--    outreach_brands.domain_norm (unique), outreach_brand_contacts.lead_id.
-- 2. Replaces outreach_import_contacts() with a p_list argument: the list
--    for brands the file creates ('yc', 'sponsor', 'apollo', 'manual';
--    default 'apollo'). Existing brands keep their list. The old 4-argument
--    version is dropped (two versions would make PostgREST calls ambiguous).
-- 3. Per row, never the whole file: a contact email or a new brand's domain
--    with a fingerprint ("Previously contacted, removed from the CRM") is a
--    duplicate in the preview too, not only at commit; any other database
--    error on a row skips that row with a plain reason and its SQLSTATE.
--    A statement timeout (57014) still stops the call: PL/pgSQL can't catch
--    it, which is why the app batches.
-- 4. outreach_schema_version() = 11.
--
-- The statement timeout itself is not changed.
--
-- Replaces (copied from its latest version): outreach_import_contacts()
-- (outreach_contact_soft_delete_migration.sql).
-- ============================================================================

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 11 $$;

-- ── 1. Indexes ────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS outreach_brands_website_norm_idx
  ON outreach_brands (outreach_norm_url(website)) WHERE website IS NOT NULL;
CREATE INDEX IF NOT EXISTS outreach_brands_company_lower_idx
  ON outreach_brands (lower(btrim(company))) WHERE company IS NOT NULL;
ANALYZE outreach_brands;

-- ── 2 + 3. outreach_import_contacts ──────────────────────────────────────────
DROP FUNCTION IF EXISTS outreach_import_contacts(JSONB, VARCHAR, VARCHAR, BOOLEAN);

CREATE OR REPLACE FUNCTION outreach_import_contacts(
  p_rows JSONB, p_source VARCHAR, p_user_id VARCHAR, p_commit BOOLEAN, p_list VARCHAR DEFAULT 'apollo'
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  r          JSONB;
  v_row      JSONB;
  v_domain   TEXT;
  v_web      TEXT;
  v_company  TEXT;
  v_email    TEXT;
  v_lead     VARCHAR;
  v_deleted  TIMESTAMPTZ;
  v_is_new   BOOLEAN;
  v_key      TEXT;
  v_list     VARCHAR := coalesce(nullif(btrim(p_list), ''), 'apollo');
  v_new_n    INTEGER := 0;
  v_seen     JSONB := '{}'::jsonb;  -- emails earlier in this file
  v_newmap   JSONB := '{}'::jsonb;  -- "d:domain" / "w:url" / "c:company" → pseudo id of a brand created by this file
  v_existing JSONB := '{}'::jsonb;  -- lead_id → {lead_id, company, contacts}
  v_created  JSONB := '{}'::jsonb;  -- pseudo id → {lead_id, company, contacts}
  v_dup      JSONB := '[]'::jsonb;
  v_dnc      JSONB := '[]'::jsonb;
  v_err      JSONB := '[]'::jsonb;
  v_hit      RECORD;
  s_created  JSONB;
  s_newmap   JSONB;
  s_new_n    INTEGER;
BEGIN
  IF jsonb_array_length(p_rows) > 5000 THEN RAISE EXCEPTION 'outreach_import_too_large'; END IF;
  IF v_list NOT IN ('yc', 'sponsor', 'apollo', 'manual') THEN RAISE EXCEPTION 'outreach_bad_field' USING DETAIL = 'list'; END IF;

  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    v_row := r->'_row';
    v_domain := outreach_norm_domain(coalesce(nullif(btrim(r->>'domain'), ''), r->>'website'));
    v_web := outreach_norm_url(r->>'website');
    v_company := nullif(lower(btrim(coalesce(r->>'company', ''))), '');
    v_email := outreach_norm_email(r->>'email');

    -- 1. Contact duplicates: anywhere in outreach_keys, a fingerprint, or
    --    earlier in the file.
    IF v_email IS NOT NULL THEN
      -- A removed contact keeps its key: still a duplicate, reported as removed.
      SELECT k.lead_id, (bc.deleted_at IS NOT NULL) AS removed INTO v_hit
      FROM outreach_keys k LEFT JOIN outreach_brand_contacts bc ON bc.id = k.contact_id
      WHERE k.key_type = 'email' AND k.key_value = v_email;
      IF FOUND THEN
        v_dup := v_dup || jsonb_build_object('row', v_row, 'email', v_email, 'lead_id', v_hit.lead_id, 'removed', v_hit.removed);
        CONTINUE;
      END IF;
      IF EXISTS (SELECT 1 FROM outreach_key_hashes h
                 WHERE h.key_type = 'email' AND h.key_hash = outreach_key_hash(v_email) AND h.expires_at > now()) THEN
        v_dup := v_dup || jsonb_build_object('row', v_row, 'email', v_email, 'lead_id', NULL, 'fingerprint', true);
        CONTINUE;
      END IF;
      IF v_seen ? v_email THEN
        v_dup := v_dup || jsonb_build_object('row', v_row, 'email', v_email, 'same_as_row', v_seen->v_email);
        CONTINUE;
      END IF;
      SELECT d.key_type, d.key_value INTO v_hit FROM outreach_dnc d
      WHERE (d.key_type = 'email' AND d.key_value = v_email)
         OR (d.key_type = 'domain' AND d.key_value = split_part(v_email, '@', 2))
      LIMIT 1;
      IF FOUND THEN
        v_dnc := v_dnc || jsonb_build_object('row', v_row, 'key', v_hit.key_type || ':' || v_hit.key_value);
        CONTINUE;
      END IF;
    END IF;

    -- 2. The brand: one created earlier in this file, else an existing one.
    v_lead := NULL; v_deleted := NULL; v_is_new := false;
    v_key := coalesce(v_newmap->>('d:' || v_domain), v_newmap->>('w:' || v_web), v_newmap->>('c:' || v_company));
    IF v_key IS NOT NULL THEN
      v_lead := v_created->v_key->>'lead_id';
      v_is_new := true;
    END IF;
    IF v_lead IS NULL AND v_domain IS NOT NULL THEN
      SELECT lead_id, deleted_at INTO v_lead, v_deleted FROM outreach_brands WHERE domain_norm = v_domain LIMIT 1;
    END IF;
    IF v_lead IS NULL AND v_web IS NOT NULL THEN
      SELECT lead_id, deleted_at INTO v_lead, v_deleted FROM outreach_brands
      WHERE outreach_norm_url(website) = v_web AND website IS NOT NULL
      ORDER BY deleted_at NULLS FIRST, created_at LIMIT 1;
    END IF;
    IF v_lead IS NULL AND v_company IS NOT NULL THEN
      SELECT lead_id, deleted_at INTO v_lead, v_deleted FROM outreach_brands
      WHERE lower(btrim(company)) = v_company AND company IS NOT NULL
      ORDER BY deleted_at NULLS FIRST, created_at LIMIT 1;
    END IF;
    IF v_deleted IS NOT NULL THEN
      v_err := v_err || jsonb_build_object('row', v_row, 'reason', 'Matches deleted brand ' || v_lead || '. An admin restores it first.');
      CONTINUE;
    END IF;
    IF v_lead IS NULL AND v_domain IS NOT NULL AND EXISTS (
      SELECT 1 FROM outreach_dnc d WHERE d.key_type = 'domain' AND d.key_value = v_domain) THEN
      v_dnc := v_dnc || jsonb_build_object('row', v_row, 'key', 'domain:' || v_domain);
      CONTINUE;
    END IF;
    -- A new brand on a fingerprinted domain: the insert guard would refuse it.
    IF v_lead IS NULL AND v_domain IS NOT NULL AND EXISTS (
      SELECT 1 FROM outreach_key_hashes h
      WHERE h.key_type = 'domain' AND h.key_hash = outreach_key_hash(v_domain) AND h.expires_at > now()) THEN
      v_dup := v_dup || jsonb_build_object('row', v_row, 'email', v_email, 'lead_id', NULL, 'fingerprint', true, 'key', 'domain:' || v_domain);
      CONTINUE;
    END IF;

    -- 3. Write (commit) or simulate (preview). On a failure the
    -- savepoint undoes the writes; s_* puts the report state back too.
    s_created := v_created; s_newmap := v_newmap; s_new_n := v_new_n;
    BEGIN
      IF v_lead IS NULL THEN
        v_new_n := v_new_n + 1;
        IF p_commit THEN
          INSERT INTO outreach_brands (company, website, domain, team_size, owner_user_id, source, list)
          VALUES (r->>'company', r->>'website', nullif(r->>'domain', ''), r->>'team_size',
                  nullif(r->>'owner_user_id', ''), p_source, v_list)
          RETURNING lead_id INTO v_lead;
        ELSE
          v_lead := 'new-' || v_new_n;
        END IF;
        v_key := 'n' || v_new_n;
        v_created := v_created || jsonb_build_object(v_key, jsonb_build_object('lead_id', v_lead, 'company', r->>'company', 'contacts', 0));
        IF v_domain IS NOT NULL THEN v_newmap := v_newmap || jsonb_build_object('d:' || v_domain, v_key); END IF;
        IF v_web IS NOT NULL THEN v_newmap := v_newmap || jsonb_build_object('w:' || v_web, v_key); END IF;
        IF v_company IS NOT NULL THEN v_newmap := v_newmap || jsonb_build_object('c:' || v_company, v_key); END IF;
        v_is_new := true;
      ELSIF p_commit AND NOT v_is_new THEN
        -- Fill empty fields only. A domain another brand holds is left out.
        BEGIN
          UPDATE outreach_brands SET
            company = coalesce(nullif(btrim(company), ''), r->>'company'),
            website = coalesce(nullif(btrim(website), ''), r->>'website'),
            domain = coalesce(nullif(btrim(domain), ''), nullif(r->>'domain', '')),
            team_size = coalesce(nullif(btrim(team_size), ''), r->>'team_size')
          WHERE lead_id = v_lead
            AND (coalesce(btrim(company), '') = '' OR coalesce(btrim(website), '') = ''
                 OR coalesce(btrim(domain), '') = '' OR coalesce(btrim(team_size), '') = '');
        EXCEPTION WHEN unique_violation THEN
          UPDATE outreach_brands SET
            company = coalesce(nullif(btrim(company), ''), r->>'company'),
            team_size = coalesce(nullif(btrim(team_size), ''), r->>'team_size')
          WHERE lead_id = v_lead;
        END;
      END IF;

      IF p_commit THEN
        INSERT INTO outreach_brand_contacts (lead_id, first_name, last_name, title, email, linkedin, source, is_primary, created_by)
        VALUES (v_lead, r->>'first_name', r->>'last_name', r->>'title', r->>'email', r->>'linkedin', p_source,
                NOT EXISTS (SELECT 1 FROM outreach_brand_contacts WHERE lead_id = v_lead AND deleted_at IS NULL), p_user_id);
      END IF;
    EXCEPTION
      WHEN unique_violation THEN
        v_created := s_created; v_newmap := s_newmap; v_new_n := s_new_n;
        -- The fingerprint guard raises outreach_previously_removed as a
        -- unique_violation; anything else is a key someone holds.
        v_dup := v_dup || jsonb_build_object('row', v_row, 'email', v_email, 'lead_id', NULL,
                                             'fingerprint', SQLERRM = 'outreach_previously_removed');
        CONTINUE;
      WHEN OTHERS THEN
        -- One bad row never fails the file (a statement timeout is not
        -- caught by OTHERS, so it still stops the call).
        v_created := s_created; v_newmap := s_newmap; v_new_n := s_new_n;
        IF SQLERRM = 'outreach_dnc' THEN
          v_dnc := v_dnc || jsonb_build_object('row', v_row, 'key', 'domain:' || coalesce(v_domain, ''));
        ELSE
          v_err := v_err || jsonb_build_object('row', v_row, 'reason', CASE
            WHEN SQLERRM = 'outreach_deleted' THEN 'Matches a deleted brand. An admin restores it first.'
            WHEN SQLSTATE = '22001' THEN 'A value is too long for its field (SQLSTATE 22001)'
            WHEN SQLSTATE = '23502' THEN 'A required field is empty (SQLSTATE 23502)'
            WHEN SQLSTATE = '23503' THEN 'The owner or importing user no longer exists (SQLSTATE 23503)'
            WHEN SQLSTATE = '23514' THEN 'A value is not allowed for its field (SQLSTATE 23514)'
            WHEN SQLSTATE LIKE '22%' THEN 'A value has the wrong format (SQLSTATE ' || SQLSTATE || ')'
            ELSE 'Database error on this row (SQLSTATE ' || SQLSTATE || ')'
          END);
        END IF;
        CONTINUE;
    END;

    IF v_email IS NOT NULL THEN v_seen := v_seen || jsonb_build_object(v_email, v_row); END IF;
    IF v_is_new THEN
      v_key := coalesce(v_newmap->>('d:' || v_domain), v_newmap->>('w:' || v_web), v_newmap->>('c:' || v_company));
      v_created := jsonb_set(v_created, ARRAY[v_key, 'contacts'], to_jsonb((v_created->v_key->>'contacts')::int + 1));
    ELSE
      v_existing := v_existing || jsonb_build_object(v_lead, jsonb_build_object(
        'lead_id', v_lead,
        'company', coalesce(v_existing->v_lead->>'company', (SELECT company FROM outreach_brands WHERE lead_id = v_lead)),
        'contacts', coalesce((v_existing->v_lead->>'contacts')::int, 0) + 1));
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'existing', coalesce((SELECT jsonb_agg(value ORDER BY value->>'company') FROM jsonb_each(v_existing)), '[]'::jsonb),
    'created', coalesce((SELECT jsonb_agg(value ORDER BY value->>'company') FROM jsonb_each(v_created)), '[]'::jsonb),
    'duplicates', v_dup,
    'dnc', v_dnc,
    'errors', v_err
  );
END;
$$;

-- ── 4. Function grants (service_role only) ────────────────────────────────────
REVOKE ALL ON FUNCTION outreach_import_contacts(JSONB, VARCHAR, VARCHAR, BOOLEAN, VARCHAR) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_import_contacts(JSONB, VARCHAR, VARCHAR, BOOLEAN, VARCHAR) TO service_role;
