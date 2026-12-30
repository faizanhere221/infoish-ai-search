-- Outreach: creator follow-up 1 (template C2). Run after
-- supabase/outreach_discovery_migration.sql (schema 30). Schema stays 30.
--
-- outreach_send_creator_due(): creator first emails the sender sent 4+
-- business days ago (Karachi), not bounced, whose creator is still at
-- `contacted` (a reply, opt-out, not interested, bounce or block moves the
-- status or blocks the send), and with no follow-up drafted or sent yet
-- (cancelled ones aside): once only. Each row has the first email's
-- mailbox, address, subject and send window (same thread, same mailbox),
-- the creator's first name and niche, and open_request = an open creator
-- request lists that niche (the follow-up's fresh line says the niche,
-- never the brand). The claim, the result and outreach_send_blocker()
-- already handle creator follow-ups.
-- New function only; replaces nothing. Idempotent.

DO $$
BEGIN
  IF outreach_schema_version() < 30 THEN
    RAISE EXCEPTION 'Run supabase/outreach_discovery_migration.sql first (schema 30), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION outreach_send_creator_due(p_limit INTEGER) RETURNS JSONB
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_result JSONB;
BEGIN
  SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) INTO v_result FROM (
    SELECT o.id AS first_send_id, o.creator_lead_id, o.mailbox_id, o.to_email, o.to_email_norm, o.to_name,
           o.subject, o.country, o.window_zone, o.window_start, o.window_end,
           c.name, c.niche,
           nullif(btrim(coalesce(c.extra ->> 'first_name', '')), '') AS first_name,
           EXISTS (SELECT 1 FROM creator_requests r WHERE r.status = 'open' AND c.niche = ANY (r.niches)) AS open_request
    FROM outreach_sends o
    JOIN outreach_creators c ON c.lead_id = o.creator_lead_id
    WHERE o.stream = 'creator' AND o.kind = 'first' AND o.status = 'sent' AND o.bounced_at IS NULL
      AND c.status = 'contacted' AND c.deleted_at IS NULL
      AND NOT outreach_creator_blocked(c.lead_id, c.profile_url_norm)
      AND outreach_business_days_between((o.sent_at AT TIME ZONE 'Asia/Karachi')::date, v_today) >= 4
      AND NOT EXISTS (SELECT 1 FROM outreach_sends f WHERE f.first_send_id = o.id AND f.status <> 'cancelled')
    ORDER BY o.sent_at
    LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)) x;
  RETURN v_result;
END;
$fn$;

REVOKE ALL ON FUNCTION outreach_send_creator_due(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_send_creator_due(INTEGER) TO service_role;

NOTIFY pgrst, 'reload schema';
