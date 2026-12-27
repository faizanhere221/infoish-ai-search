-- Partners: a manager who writes from the creator's own address.
-- Schema version 22. Run after outreach_brand_contacts_import_fix_migration.sql.
--
-- An email is claimed once in outreach_keys, so adding a partner with the
-- same email as a creator lead was refused ("Already used by C-xxxx"), even
-- when that partner is the creator's manager (Agent 5's partner_link items,
-- the Partners form with "Introduced by"). From this migration a partner may
-- keep the email of a creator lead it is linked to:
--   * the creator keeps the email key; the partner stores the email but
--     claims no key for it, so nothing else (a new lead, contact or partner)
--     takes that email;
--   * allowed only for a creator linked to the partner, or one named in
--     outreach_partner_add_linked() (insert and link in one transaction);
--   * LinkedIn and website keys are unchanged (still unique);
--   * DNC and fingerprint checks in outreach_partners_before_write are
--     unchanged, so a listed email is still refused.
-- Replaces outreach_partners_sync_keys() (from outreach_partners_migration.sql)
-- and adds outreach_partner_add_linked(). Idempotent.

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 22 $fn$;

-- True when NEW's email key is held by a creator this partner may share it
-- with: one linked to the partner, one named for this transaction by
-- outreach_partner_add_linked(), or (an edit that keeps the email) the
-- creator it already shared with.
CREATE OR REPLACE FUNCTION outreach_partner_email_shared(p_partner_id VARCHAR, p_email_norm TEXT, p_unchanged BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_holder RECORD;
BEGIN
  IF p_email_norm IS NULL THEN RETURN false; END IF;
  SELECT lead_type, lead_id INTO v_holder FROM outreach_keys WHERE key_type = 'email' AND key_value = p_email_norm;
  IF NOT FOUND OR v_holder.lead_type <> 'creator' THEN RETURN false; END IF;
  RETURN p_unchanged
    OR v_holder.lead_id = ANY (string_to_array(coalesce(current_setting('outreach.partner_shared_leads', true), ''), ','))
    OR EXISTS (SELECT 1 FROM outreach_partner_creators pc WHERE pc.partner_id = p_partner_id AND pc.lead_id = v_holder.lead_id);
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
  IF NOT outreach_partner_email_shared(NEW.partner_id, NEW.email_norm,
                                       TG_OP = 'UPDATE' AND NEW.email_norm IS NOT DISTINCT FROM OLD.email_norm) THEN
    PERFORM outreach_claim_key('email', NEW.email_norm, 'partner', NEW.partner_id);
  END IF;
  PERFORM outreach_claim_key('profile_url', NEW.linkedin_norm, 'partner', NEW.partner_id);
  IF NEW.site_key_type IS NOT NULL THEN
    PERFORM outreach_claim_key(NEW.site_key_type, NEW.site_key, 'partner', NEW.partner_id);
  END IF;
  RETURN NEW;
END;
$$;

-- Adds a partner and links creator leads in one transaction. The partner may
-- share its email with any of those creators. Returns {partner, linked}.
CREATE OR REPLACE FUNCTION outreach_partner_add_linked(p_fields JSONB, p_user_id VARCHAR, p_lead_ids TEXT[])
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_partner JSONB;
  v_lead    TEXT;
  v_linked  TEXT[] := '{}';
BEGIN
  IF coalesce(array_length(p_lead_ids, 1), 0) > 20 THEN RAISE EXCEPTION 'outreach_too_many'; END IF;
  PERFORM set_config('outreach.partner_shared_leads', array_to_string(coalesce(p_lead_ids, '{}'), ','), true);
  v_partner := outreach_partner_save(NULL, p_fields, p_user_id);
  FOREACH v_lead IN ARRAY coalesce(p_lead_ids, '{}') LOOP
    IF outreach_partner_link(v_partner->>'partner_id', v_lead, true, p_user_id) THEN
      v_linked := v_linked || v_lead;
    END IF;
  END LOOP;
  PERFORM set_config('outreach.partner_shared_leads', '', true);
  RETURN jsonb_build_object('partner', (SELECT to_jsonb(p) FROM outreach_partners p WHERE partner_id = v_partner->>'partner_id'),
                            'linked', to_jsonb(v_linked));
END;
$$;

REVOKE ALL ON FUNCTION
  outreach_schema_version(),
  outreach_partner_email_shared(VARCHAR, TEXT, BOOLEAN),
  outreach_partner_add_linked(JSONB, VARCHAR, TEXT[])
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  outreach_schema_version(),
  outreach_partner_email_shared(VARCHAR, TEXT, BOOLEAN),
  outreach_partner_add_linked(JSONB, VARCHAR, TEXT[])
TO service_role;
