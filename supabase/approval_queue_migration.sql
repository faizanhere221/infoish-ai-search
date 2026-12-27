-- SEO step 7: queue caps and stale-item rules (docs/infoishai-agent-system-hybrid-v4-1-amendment.md
-- section 3, "Queue limits and stale-item rules"). Run after
-- cost_ledger_migration.sql. seo_schema_version() = 10.
--
-- The caps themselves need no table (src/lib/queue/rules.ts, checked by the
-- routes that add items). This file adds what expiry records:
--   approvals.deferred_count / deferred_at: a creator reply waiting 72 hours
--     is deferred once (its draft needs a fresh look); deferred items sort
--     after the others.
--   approvals.closed_reason: why an item closed without a person deciding it
--     (expired, stale_low_value, superseded). Status stays 'rejected' and
--     decided_by stays NULL; nothing is sent or published by expiry.
-- Brand replies and opt-outs never expire.
--
--   outreach_pending_drafts: creator replies Agent 5 did not draft because
--     the queue was full. Only where the message is (mailbox, folder, UID),
--     its Message-ID and when it came: never its text; the runner reads it
--     again over IMAP. When the queue is below its cap the next run drafts
--     them oldest first, before new mail; one waiting more than 7 days is
--     drafted anyway, flagged as a late reply. Erasing or deleting the
--     creator lead removes its rows (ON DELETE CASCADE).

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 10 $$;

ALTER TABLE approvals ADD COLUMN IF NOT EXISTS deferred_count SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS deferred_at TIMESTAMPTZ;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS closed_reason VARCHAR(20);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approvals_closed_reason_check') THEN
    ALTER TABLE approvals ADD CONSTRAINT approvals_closed_reason_check
      CHECK (closed_reason IS NULL OR closed_reason IN ('expired', 'stale_low_value', 'superseded'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'approvals_closed_is_rejected') THEN
    ALTER TABLE approvals ADD CONSTRAINT approvals_closed_is_rejected
      CHECK (closed_reason IS NULL OR status = 'rejected');
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS approvals_pending_age_idx ON approvals (created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS approvals_closed_idx ON approvals (closed_reason, decided_at) WHERE closed_reason IS NOT NULL;

-- ── Creator replies waiting to be drafted ───────────────────────────────────
CREATE TABLE IF NOT EXISTS outreach_pending_drafts (
  id           VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  lead_id      VARCHAR(255) NOT NULL REFERENCES outreach_creators(lead_id) ON DELETE CASCADE,
  mailbox_id   VARCHAR(255) NOT NULL,
  folder       VARCHAR(255) NOT NULL,
  uidvalidity  VARCHAR(40)  NOT NULL,
  uid          BIGINT       NOT NULL CHECK (uid > 0),
  message_id   TEXT,
  received_at  TIMESTAMPTZ,
  status       VARCHAR(12)  NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'drafted', 'dropped')),
  note         VARCHAR(500),
  run_id       VARCHAR(255) REFERENCES agent_runs(id) ON DELETE SET NULL,
  approval_id  VARCHAR(255) REFERENCES approvals(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  done_at      TIMESTAMPTZ,
  UNIQUE (mailbox_id, folder, uidvalidity, uid)
);
CREATE INDEX IF NOT EXISTS outreach_pending_drafts_waiting_idx ON outreach_pending_drafts (received_at) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS outreach_pending_drafts_lead_idx ON outreach_pending_drafts (lead_id);

ALTER TABLE outreach_pending_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON outreach_pending_drafts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.outreach_pending_drafts TO service_role;

GRANT EXECUTE ON FUNCTION seo_schema_version() TO service_role;
