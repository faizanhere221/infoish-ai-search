-- Outreach: brand contacts export → edit → re-import (schema version 21).
--
-- Run after outreach_retention_backlog_migration.sql (schema 20).
--
-- outreach_import_brand_contacts(): the "Brand contacts" import
-- (POST /api/admin/outreach/import/brand-contacts). One call per batch; the
-- same function gives the preview (p_commit false, writes nothing) and the
-- import (p_commit true), so the preview's counts are what gets imported.
-- It never creates a brand:
-- - Brand: by brand_id, else by normalised domain. Missing, deleted, or (for
--   a member, p_owner set) owned by someone else: the row is skipped.
-- - contact_id set: updates only title, linkedin and role_tag, and only
--   when the cell is not empty and differs (an empty cell never clears a
--   value). A guessed role (role_guessed) replaces only an 'unknown' role.
--   Name or email edits are reported as ignored, never applied.
-- - contact_id empty: adds a contact (email or LinkedIn needed). Skipped
--   with a reason: repeated in the file, already a contact of this brand,
--   held by another lead or contact, a removed contact's email, on the
--   do-not-contact list (email or domain), or a fingerprint (contacted
--   before and removed).
-- - Every write goes through outreach_contact_save(), so the key and DNC
--   triggers, the primary-contact rule and the activity log (contact_added
--   / contact_edited) apply as for a manual edit. Each row runs in its own
--   subtransaction: a database error skips that row with its SQLSTATE.
-- - over_limit: brands that would have more than 3 active contacts (a
--   warning, never a block).
--
-- Safe to run again: CREATE OR REPLACE.

-- ── 0. Schema version ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 21 $fn$;

