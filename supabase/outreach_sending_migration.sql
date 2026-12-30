-- Outreach: email sending in approve-each mode (schema 29).
-- Run after supabase/outreach_brief_budget_basis_migration.sql (schema 28)
-- and supabase/approval_queue_migration.sql (approvals.closed_reason).
--
-- The app decides everything; the sender on Faizan's PC (agents/sender,
-- Windows Task Scheduler every 10 minutes, Hostinger SMTP on 587) only sends
-- what outreach_send_claim() hands it, then reports with
-- outreach_send_result(). PC off = nothing is claimed; approved sends wait.
--
--   outreach_sends: one row per email (a brand contact's first email or its
--     follow-up; creators from step 4). Status pending_approval (an
--     `outreach_email` Approvals item) -> approved -> claimed -> sent, or
--     failed / unknown / cancelled. A claim that expires without a result
--     becomes `unknown` and is never sent again automatically.
--   brand_fit_checks: the homepage fit check (plain HTTPS fetch by the
--     runner, robots.txt obeyed, 40 pages a Karachi day, a model only sorts
--     the page into a category). A fit adds an ai_saas_fit signal whose
--     evidence is the page's own product line.
--   outreach_email_domains: MX lookups of recipient domains (no SMTP probing).
--   outreach_mailboxes: per-mailbox sending switch, caps (brands 0..10,
--     creators 0..5, default 5 + 3), warm-up start, pause, signature, the DNS
--     check of its domain.
--
-- Gates in outreach_send_claim(), in one transaction, each send re-checked:
--   * the stream's mode (outreach_settings.send_mode_brands / _creators,
--     'approve_each'; anything else = off), the global pause
--     (send_paused), the bounce gate over the last 50 sends (>= 3 bounces
--     AND > 5%, or any spam complaint; all mailboxes, then per mailbox);
--   * first emails only while away mode allows first touches (the route
--     passes p_first_touch_ok from awayStatus());
--   * the recipient's send window (stored with the send: US / CA 10-14
--     America/New_York, UK / EU 09-17 local, else 13-17 UTC; Mon to Fri
--     local), outreach_send_window_ok();
--   * the mailbox: active, sending on, not paused, today's cap for the stream
--     after warm-up (outreach_send_mailbox_cap()), the existing rolling limit
--     (outreach_mailbox_limit(), claimed sends included), 3 minutes between
--     sends;
--   * the recipient: not on the DNC list (email or domain), no fingerprint
--     in outreach_key_hashes, not a personal email domain (brand contacts;
--     a creator's only when found on their own About page, website or link
--     page, recorded in extra.email_found_on / email_found_url), the lead not
--     deleted; nobody at the company replied, bounced, opted out or said not
--     interested (cancels); no pending Approvals item or waiting draft for
--     the lead (waits); one send in flight per company; a first email to a
--     second person only 7 days after an unanswered follow-up and at most 2
--     people per company in 30 days; a follow-up only 4 business days after
--     the first email.
-- New tables: RLS on, service_role only. Idempotent.

DO $$
BEGIN
  IF outreach_schema_version() < 28 THEN
    RAISE EXCEPTION 'Run supabase/outreach_brief_budget_basis_migration.sql first (schema 28), then this file.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'approvals' AND column_name = 'closed_reason') THEN
    RAISE EXCEPTION 'Run supabase/approval_queue_migration.sql first (approvals.closed_reason), then this file.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 29 $fn$;

-- ── Mailboxes ─────────────────────────────────────────────────────────────────
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS send_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS send_cap_brands INTEGER NOT NULL DEFAULT 5;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS send_cap_creators INTEGER NOT NULL DEFAULT 3;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS send_warmup_started_on DATE;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS send_warmup_held_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS send_paused_at TIMESTAMPTZ;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS send_pause_reason TEXT;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS send_bounce_reset_at TIMESTAMPTZ;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS sender_first_name VARCHAR(60);
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS sender_title VARCHAR(60);
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS signature VARCHAR(200);
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS dns_check JSONB;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS dns_checked_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'outreach_mailboxes_send_caps_check') THEN
    ALTER TABLE outreach_mailboxes ADD CONSTRAINT outreach_mailboxes_send_caps_check
      CHECK (send_cap_brands BETWEEN 0 AND 10 AND send_cap_creators BETWEEN 0 AND 5 AND send_warmup_held_days >= 0);
  END IF;
END $$;

-- ── Approvals: the email item ─────────────────────────────────────────────────
ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_type_check CHECK (type IN (
  'reply', 'post', 'dm', 'shortlist', 'question', 'report', 'rule_change',
  'status_change', 'database_update', 'partner_link', 'opt_out',
  'seo_proposal', 'brief', 'task', 'blog_draft', 'post_draft', 'outreach_email'));

