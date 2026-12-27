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

GRANT EXECUTE ON FUNCTION seo_schema_version() TO service_role;