-- ── 1. The import ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION outreach_import_brand_contacts(
  p_rows    JSONB,
  p_user_id VARCHAR,
  p_owner   VARCHAR,  -- members: their user id (only their own brands); admins: NULL
  p_commit  BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql AS $fn$
DECLARE
  r            JSONB;
  v_row        INTEGER;
  v_brand_in   TEXT;
  v_domain     TEXT;
  v_contact_id TEXT;
  v_bid        VARCHAR;
  v_bcompany   TEXT;
  v_bdeleted   TIMESTAMPTZ;
  v_bowner     VARCHAR;
  v_contact    RECORD;
  v_hit        RECORD;
  v_email      TEXT;
  v_linkedin   TEXT;
  v_role       TEXT;
  v_guessed    BOOLEAN;
  v_fields     JSONB;
  v_ignored    TEXT[];
  v_seen       JSONB := '{}'::jsonb;
  v_brands     JSONB := '{}'::jsonb;  -- lead_id -> {company, before, added}
  v_added      JSONB := '[]'::jsonb;
  v_updated    JSONB := '[]'::jsonb;
  v_unchanged  JSONB := '[]'::jsonb;
  v_skipped    JSONB := '[]'::jsonb;
  v_ignored_l  JSONB := '[]'::jsonb;
  v_no_contact INTEGER := 0;
  v_over       JSONB := '[]'::jsonb;
  v_key        TEXT;
  v_b          JSONB;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'outreach_bad_action'; END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_row := nullif(r->>'row', '')::int;
    v_brand_in := nullif(btrim(coalesce(r->>'brand_id', '')), '');
    v_domain := outreach_norm_domain(nullif(btrim(coalesce(r->>'domain', '')), ''));
    v_contact_id := nullif(btrim(coalesce(r->>'contact_id', '')), '');
    v_email := outreach_norm_email(nullif(btrim(coalesce(r->>'email', '')), ''));
    v_linkedin := nullif(btrim(coalesce(r->>'linkedin', '')), '');
    v_role := nullif(r->>'role_tag', '');
    v_guessed := coalesce((r->>'role_guessed')::boolean, false);

    -- Brand: by id, else by domain (a live brand first).
    v_bid := NULL; v_bcompany := NULL; v_bdeleted := NULL; v_bowner := NULL;
    IF v_brand_in IS NOT NULL THEN
      SELECT lead_id, company, deleted_at, owner_user_id INTO v_bid, v_bcompany, v_bdeleted, v_bowner
      FROM outreach_brands WHERE lead_id = v_brand_in;
    END IF;
    IF v_bid IS NULL AND v_domain IS NOT NULL THEN
      SELECT lead_id, company, deleted_at, owner_user_id INTO v_bid, v_bcompany, v_bdeleted, v_bowner FROM outreach_brands
      WHERE domain_norm = v_domain ORDER BY (deleted_at IS NULL) DESC, lead_id LIMIT 1;
    END IF;
    IF v_bid IS NULL OR (p_owner IS NOT NULL AND v_bowner IS DISTINCT FROM p_owner) THEN
      v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'brand_not_found',
        'detail', coalesce(v_brand_in, r->>'domain'), 'email', v_email);
      CONTINUE;
    END IF;
    IF v_bdeleted IS NOT NULL THEN
      v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'brand_deleted', 'brand_id', v_bid, 'email', v_email);
      CONTINUE;
    END IF;
    IF NOT v_brands ? v_bid THEN
      v_brands := v_brands || jsonb_build_object(v_bid, jsonb_build_object(
        'company', v_bcompany, 'added', 0,
        'before', (SELECT count(*) FROM outreach_brand_contacts WHERE lead_id = v_bid AND deleted_at IS NULL)));
    END IF;

    -- a. An existing contact: title, linkedin, role only.
    IF v_contact_id IS NOT NULL THEN
      SELECT * INTO v_contact FROM outreach_brand_contacts WHERE id = v_contact_id;
      IF NOT FOUND OR v_contact.deleted_at IS NOT NULL THEN
        v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'contact_not_found', 'brand_id', v_bid, 'detail', v_contact_id);
        CONTINUE;
      END IF;
      IF v_contact.lead_id <> v_bid THEN
        v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'contact_other_brand', 'brand_id', v_bid, 'detail', v_contact.lead_id);
        CONTINUE;
      END IF;
      v_fields := '{}'::jsonb;
      IF nullif(btrim(coalesce(r->>'title', '')), '') IS NOT NULL AND btrim(r->>'title') IS DISTINCT FROM v_contact.title THEN
        v_fields := v_fields || jsonb_build_object('title', btrim(r->>'title'));
      END IF;
      IF v_linkedin IS NOT NULL AND v_linkedin IS DISTINCT FROM v_contact.linkedin THEN
        v_fields := v_fields || jsonb_build_object('linkedin', v_linkedin);
      END IF;
      IF v_role IS NOT NULL AND v_role <> 'unknown' AND v_role IS DISTINCT FROM v_contact.role_tag
         AND (NOT v_guessed OR v_contact.role_tag = 'unknown') THEN
        v_fields := v_fields || jsonb_build_object('role_tag', v_role);
      END IF;
      v_ignored := ARRAY[]::TEXT[];
      IF v_email IS NOT NULL AND v_email IS DISTINCT FROM v_contact.email_norm THEN v_ignored := v_ignored || 'email'; END IF;
      IF nullif(btrim(coalesce(r->>'first_name', '')), '') IS NOT NULL AND btrim(r->>'first_name') IS DISTINCT FROM v_contact.first_name THEN v_ignored := v_ignored || 'first_name'; END IF;
      IF nullif(btrim(coalesce(r->>'last_name', '')), '') IS NOT NULL AND btrim(r->>'last_name') IS DISTINCT FROM v_contact.last_name THEN v_ignored := v_ignored || 'last_name'; END IF;
      IF cardinality(v_ignored) > 0 THEN
        v_ignored_l := v_ignored_l || jsonb_build_object('row', v_row, 'brand_id', v_bid, 'contact_id', v_contact_id, 'fields', to_jsonb(v_ignored));
      END IF;
      IF v_fields = '{}'::jsonb THEN
        v_unchanged := v_unchanged || jsonb_build_object('row', v_row, 'brand_id', v_bid, 'contact_id', v_contact_id);
        CONTINUE;
      END IF;
      IF p_commit THEN
        BEGIN
          PERFORM outreach_contact_save(v_bid, v_contact_id, p_user_id, v_fields);
        EXCEPTION WHEN OTHERS THEN
          v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'error', 'brand_id', v_bid,
            'detail', SQLERRM, 'sqlstate', SQLSTATE);
          CONTINUE;
        END;
      END IF;
      v_updated := v_updated || jsonb_build_object('row', v_row, 'brand_id', v_bid, 'contact_id', v_contact_id,
        'fields', v_fields, 'role_guessed', v_guessed AND v_fields ? 'role_tag');
      CONTINUE;
    END IF;

    -- b. A new contact.
    IF v_email IS NULL AND v_linkedin IS NULL THEN
      IF nullif(btrim(coalesce(r->>'first_name', '') || coalesce(r->>'last_name', '') || coalesce(r->>'title', '')), '') IS NULL THEN
        v_no_contact := v_no_contact + 1; -- a brand-only row of the export
      ELSE
        v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'needs_email_or_linkedin', 'brand_id', v_bid);
      END IF;
      CONTINUE;
    END IF;
    IF v_email IS NOT NULL THEN
      IF v_seen ? v_email THEN
        v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'repeated_in_file', 'brand_id', v_bid,
          'email', v_email, 'detail', v_seen->>v_email);
        CONTINUE;
      END IF;
      v_seen := v_seen || jsonb_build_object(v_email, v_row);
      SELECT k.lead_type, k.lead_id, k.contact_id, (bc.deleted_at IS NOT NULL) AS removed INTO v_hit
      FROM outreach_keys k LEFT JOIN outreach_brand_contacts bc ON bc.id = k.contact_id
      WHERE k.key_type = 'email' AND k.key_value = v_email;
      IF FOUND THEN
        v_skipped := v_skipped || jsonb_build_object('row', v_row, 'brand_id', v_bid, 'email', v_email,
          'reason', CASE WHEN v_hit.removed THEN 'removed_contact'
                         WHEN v_hit.lead_type = 'brand' AND v_hit.lead_id = v_bid THEN 'already_contact'
                         ELSE 'used_by' END,
          'detail', v_hit.lead_id);
        CONTINUE;
      END IF;
      SELECT d.key_type, d.key_value INTO v_hit FROM outreach_dnc d
      WHERE (d.key_type = 'email' AND d.key_value = v_email)
         OR (d.key_type = 'domain' AND d.key_value = split_part(v_email, '@', 2))
      LIMIT 1;
      IF FOUND THEN
        v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'dnc', 'brand_id', v_bid, 'email', v_email, 'detail', v_hit.key_type);
        CONTINUE;
      END IF;
      IF EXISTS (SELECT 1 FROM outreach_key_hashes h
                 WHERE h.key_type = 'email' AND h.key_hash = outreach_key_hash(v_email) AND h.expires_at > now()) THEN
        v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'previously_contacted', 'brand_id', v_bid, 'email', v_email);
        CONTINUE;
      END IF;
    END IF;
    IF v_linkedin IS NOT NULL AND EXISTS (SELECT 1 FROM outreach_brand_contacts
        WHERE lead_id = v_bid AND deleted_at IS NULL AND lower(linkedin) = lower(v_linkedin)) THEN
      v_skipped := v_skipped || jsonb_build_object('row', v_row, 'reason', 'already_contact', 'brand_id', v_bid, 'detail', v_linkedin);
      CONTINUE;
    END IF;
    v_fields := jsonb_strip_nulls(jsonb_build_object(
      'first_name', nullif(btrim(coalesce(r->>'first_name', '')), ''),
      'last_name', nullif(btrim(coalesce(r->>'last_name', '')), ''),
      'title', nullif(btrim(coalesce(r->>'title', '')), ''),
      'email', nullif(btrim(coalesce(r->>'email', '')), ''),
      'linkedin', v_linkedin,
      'role_tag', coalesce(v_role, 'unknown'),
      'source', 'contacts_import'));
    IF p_commit THEN
      BEGIN
        PERFORM outreach_contact_save(v_bid, NULL, p_user_id, v_fields);
      EXCEPTION WHEN OTHERS THEN
        v_skipped := v_skipped || jsonb_build_object('row', v_row, 'brand_id', v_bid, 'email', v_email,
          'reason', CASE WHEN SQLERRM = 'outreach_duplicate' THEN 'used_by' WHEN SQLERRM = 'outreach_dnc' THEN 'dnc' ELSE 'error' END,
          'detail', SQLERRM, 'sqlstate', SQLSTATE);
        CONTINUE;
      END;
    END IF;
    v_b := v_brands -> v_bid;
    v_brands := jsonb_set(v_brands, ARRAY[v_bid::text, 'added'], to_jsonb((v_b->>'added')::int + 1));
    v_added := v_added || jsonb_build_object('row', v_row, 'brand_id', v_bid, 'email', v_email,
      'name', btrim(coalesce(r->>'first_name', '') || ' ' || coalesce(r->>'last_name', '')),
      'title', nullif(btrim(coalesce(r->>'title', '')), ''), 'role_tag', coalesce(v_role, 'unknown'), 'role_guessed', v_guessed);
  END LOOP;

  FOR v_key, v_b IN SELECT * FROM jsonb_each(v_brands) LOOP
    IF (v_b->>'before')::int + (v_b->>'added')::int > 3 THEN
      v_over := v_over || jsonb_build_object('brand_id', v_key, 'company', v_b->>'company',
        'count', (v_b->>'before')::int + (v_b->>'added')::int);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'commit', p_commit,
    'counts', jsonb_build_object(
      'rows', jsonb_array_length(p_rows),
      'brands_matched', (SELECT count(*) FROM jsonb_object_keys(v_brands)),
      'added', jsonb_array_length(v_added), 'updated', jsonb_array_length(v_updated),
      'unchanged', jsonb_array_length(v_unchanged), 'skipped', jsonb_array_length(v_skipped),
      'no_contact', v_no_contact),
    'added', v_added, 'updated', v_updated, 'unchanged', v_unchanged, 'skipped', v_skipped,
    'ignored', v_ignored_l, 'over_limit', v_over);
END;
$fn$;

-- ── 2. Function grants (service_role only) ────────────────────────────────────
REVOKE ALL ON FUNCTION
  outreach_schema_version(),
  outreach_import_brand_contacts(JSONB, VARCHAR, VARCHAR, BOOLEAN)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  outreach_schema_version(),
  outreach_import_brand_contacts(JSONB, VARCHAR, VARCHAR, BOOLEAN)
TO service_role;