-- ── outreach_sends ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS outreach_sends (
  id               VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  stream           VARCHAR(10)  NOT NULL CHECK (stream IN ('brand', 'creator')),
  brand_lead_id    VARCHAR(255) REFERENCES outreach_brands(lead_id) ON DELETE CASCADE,
  creator_lead_id  VARCHAR(255) REFERENCES outreach_creators(lead_id) ON DELETE CASCADE,
  contact_id       VARCHAR(255) REFERENCES outreach_brand_contacts(id) ON DELETE CASCADE,
  mailbox_id       VARCHAR(255) NOT NULL REFERENCES outreach_mailboxes(id),
  kind             VARCHAR(10)  NOT NULL CHECK (kind IN ('first', 'follow_up')),
  first_send_id    VARCHAR(255) REFERENCES outreach_sends(id) ON DELETE CASCADE,
  to_email         TEXT NOT NULL,
  to_email_norm    TEXT NOT NULL,
  to_name          TEXT,
  subject          TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  body             TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
  template         VARCHAR(40)  NOT NULL,
  line_kind        VARCHAR(30),
  line_signal_id   VARCHAR(255) REFERENCES brand_signals(id) ON DELETE SET NULL,
  line_source_url  TEXT,
  line_text        TEXT,
  country          VARCHAR(2),
  window_zone      TEXT NOT NULL,
  window_start     SMALLINT NOT NULL CHECK (window_start BETWEEN 0 AND 23),
  window_end       SMALLINT NOT NULL CHECK (window_end BETWEEN 1 AND 24),
  status           VARCHAR(20)  NOT NULL DEFAULT 'pending_approval'
                   CHECK (status IN ('pending_approval', 'approved', 'claimed', 'sent', 'failed', 'unknown', 'cancelled')),
  approval_id      VARCHAR(255) REFERENCES approvals(id) ON DELETE SET NULL,
  approved_by      VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  approved_at      TIMESTAMPTZ,
  claim_token      TEXT,
  claimed_by_key   VARCHAR(255),
  claimed_at       TIMESTAMPTZ,
  claim_expires_at TIMESTAMPTZ,
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TIMESTAMPTZ,
  message_id       TEXT,
  smtp_response    TEXT,
  error            TEXT,
  log_error        TEXT,
  activity_id      VARCHAR(255),
  sent_at          TIMESTAMPTZ,
  bounced_at       TIMESTAMPTZ,
  complaint_at     TIMESTAMPTZ,
  cancelled_reason TEXT,
  planned_on       DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Karachi')::date),
  created_by       VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((stream = 'brand') = (brand_lead_id IS NOT NULL AND contact_id IS NOT NULL)),
  CHECK ((stream = 'creator') = (creator_lead_id IS NOT NULL)),
  CHECK ((kind = 'follow_up') = (first_send_id IS NOT NULL)),
  CHECK (window_end > window_start)
);
-- One first email and one follow-up per person, ever (a cancelled one frees it).
CREATE UNIQUE INDEX IF NOT EXISTS outreach_sends_contact_kind_key ON outreach_sends (contact_id, kind) WHERE contact_id IS NOT NULL AND status <> 'cancelled';
CREATE UNIQUE INDEX IF NOT EXISTS outreach_sends_creator_kind_key ON outreach_sends (creator_lead_id, kind) WHERE creator_lead_id IS NOT NULL AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS outreach_sends_status_idx ON outreach_sends (status, approved_at);
CREATE INDEX IF NOT EXISTS outreach_sends_brand_idx ON outreach_sends (brand_lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS outreach_sends_mailbox_idx ON outreach_sends (mailbox_id, claimed_at DESC);
CREATE INDEX IF NOT EXISTS outreach_sends_sent_idx ON outreach_sends (sent_at DESC) WHERE sent_at IS NOT NULL;
ALTER TABLE outreach_sends ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_sends FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outreach_sends TO service_role;

-- ── brand_fit_checks ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS brand_fit_checks (
  id                  VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  lead_id             VARCHAR(255) NOT NULL REFERENCES outreach_brands(lead_id) ON DELETE CASCADE,
  url                 TEXT NOT NULL CHECK (url ~ '^https://'),
  final_url           TEXT CHECK (final_url IS NULL OR final_url ~ '^https://'),
  http_status         INTEGER,
  outcome             VARCHAR(20) NOT NULL CHECK (outcome IN ('fit', 'not_fit', 'unclear', 'unreadable', 'robots_blocked')),
  category            VARCHAR(20) CHECK (category IS NULL OR category IN ('ai', 'saas', 'devtool', 'security', 'data', 'productivity', 'other_tech', 'not_tech', 'unclear')),
  product_line        TEXT CHECK (product_line IS NULL OR length(product_line) BETWEEN 1 AND 300),
  product_line_source VARCHAR(20) CHECK (product_line_source IS NULL OR product_line_source IN ('meta_description', 'og_description', 'h1', 'title')),
  model               VARCHAR(60),
  signal_id           VARCHAR(255) REFERENCES brand_signals(id) ON DELETE SET NULL,
  decision            VARCHAR(20) CHECK (decision IS NULL OR decision IN ('confirmed_not_fit', 'marked_fit')),
  decided_by          VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  decided_at          TIMESTAMPTZ,
  agent_key_id        VARCHAR(255),
  checked_on          DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Karachi')::date),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brand_fit_checks_lead_idx ON brand_fit_checks (lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS brand_fit_checks_day_idx ON brand_fit_checks (checked_on);
ALTER TABLE brand_fit_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON brand_fit_checks FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.brand_fit_checks TO service_role;

-- ── outreach_email_domains (MX cache) ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS outreach_email_domains (
  domain     TEXT PRIMARY KEY,
  mx_ok      BOOLEAN NOT NULL,
  mx_hosts   TEXT[] NOT NULL DEFAULT '{}',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE outreach_email_domains ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_email_domains FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outreach_email_domains TO service_role;

-- ── Pure helpers (mirrored in src/lib/outreach/sending.ts: change both) ──────

-- Mon to Fri, from p_start (inclusive) to the hour before p_end, in the zone.
CREATE OR REPLACE FUNCTION outreach_send_window_ok(p_zone TEXT, p_start SMALLINT, p_end SMALLINT, p_at TIMESTAMPTZ)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT extract(isodow FROM (p_at AT TIME ZONE p_zone)) < 6
     AND extract(hour FROM (p_at AT TIME ZONE p_zone)) >= p_start
     AND extract(hour FROM (p_at AT TIME ZONE p_zone)) < p_end
$$;

-- Working days (Mon to Fri) after p_from up to p_to.
CREATE OR REPLACE FUNCTION outreach_business_days_between(p_from DATE, p_to DATE) RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_to <= p_from THEN 0 ELSE (
    SELECT count(*)::integer FROM generate_series(p_from + 1, p_to, interval '1 day') d
    WHERE extract(isodow FROM d) < 6) END
$$;

-- The date n working days after p_from.
CREATE OR REPLACE FUNCTION outreach_add_business_days(p_from DATE, p_n INTEGER) RETURNS DATE
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE d DATE := p_from; n INTEGER := 0;
BEGIN
  WHILE n < p_n LOOP
    d := d + 1;
    IF extract(isodow FROM d) < 6 THEN n := n + 1; END IF;
  END LOOP;
  RETURN d;
END;
$$;

-- Today's cap for one stream on one mailbox: warm-up week 1 = 2 + 1,
-- week 2 = 3 + 2, week 3 = 5 + 3, then +1 each a week, never above the cap
-- set on the mailbox. Not sending yet = week 1. Held days push the weeks back.
CREATE OR REPLACE FUNCTION outreach_send_mailbox_cap(
  p_started DATE, p_held INTEGER, p_cap INTEGER, p_stream TEXT, p_today DATE
) RETURNS INTEGER LANGUAGE sql IMMUTABLE AS $$
  WITH w AS (
    SELECT CASE WHEN p_started IS NULL THEN 0 ELSE greatest(0, (p_today - p_started - coalesce(p_held, 0)) / 7) END AS week
  )
  SELECT least(coalesce(p_cap, 0), CASE
    WHEN p_stream = 'brand' THEN CASE week WHEN 0 THEN 2 WHEN 1 THEN 3 WHEN 2 THEN 5 ELSE 5 + (week - 2) END
    ELSE CASE week WHEN 0 THEN 1 WHEN 1 THEN 2 WHEN 2 THEN 3 ELSE 3 + (week - 2) END END)
  FROM w
$$;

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
  -- only when found on their own About page, website or link page, with the
  -- page recorded (extra.email_found_on / email_found_url). Mirrors
  -- creatorEmailProblem() in src/lib/outreach/sending.ts.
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
    IF outreach_personal_email_domain(v_dom)
       AND NOT (coalesce(v_lead.extra ->> 'email_found_on', '') IN ('about_page', 'website', 'link_page')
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

-- ── Draft: the planner's rows, with their Approvals items ────────────────────
-- p_rows: [{stream, brand_lead_id, contact_id, mailbox_id, kind, first_send_id,
--   to_email, to_email_norm, to_name, subject, body, template, line_kind,
--   line_signal_id, line_source_url, line_text, country, window_zone,
--   window_start, window_end, approval: {subject, note, payload}}]
-- First emails stop at p_first_cap pending (today's capacity, outside the
-- 25-item cap); follow-ups are never capped. A row already drafted for that
-- person is skipped (unique index), so the planner can run every 10 minutes.
CREATE OR REPLACE FUNCTION outreach_send_draft(p_rows JSONB, p_first_cap INTEGER, p_user_id VARCHAR) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  r JSONB;
  v_send outreach_sends%ROWTYPE;
  v_pending INTEGER;
  v_added INTEGER := 0; v_skipped INTEGER := 0; v_capped INTEGER := 0;
  v_blocker TEXT;
  v_approval VARCHAR;
  v_ids JSONB := '[]'::jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('outreach_send_plan'));
  SELECT count(*) INTO v_pending FROM outreach_sends WHERE kind = 'first' AND status = 'pending_approval';
  FOR r IN SELECT * FROM jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) LOOP
    IF r ->> 'kind' = 'first' AND v_pending >= coalesce(p_first_cap, 0) THEN
      v_capped := v_capped + 1;
      CONTINUE;
    END IF;
    BEGIN
      INSERT INTO outreach_sends (stream, brand_lead_id, creator_lead_id, contact_id, mailbox_id, kind, first_send_id,
        to_email, to_email_norm, to_name, subject, body, template, line_kind, line_signal_id, line_source_url, line_text,
        country, window_zone, window_start, window_end, created_by)
      VALUES (r ->> 'stream', nullif(r ->> 'brand_lead_id', ''), nullif(r ->> 'creator_lead_id', ''), nullif(r ->> 'contact_id', ''),
        r ->> 'mailbox_id', r ->> 'kind', nullif(r ->> 'first_send_id', ''),
        r ->> 'to_email', lower(btrim(r ->> 'to_email_norm')), nullif(r ->> 'to_name', ''), r ->> 'subject', r ->> 'body', r ->> 'template',
        nullif(r ->> 'line_kind', ''), nullif(r ->> 'line_signal_id', ''), nullif(r ->> 'line_source_url', ''), nullif(r ->> 'line_text', ''),
        nullif(r ->> 'country', ''), r ->> 'window_zone', (r ->> 'window_start')::smallint, (r ->> 'window_end')::smallint, p_user_id)
      RETURNING * INTO v_send;
    EXCEPTION WHEN unique_violation THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END;
    v_blocker := outreach_send_blocker(v_send);
    IF v_blocker IS NOT NULL THEN
      DELETE FROM outreach_sends WHERE id = v_send.id;
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    -- The body is the item's draft (edited on the card like a reply); the
    -- email subject sits in the payload.
    INSERT INTO approvals (type, agent, priority, lead_type, lead_id, subject, note, draft, context, payload, dedupe_key)
    VALUES ('outreach_email', 'sender', 'normal', v_send.stream, coalesce(v_send.brand_lead_id, v_send.creator_lead_id),
            left(coalesce(r #>> '{approval,subject}', v_send.subject), 300), r #>> '{approval,note}', v_send.body,
            jsonb_build_object('send_id', v_send.id, 'kind', v_send.kind, 'mailbox_id', v_send.mailbox_id),
            coalesce(r #> '{approval,payload}', '{}'::jsonb) || jsonb_build_object('send_id', v_send.id),
            'send:' || v_send.id)
    RETURNING id INTO v_approval;
    UPDATE outreach_sends SET approval_id = v_approval WHERE id = v_send.id;
    IF v_send.kind = 'first' THEN v_pending := v_pending + 1; END IF;
    v_added := v_added + 1;
    v_ids := v_ids || to_jsonb(v_send.id);
  END LOOP;
  RETURN jsonb_build_object('added', v_added, 'skipped', v_skipped, 'capped', v_capped, 'pending_first', v_pending, 'send_ids', v_ids);
END;
$$;

-- ── Decision: an Approvals decision moves its send ───────────────────────────
-- approve -> approved (the claim takes it in its window); edit_approve also
-- replaces subject / body (checked by the API first); reject -> cancelled.
CREATE OR REPLACE FUNCTION outreach_send_decide(p_send_id VARCHAR, p_decision TEXT, p_subject TEXT, p_body TEXT, p_user_id VARCHAR)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE v_send outreach_sends%ROWTYPE;
BEGIN
  SELECT * INTO v_send FROM outreach_sends WHERE id = p_send_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_send_not_found'; END IF;
  IF v_send.status <> 'pending_approval' THEN
    RETURN jsonb_build_object('status', v_send.status, 'changed', false);
  END IF;
  IF p_decision IN ('approve', 'edit_approve') THEN
    UPDATE outreach_sends SET status = 'approved', approved_by = p_user_id, approved_at = now(), updated_at = now(),
      subject = CASE WHEN p_decision = 'edit_approve' AND p_subject IS NOT NULL THEN p_subject ELSE subject END,
      body = CASE WHEN p_decision = 'edit_approve' AND p_body IS NOT NULL THEN p_body ELSE body END
    WHERE id = p_send_id;
    RETURN jsonb_build_object('status', 'approved', 'changed', true);
  ELSIF p_decision = 'reject' THEN
    UPDATE outreach_sends SET status = 'cancelled', cancelled_reason = 'rejected', updated_at = now() WHERE id = p_send_id;
    RETURN jsonb_build_object('status', 'cancelled', 'changed', true);
  END IF;
  RAISE EXCEPTION 'outreach_bad_action';
END;
$$;

-- ── Claim ─────────────────────────────────────────────────────────────────────
-- Returns the sends the runner should send now (at most p_limit, one per
-- mailbox per call, the oldest approved first) and why the rest wait.
CREATE OR REPLACE FUNCTION outreach_send_claim(p_key_id VARCHAR, p_limit INTEGER, p_first_touch_ok BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_day_start TIMESTAMPTZ := ((now() AT TIME ZONE 'Asia/Karachi')::date::timestamp AT TIME ZONE 'Asia/Karachi');
  v_modes JSONB;
  v_gate JSONB;
  v_mgate JSONB;
  v_s outreach_sends%ROWTYPE;
  v_mb RECORD;
  v_blocker TEXT;
  v_cap INTEGER; v_used INTEGER; v_limit INTEGER; v_window INTEGER;
  v_first outreach_sends%ROWTYPE;
  v_token TEXT;
  v_used_mailboxes TEXT[] := '{}';
  v_out JSONB := '[]'::jsonb;
  v_skip JSONB := '{}'::jsonb;
  v_unknown INTEGER;
  v_n INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('outreach_send_claim'));

  -- A claim with no result in time: we can't know whether it went. Never resent.
  UPDATE outreach_sends SET status = 'unknown', error = coalesce(error, 'claim expired without a result'), updated_at = v_now
  WHERE status = 'claimed' AND claim_expires_at < v_now;
  GET DIAGNOSTICS v_unknown = ROW_COUNT;

  IF EXISTS (SELECT 1 FROM outreach_settings WHERE key = 'send_paused') THEN
    RETURN jsonb_build_object('paused', true, 'sends', '[]'::jsonb, 'expired_claims', v_unknown);
  END IF;
  v_gate := outreach_send_bounce_gate(NULL);
  IF (v_gate ->> 'tripped')::boolean THEN
    INSERT INTO outreach_settings (key, value, updated_at)
    VALUES ('send_paused', jsonb_build_object('at', v_now, 'reason', 'bounce_gate', 'gate', v_gate), v_now)
    ON CONFLICT (key) DO NOTHING;
    RETURN jsonb_build_object('paused', true, 'reason', 'bounce_gate', 'gate', v_gate, 'sends', '[]'::jsonb, 'expired_claims', v_unknown);
  END IF;

  SELECT jsonb_object_agg(key, value) INTO v_modes FROM outreach_settings WHERE key IN ('send_mode_brands', 'send_mode_creators');
  v_modes := coalesce(v_modes, '{}'::jsonb);

  FOR v_s IN
    SELECT * FROM outreach_sends
    WHERE status = 'approved' AND (next_attempt_at IS NULL OR next_attempt_at <= v_now)
    ORDER BY approved_at, id
    LIMIT 200
    FOR UPDATE SKIP LOCKED
  LOOP
    EXIT WHEN v_n >= greatest(coalesce(p_limit, 1), 1);
    IF coalesce(v_modes ->> CASE WHEN v_s.stream = 'brand' THEN 'send_mode_brands' ELSE 'send_mode_creators' END, 'off') <> 'approve_each' THEN
      v_skip := jsonb_set(v_skip, '{mode_off}', to_jsonb(coalesce((v_skip ->> 'mode_off')::int, 0) + 1)); CONTINUE;
    END IF;
    IF v_s.kind = 'first' AND NOT coalesce(p_first_touch_ok, false) THEN
      v_skip := jsonb_set(v_skip, '{away}', to_jsonb(coalesce((v_skip ->> 'away')::int, 0) + 1)); CONTINUE;
    END IF;
    IF NOT outreach_send_window_ok(v_s.window_zone, v_s.window_start, v_s.window_end, v_now) THEN
      v_skip := jsonb_set(v_skip, '{window}', to_jsonb(coalesce((v_skip ->> 'window')::int, 0) + 1)); CONTINUE;
    END IF;
    IF v_s.mailbox_id = ANY(v_used_mailboxes) THEN
      v_skip := jsonb_set(v_skip, '{spacing}', to_jsonb(coalesce((v_skip ->> 'spacing')::int, 0) + 1)); CONTINUE;
    END IF;

    v_blocker := outreach_send_blocker(v_s);
    IF v_blocker IS NOT NULL THEN
      UPDATE outreach_sends SET status = 'cancelled', cancelled_reason = v_blocker, updated_at = v_now WHERE id = v_s.id;
      v_skip := jsonb_set(v_skip, '{cancelled}', to_jsonb(coalesce((v_skip ->> 'cancelled')::int, 0) + 1)); CONTINUE;
    END IF;

    -- Waits: a decision or a draft pending on the lead, or another send in flight there.
    IF EXISTS (SELECT 1 FROM approvals a WHERE a.status = 'pending' AND a.type <> 'outreach_email'
               AND a.lead_id = coalesce(v_s.brand_lead_id, v_s.creator_lead_id))
       OR (v_s.creator_lead_id IS NOT NULL AND EXISTS (SELECT 1 FROM outreach_pending_drafts p WHERE p.lead_id = v_s.creator_lead_id AND p.status = 'waiting'))
       OR EXISTS (SELECT 1 FROM outreach_sends o WHERE o.status IN ('claimed', 'unknown') AND o.id <> v_s.id
                  AND coalesce(o.brand_lead_id, o.creator_lead_id) = coalesce(v_s.brand_lead_id, v_s.creator_lead_id)) THEN
      v_skip := jsonb_set(v_skip, '{lead_busy}', to_jsonb(coalesce((v_skip ->> 'lead_busy')::int, 0) + 1)); CONTINUE;
    END IF;

    IF v_s.kind = 'follow_up' THEN
      SELECT * INTO v_first FROM outreach_sends WHERE id = v_s.first_send_id;
      IF v_first.status <> 'sent' OR outreach_business_days_between((v_first.sent_at AT TIME ZONE 'Asia/Karachi')::date, v_today) < 4 THEN
        v_skip := jsonb_set(v_skip, '{not_due}', to_jsonb(coalesce((v_skip ->> 'not_due')::int, 0) + 1)); CONTINUE;
      END IF;
    ELSIF v_s.stream = 'brand' THEN
      -- A second person at the company: 7 days after an unanswered follow-up, 2 people in 30 days at most.
      IF EXISTS (SELECT 1 FROM outreach_sends o WHERE o.brand_lead_id = v_s.brand_lead_id AND o.kind = 'first'
                 AND o.status = 'sent' AND o.contact_id <> v_s.contact_id) THEN
        IF (SELECT count(DISTINCT o.contact_id) FROM outreach_sends o WHERE o.brand_lead_id = v_s.brand_lead_id
            AND o.kind = 'first' AND o.status = 'sent' AND o.sent_at > v_now - interval '30 days') >= 2
           OR NOT EXISTS (SELECT 1 FROM outreach_sends o WHERE o.brand_lead_id = v_s.brand_lead_id AND o.kind = 'follow_up'
                          AND o.status = 'sent' AND o.sent_at <= v_now - interval '7 days')
           OR EXISTS (SELECT 1 FROM outreach_sends o WHERE o.brand_lead_id = v_s.brand_lead_id AND o.kind = 'follow_up'
                      AND o.status = 'sent' AND o.sent_at > v_now - interval '7 days') THEN
          v_skip := jsonb_set(v_skip, '{company_wait}', to_jsonb(coalesce((v_skip ->> 'company_wait')::int, 0) + 1)); CONTINUE;
        END IF;
      END IF;
    END IF;

    SELECT * INTO v_mb FROM outreach_mailboxes WHERE id = v_s.mailbox_id FOR UPDATE;
    IF NOT FOUND OR NOT v_mb.is_active OR NOT v_mb.send_enabled OR v_mb.send_paused_at IS NOT NULL THEN
      v_skip := jsonb_set(v_skip, '{mailbox_off}', to_jsonb(coalesce((v_skip ->> 'mailbox_off')::int, 0) + 1)); CONTINUE;
    END IF;
    v_mgate := outreach_send_bounce_gate(v_mb.id);
    IF (v_mgate ->> 'tripped')::boolean THEN
      UPDATE outreach_mailboxes SET send_paused_at = v_now, send_pause_reason = 'bounce_gate' WHERE id = v_mb.id;
      v_skip := jsonb_set(v_skip, '{mailbox_paused}', to_jsonb(coalesce((v_skip ->> 'mailbox_paused')::int, 0) + 1)); CONTINUE;
    END IF;
    v_cap := outreach_send_mailbox_cap(v_mb.send_warmup_started_on, v_mb.send_warmup_held_days,
               CASE WHEN v_s.stream = 'brand' THEN v_mb.send_cap_brands ELSE v_mb.send_cap_creators END, v_s.stream, v_today);
    SELECT count(*) INTO v_used FROM outreach_sends
    WHERE mailbox_id = v_mb.id AND stream = v_s.stream AND status IN ('claimed', 'sent', 'unknown') AND claimed_at >= v_day_start;
    IF v_used >= v_cap THEN
      v_skip := jsonb_set(v_skip, '{mailbox_cap}', to_jsonb(coalesce((v_skip ->> 'mailbox_cap')::int, 0) + 1)); CONTINUE;
    END IF;
    -- The mailbox's own rolling limit, manual sends and claimed sends together.
    v_limit := outreach_mailbox_limit(v_mb.start_date, v_mb.is_personal, v_mb.custom_limit, v_today);
    SELECT count(*) INTO v_window FROM outreach_activity
    WHERE mailbox_id = v_mb.id AND action IN ('contacted', 'followed_up') AND undone_at IS NULL
      AND created_at > v_now - make_interval(hours => outreach_mailbox_window_hours());
    v_window := v_window + (SELECT count(*) FROM outreach_sends WHERE mailbox_id = v_mb.id AND status = 'claimed');
    IF v_window >= v_limit THEN
      v_skip := jsonb_set(v_skip, '{mailbox_limit}', to_jsonb(coalesce((v_skip ->> 'mailbox_limit')::int, 0) + 1)); CONTINUE;
    END IF;
    IF EXISTS (SELECT 1 FROM outreach_sends WHERE mailbox_id = v_mb.id AND claimed_at > v_now - interval '3 minutes') THEN
      v_skip := jsonb_set(v_skip, '{spacing}', to_jsonb(coalesce((v_skip ->> 'spacing')::int, 0) + 1)); CONTINUE;
    END IF;

    v_token := gen_random_uuid()::text;
    UPDATE outreach_sends SET status = 'claimed', claim_token = v_token, claimed_by_key = p_key_id, claimed_at = v_now,
      claim_expires_at = v_now + interval '15 minutes', attempts = attempts + 1, updated_at = v_now
    WHERE id = v_s.id;
    v_used_mailboxes := v_used_mailboxes || v_mb.id::text;
    v_n := v_n + 1;
    v_out := v_out || jsonb_build_object(
      'id', v_s.id, 'claim_token', v_token, 'stream', v_s.stream, 'kind', v_s.kind,
      'mailbox_id', v_mb.id, 'from', v_mb.address, 'from_name', nullif(btrim(coalesce(v_mb.signature, '')), ''),
      'to', v_s.to_email, 'to_name', v_s.to_name, 'subject', v_s.subject, 'body', v_s.body,
      'in_reply_to', CASE WHEN v_s.kind = 'follow_up' THEN v_first.message_id END,
      'claim_expires_at', v_now + interval '15 minutes');
  END LOOP;

  RETURN jsonb_build_object('paused', false, 'sends', v_out, 'skipped', v_skip, 'expired_claims', v_unknown);
END;
$$;

-- ── Result ────────────────────────────────────────────────────────────────────
-- p_outcome: sent | retry (temporary SMTP error: back to approved in 30
-- minutes, 3 tries) | failed (permanent, not about the recipient) |
-- rejected (the server refused the recipient: a hard bounce, logged as
-- bounced, which puts the email on the DNC list) | unknown (the runner
-- can't tell whether it went). Sent logs the action through
-- outreach_log_action() as the sender agent; if logging fails the send stays
-- sent and log_error says why (the email went; never lose that).
CREATE OR REPLACE FUNCTION outreach_send_result(
  p_send_id VARCHAR, p_token TEXT, p_outcome TEXT, p_message_id TEXT, p_smtp_response TEXT, p_error TEXT, p_user_id VARCHAR
) RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
  v_s outreach_sends%ROWTYPE;
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_log JSONB;
  v_lead_type TEXT;
  v_lead TEXT;
BEGIN
  SELECT * INTO v_s FROM outreach_sends WHERE id = p_send_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'outreach_send_not_found'; END IF;
  IF v_s.claim_token IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'outreach_send_bad_claim'; END IF;
  -- The same result again (a retried report) changes nothing.
  IF v_s.status = 'sent' AND p_outcome = 'sent' THEN
    RETURN jsonb_build_object('status', 'sent', 'replayed', true, 'log_error', v_s.log_error);
  END IF;
  IF v_s.status NOT IN ('claimed', 'unknown') THEN RAISE EXCEPTION 'outreach_send_not_claimed' USING DETAIL = v_s.status; END IF;

  v_lead_type := v_s.stream;
  v_lead := coalesce(v_s.brand_lead_id, v_s.creator_lead_id);

  IF p_outcome = 'sent' THEN
    UPDATE outreach_sends SET status = 'sent', sent_at = now(), message_id = left(p_message_id, 300),
      smtp_response = left(p_smtp_response, 500), error = NULL, updated_at = now()
    WHERE id = v_s.id;
    UPDATE outreach_mailboxes SET send_warmup_started_on = coalesce(send_warmup_started_on, v_today) WHERE id = v_s.mailbox_id;
    BEGIN
      v_log := outreach_log_action(v_lead_type, v_lead, p_user_id, CASE WHEN v_s.kind = 'first' THEN 'contacted' ELSE 'followed_up' END,
                                   v_s.mailbox_id, 'email', v_s.contact_id, CASE WHEN v_s.kind = 'first' THEN v_s.subject END);
      UPDATE outreach_sends SET activity_id = v_log ->> 'activity_id' WHERE id = v_s.id;
      -- Follow-up date: 4 working days after the first email (the log sets +4 calendar days).
      IF v_s.kind = 'first' THEN
        IF v_s.contact_id IS NOT NULL THEN
          UPDATE outreach_brand_contacts SET follow_up_date = outreach_add_business_days(v_today, 4) WHERE id = v_s.contact_id AND status = 'contacted';
        ELSE
          UPDATE outreach_creators SET follow_up_date = outreach_add_business_days(v_today, 4) WHERE lead_id = v_lead AND status = 'contacted';
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      UPDATE outreach_sends SET log_error = left(SQLERRM, 300) WHERE id = v_s.id;
    END;
    RETURN jsonb_build_object('status', 'sent', 'replayed', false, 'log', v_log);
  ELSIF p_outcome = 'retry' THEN
    UPDATE outreach_sends SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'approved' END,
      next_attempt_at = now() + interval '30 minutes', error = left(p_error, 500), smtp_response = left(p_smtp_response, 500),
      claim_token = NULL, updated_at = now()
    WHERE id = v_s.id;
    RETURN jsonb_build_object('status', CASE WHEN v_s.attempts >= 3 THEN 'failed' ELSE 'approved' END);
  ELSIF p_outcome = 'failed' THEN
    UPDATE outreach_sends SET status = 'failed', error = left(p_error, 500), smtp_response = left(p_smtp_response, 500), updated_at = now()
    WHERE id = v_s.id;
    RETURN jsonb_build_object('status', 'failed');
  ELSIF p_outcome = 'rejected' THEN
    UPDATE outreach_sends SET status = 'failed', bounced_at = now(), sent_at = now(), error = left(p_error, 500),
      smtp_response = left(p_smtp_response, 500), updated_at = now()
    WHERE id = v_s.id;
    BEGIN
      -- The bounce needs a send first in the CRM's eyes: log contacted, then bounced.
      PERFORM outreach_log_action(v_lead_type, v_lead, p_user_id, CASE WHEN v_s.kind = 'first' THEN 'contacted' ELSE 'followed_up' END,
                                  v_s.mailbox_id, 'email', v_s.contact_id, NULL);
      PERFORM outreach_log_action(v_lead_type, v_lead, p_user_id, 'bounced', v_s.mailbox_id, 'email', v_s.contact_id, NULL);
    EXCEPTION WHEN others THEN
      UPDATE outreach_sends SET log_error = left(SQLERRM, 300) WHERE id = v_s.id;
    END;
    RETURN jsonb_build_object('status', 'failed', 'bounced', true);
  ELSIF p_outcome = 'unknown' THEN
    UPDATE outreach_sends SET status = 'unknown', error = left(coalesce(p_error, 'the runner could not tell whether it went'), 500), updated_at = now()
    WHERE id = v_s.id;
    RETURN jsonb_build_object('status', 'unknown');
  END IF;
  RAISE EXCEPTION 'outreach_bad_action';
END;
$$;

-- The bounce gate over the last 50 sends (one mailbox, or all when null)
-- since the last reset: tripped at >= 3 bounces AND more than 5%, or any
-- spam complaint. A recipient the SMTP server refused (`rejected`: status
-- failed with bounced_at) counts as a send that bounced.
CREATE OR REPLACE FUNCTION outreach_send_bounce_gate(p_mailbox_id VARCHAR) RETURNS JSONB
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_reset TIMESTAMPTZ;
  v_sends INTEGER; v_bounces INTEGER; v_complaints INTEGER;
BEGIN
  IF p_mailbox_id IS NULL THEN
    SELECT nullif(value #>> '{}', '')::timestamptz INTO v_reset FROM outreach_settings WHERE key = 'send_bounce_reset_at';
  ELSE
    SELECT send_bounce_reset_at INTO v_reset FROM outreach_mailboxes WHERE id = p_mailbox_id;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE bounced_at IS NOT NULL), count(*) FILTER (WHERE complaint_at IS NOT NULL)
    INTO v_sends, v_bounces, v_complaints
  FROM (SELECT bounced_at, complaint_at FROM outreach_sends
        WHERE sent_at IS NOT NULL AND (status = 'sent' OR (status = 'failed' AND bounced_at IS NOT NULL))
          AND (p_mailbox_id IS NULL OR mailbox_id = p_mailbox_id)
          AND (v_reset IS NULL OR sent_at > v_reset)
        ORDER BY sent_at DESC LIMIT 50) s;
  RETURN jsonb_build_object('sends', v_sends, 'bounces', v_bounces, 'complaints', v_complaints,
    'tripped', v_complaints > 0 OR (v_bounces >= 3 AND v_bounces * 100 > v_sends * 5));
END;
$$;

-- ── A reply, bounce or opt-out arrives (any source: Agent 5's approved items,
-- a person's action): mark the bounce on the send it answers, and cancel
-- every unsent email to that company or creator, closing its Approvals item.
CREATE OR REPLACE FUNCTION outreach_sends_after_activity() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.lead_type NOT IN ('brand', 'creator') OR NEW.lead_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.action = 'bounced' THEN
    UPDATE outreach_sends SET bounced_at = now(), updated_at = now()
    WHERE id = (SELECT id FROM outreach_sends
                WHERE status = 'sent' AND bounced_at IS NULL
                  AND coalesce(brand_lead_id, creator_lead_id) = NEW.lead_id
                  AND (NEW.contact_id IS NULL OR contact_id = NEW.contact_id)
                ORDER BY sent_at DESC LIMIT 1);
  END IF;
  IF NEW.action IN ('replied', 'bounced', 'opted_out', 'not_interested', 'call_booked', 'won', 'signed_up') THEN
    WITH c AS (
      UPDATE outreach_sends SET status = 'cancelled', cancelled_reason = 'stopped_' || NEW.action, updated_at = now()
      WHERE status IN ('pending_approval', 'approved') AND coalesce(brand_lead_id, creator_lead_id) = NEW.lead_id
      RETURNING approval_id
    )
    UPDATE approvals SET status = 'rejected', decided_at = now(), decided_by = NULL, closed_reason = 'superseded',
      decision_note = 'Closed: the ' || NEW.lead_type || ' answered (' || NEW.action || '), so this email is not sent.'
    WHERE id IN (SELECT approval_id FROM c WHERE approval_id IS NOT NULL) AND status = 'pending';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS outreach_sends_after_activity ON outreach_activity;
CREATE TRIGGER outreach_sends_after_activity AFTER INSERT ON outreach_activity
  FOR EACH ROW EXECUTE FUNCTION outreach_sends_after_activity();

-- ── The queue: what the planner drafts next ──────────────────────────────────
-- Every Found brand with a work-email contact, by score (signals), then the
-- newest signal, then lead id. A brand waits with a reason instead of being
-- drafted: no line (no signal the first line names), not a fit, or nothing
-- left to contact. `line` = the best signal for the first line: a sighting,
-- then funding, launch, the homepage fit line, YC; competitor_of is never a
-- line (the brand we work with stays internal).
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
    WHERE b.deleted_at IS NULL AND b.status = 'found' AND b.list IN ('yc', 'apollo', 'sponsor', 'manual')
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

-- Follow-ups due (4 working days after a sent first email, the person still
-- at contacted) and second people at a company (7 days after an unanswered
-- follow-up, 2 people in 30 days at most). The planner drafts both.
CREATE OR REPLACE FUNCTION outreach_send_due(p_limit INTEGER) RETURNS JSONB
LANGUAGE plpgsql STABLE AS $fn$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_result JSONB;
BEGIN
  SELECT jsonb_build_object(
    'follow_ups', coalesce((
      SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT o.id AS first_send_id, o.brand_lead_id, o.contact_id, o.mailbox_id, o.to_email, o.to_email_norm, o.to_name,
               o.subject, o.country, o.window_zone, o.window_start, o.window_end, b.company, c.first_name
        FROM outreach_sends o
        JOIN outreach_brands b ON b.lead_id = o.brand_lead_id
        JOIN outreach_brand_contacts c ON c.id = o.contact_id
        WHERE o.stream = 'brand' AND o.kind = 'first' AND o.status = 'sent' AND o.bounced_at IS NULL
          AND c.status = 'contacted' AND c.deleted_at IS NULL AND b.deleted_at IS NULL
          AND outreach_business_days_between((o.sent_at AT TIME ZONE 'Asia/Karachi')::date, v_today) >= 4
          AND NOT EXISTS (SELECT 1 FROM outreach_sends f WHERE f.first_send_id = o.id AND f.status <> 'cancelled')
        ORDER BY o.sent_at LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)) x), '[]'::jsonb),
    'next_contacts', coalesce((
      SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT b.lead_id AS brand_lead_id, b.company, b.country,
               (SELECT o.mailbox_id FROM outreach_sends o WHERE o.brand_lead_id = b.lead_id AND o.status = 'sent' ORDER BY o.sent_at DESC LIMIT 1) AS mailbox_id,
               (SELECT jsonb_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'title', c.title,
                                          'email', c.email, 'email_norm', c.email_norm, 'role_tag', c.role_tag)
                FROM outreach_brand_contacts c
                WHERE c.lead_id = b.lead_id AND c.deleted_at IS NULL AND c.status = 'found' AND c.email_norm IS NOT NULL
                  AND NOT outreach_personal_email_domain(split_part(c.email_norm, '@', 2))
                  AND NOT EXISTS (SELECT 1 FROM outreach_dnc d WHERE (d.key_type = 'email' AND d.key_value = c.email_norm)
                                  OR (d.key_type = 'domain' AND d.key_value = split_part(c.email_norm, '@', 2)))
                  AND NOT EXISTS (SELECT 1 FROM outreach_sends s2 WHERE s2.contact_id = c.id AND s2.status <> 'cancelled')
                ORDER BY CASE c.role_tag WHEN 'decision_maker' THEN 0 WHEN 'marketing' THEN 1 WHEN 'partnerships' THEN 2 ELSE 3 END,
                         c.is_primary DESC, c.created_at, c.id LIMIT 1) AS contact,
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
        WHERE b.deleted_at IS NULL AND b.status IN ('contacted', 'followed_up', 'no_reply')
          AND EXISTS (SELECT 1 FROM outreach_sends f WHERE f.brand_lead_id = b.lead_id AND f.kind = 'follow_up' AND f.status = 'sent')
          AND NOT EXISTS (SELECT 1 FROM outreach_sends f WHERE f.brand_lead_id = b.lead_id AND f.kind = 'follow_up' AND f.status = 'sent'
                          AND f.sent_at > now() - interval '7 days')
          AND NOT EXISTS (SELECT 1 FROM outreach_sends f WHERE f.brand_lead_id = b.lead_id AND f.status IN ('pending_approval', 'approved', 'claimed', 'unknown'))
          AND NOT EXISTS (SELECT 1 FROM outreach_brand_contacts c WHERE c.lead_id = b.lead_id
                          AND c.status IN ('replied', 'bounced', 'opted_out', 'not_interested'))
          AND (SELECT count(DISTINCT o.contact_id) FROM outreach_sends o WHERE o.brand_lead_id = b.lead_id AND o.kind = 'first'
               AND o.status = 'sent' AND o.sent_at > now() - interval '30 days') < 2
        ORDER BY b.lead_id LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)) x
      WHERE x.contact IS NOT NULL AND x.mailbox_id IS NOT NULL), '[]'::jsonb))
  INTO v_result;
  RETURN v_result;
END;
$fn$;

-- ── Fit check results ─────────────────────────────────────────────────────────
-- One row per homepage checked. A fit with the page's own product line adds
-- an ai_saas_fit signal (evidence = that line, source = the page). Pages a
-- Karachi day: at most p_daily_max (40) rows, checked here under one lock.
CREATE OR REPLACE FUNCTION outreach_fit_check_add(
  p_lead_id VARCHAR, p_url TEXT, p_final_url TEXT, p_http_status INTEGER, p_outcome TEXT, p_category TEXT,
  p_product_line TEXT, p_line_source TEXT, p_model TEXT, p_key_id VARCHAR, p_user_id VARCHAR, p_daily_max INTEGER
) RETURNS JSONB LANGUAGE plpgsql AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'Asia/Karachi')::date;
  v_row brand_fit_checks%ROWTYPE;
  v_sig JSONB;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('brand_fit_checks_day'));
  IF (SELECT count(*) FROM brand_fit_checks WHERE checked_on = v_today) >= coalesce(p_daily_max, 40) THEN
    RAISE EXCEPTION 'outreach_fit_daily_cap' USING DETAIL = coalesce(p_daily_max, 40)::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM outreach_brands WHERE lead_id = p_lead_id AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'outreach_not_found' USING DETAIL = p_lead_id;
  END IF;
  INSERT INTO brand_fit_checks (lead_id, url, final_url, http_status, outcome, category, product_line, product_line_source, model, agent_key_id)
  VALUES (p_lead_id, p_url, p_final_url, p_http_status, p_outcome, p_category, nullif(btrim(p_product_line), ''), p_line_source, p_model, p_key_id)
  RETURNING * INTO v_row;
  IF p_outcome = 'fit' AND v_row.product_line IS NOT NULL THEN
    v_sig := outreach_brand_signal_add(p_lead_id, 'ai_saas_fit', coalesce(p_final_url, p_url), v_today, NULL, v_row.product_line,
                                       jsonb_build_object('category', p_category, 'line_source', p_line_source, 'fit_check_id', v_row.id),
                                       'agent', p_user_id);
    UPDATE brand_fit_checks SET signal_id = v_sig ->> 'id' WHERE id = v_row.id;
  END IF;
  RETURN jsonb_build_object('id', v_row.id, 'outcome', v_row.outcome, 'signal', v_sig);
