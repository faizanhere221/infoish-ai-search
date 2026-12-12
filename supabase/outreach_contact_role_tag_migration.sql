-- ============================================================================
-- Brand contact role tag (outreach schema version 14)
-- Run in the Supabase SQL Editor after outreach_agents_migration.sql.
-- Idempotent: safe to run more than once.
--
-- role_tag on outreach_brand_contacts: decision_maker, marketing,
-- partnerships or unknown (default). Phase 2 brand outreach emails the
-- decision maker, then marketing, then partnerships, a day apart.
-- Existing contacts (and every insert path that does not name it: Apollo
-- import, the brand trigger) get unknown.
--
-- Replaces outreach_contact_save(), copied from its latest version in
-- outreach_contact_soft_delete_migration.sql, with role_tag added.
-- ============================================================================

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 14 $$;

ALTER TABLE outreach_brand_contacts
  ADD COLUMN IF NOT EXISTS role_tag VARCHAR(20) NOT NULL DEFAULT 'unknown';
ALTER TABLE outreach_brand_contacts DROP CONSTRAINT IF EXISTS outreach_brand_contacts_role_tag_check;
ALTER TABLE outreach_brand_contacts ADD CONSTRAINT outreach_brand_contacts_role_tag_check
  CHECK (role_tag IN ('decision_maker', 'marketing', 'partnerships', 'unknown'));

CREATE OR REPLACE FUNCTION outreach_contact_save(
  p_lead_id VARCHAR, p_contact_id VARCHAR, p_user_id VARCHAR, p_fields JSONB
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_allowed TEXT[] := ARRAY['first_name', 'last_name', 'title', 'email', 'linkedin', 'notes', 'source', 'is_primary', 'role_tag'];
  v_old     JSONB;
  v_new     JSONB;
  v_changes JSONB := '{}'::jsonb;
  v_id      VARCHAR;
  v_primary BOOLEAN;
  k         TEXT;
BEGIN
  IF jsonb_typeof(p_fields) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'outreach_bad_field'; END IF;
  FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
    IF NOT k = ANY (v_allowed) THEN RAISE EXCEPTION 'outreach_bad_field' USING DETAIL = k; END IF;
  END LOOP;
  PERFORM outreach_contact_check_brand(p_lead_id);

  IF p_contact_id IS NULL THEN
    v_primary := coalesce((p_fields->>'is_primary')::boolean, false)
                 OR NOT EXISTS (SELECT 1 FROM outreach_brand_contacts WHERE lead_id = p_lead_id AND deleted_at IS NULL);
    IF v_primary THEN
      UPDATE outreach_brand_contacts SET is_primary = false WHERE lead_id = p_lead_id AND is_primary;
    END IF;
    INSERT INTO outreach_brand_contacts (lead_id, first_name, last_name, title, email, linkedin, notes, source, is_primary, role_tag, created_by)
    VALUES (p_lead_id, p_fields->>'first_name', p_fields->>'last_name', p_fields->>'title', p_fields->>'email',
            p_fields->>'linkedin', p_fields->>'notes', coalesce(p_fields->>'source', 'manual'), v_primary,
            coalesce(p_fields->>'role_tag', 'unknown'), p_user_id)
    RETURNING id, to_jsonb(outreach_brand_contacts.*) INTO v_id, v_new;
    INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, contact_id, changes)
    VALUES ('brand', p_lead_id, p_user_id, 'contact_added', v_id,
            jsonb_build_object('contact', jsonb_build_object('old', NULL,
              'new', v_new - ARRAY['email_norm', 'created_at', 'updated_at', 'created_by', 'deleted_at', 'deleted_by'])));
    RETURN v_new;
  END IF;

  SELECT to_jsonb(c) INTO v_old FROM outreach_brand_contacts c WHERE id = p_contact_id AND lead_id = p_lead_id AND deleted_at IS NULL FOR UPDATE;
  IF v_old IS NULL THEN RAISE EXCEPTION 'outreach_contact_not_found'; END IF;
  FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
    IF coalesce(v_old -> k, 'null'::jsonb) IS DISTINCT FROM coalesce(p_fields -> k, 'null'::jsonb) THEN
      v_changes := v_changes || jsonb_build_object(k, jsonb_build_object('old', v_old -> k, 'new', p_fields -> k));
    END IF;
  END LOOP;
  IF v_changes = '{}'::jsonb THEN RETURN v_old; END IF;

  IF (p_fields->>'is_primary')::boolean IS TRUE AND NOT (v_old->>'is_primary')::boolean THEN
    UPDATE outreach_brand_contacts SET is_primary = false WHERE lead_id = p_lead_id AND is_primary;
  END IF;
  UPDATE outreach_brand_contacts c SET
    first_name = CASE WHEN p_fields ? 'first_name' THEN p_fields->>'first_name' ELSE c.first_name END,
    last_name  = CASE WHEN p_fields ? 'last_name' THEN p_fields->>'last_name' ELSE c.last_name END,
    title      = CASE WHEN p_fields ? 'title' THEN p_fields->>'title' ELSE c.title END,
    email      = CASE WHEN p_fields ? 'email' THEN p_fields->>'email' ELSE c.email END,
    linkedin   = CASE WHEN p_fields ? 'linkedin' THEN p_fields->>'linkedin' ELSE c.linkedin END,
    notes      = CASE WHEN p_fields ? 'notes' THEN p_fields->>'notes' ELSE c.notes END,
    source     = CASE WHEN p_fields ? 'source' THEN p_fields->>'source' ELSE c.source END,
    role_tag   = CASE WHEN p_fields ? 'role_tag' THEN coalesce(p_fields->>'role_tag', 'unknown') ELSE c.role_tag END,
    -- A primary contact stops being primary only when another one takes over.
    is_primary = CASE WHEN p_fields ? 'is_primary' AND (p_fields->>'is_primary')::boolean THEN true ELSE c.is_primary END
  WHERE id = p_contact_id
  RETURNING to_jsonb(c.*) INTO v_new;

  INSERT INTO outreach_activity (lead_type, lead_id, user_id, action, contact_id, changes)
  VALUES ('brand', p_lead_id, p_user_id, 'contact_edited', p_contact_id, v_changes);
  RETURN v_new;
END;
$$;