END;
$$;

-- ── Grants ────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION outreach_send_window_ok(TEXT, SMALLINT, SMALLINT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_business_days_between(DATE, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_add_business_days(DATE, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_mailbox_cap(DATE, INTEGER, INTEGER, TEXT, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_bounce_gate(VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_blocker(outreach_sends) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_draft(JSONB, INTEGER, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_decide(VARCHAR, TEXT, TEXT, TEXT, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_claim(VARCHAR, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_result(VARCHAR, TEXT, TEXT, TEXT, TEXT, TEXT, VARCHAR) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_sends_after_activity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_queue(INTEGER, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_send_due(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_fit_check_add(VARCHAR, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, VARCHAR, VARCHAR, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION outreach_schema_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION outreach_send_window_ok(TEXT, SMALLINT, SMALLINT, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_business_days_between(DATE, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_add_business_days(DATE, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_mailbox_cap(DATE, INTEGER, INTEGER, TEXT, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_bounce_gate(VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_blocker(outreach_sends) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_draft(JSONB, INTEGER, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_decide(VARCHAR, TEXT, TEXT, TEXT, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_claim(VARCHAR, INTEGER, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_result(VARCHAR, TEXT, TEXT, TEXT, TEXT, TEXT, VARCHAR) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_queue(INTEGER, INTEGER, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_send_due(INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_fit_check_add(VARCHAR, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT, VARCHAR, VARCHAR, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION outreach_schema_version() TO service_role;

NOTIFY pgrst, 'reload schema';
