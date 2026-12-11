-- ============================================================================
-- Agent System, Phase 1 (outreach schema version 13)
-- Run in the Supabase SQL Editor after outreach_partners_migration.sql.
-- Idempotent: safe to run more than once.
--
-- What it adds:
--   1. users.role 'agent': service accounts for the agents (no password
--      anyone knows, no profile, never signs in). Agents reach the admin
--      API only with an agent key (agent_keys), checked live by middleware.
--   2. agent_keys: one row per API key. Only the SHA-256 hash is stored.
--      Scoped to routes (scopes), revocable (revoked_at).
--   3. agent_runs: one row per agent run (counts, token use, cost, IMAP
--      cursor per mailbox).
--   4. approvals: the review queue at /admin/outreach/approvals.
--   5. learnings: lessons and proposed playbook rules.
--   6. outreach_mailboxes: agent_enabled, followups_per_day,
--      followup_after_days, max_followups (Phase 2 sending reads them).
--
-- Every id is VARCHAR(255), like users.id and the outreach tables on the
-- live database (checked with information_schema before writing this).
-- RLS on, service_role grants only, never anon / authenticated.
-- ============================================================================

CREATE OR REPLACE FUNCTION outreach_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 13 $$;

-- ── 1. Role ──────────────────────────────────────────────────────────────────
ALTER TABLE users DROP CONSTRAINT IF EXISTS check_role;
ALTER TABLE users DROP CONSTRAINT IF EXISTS check_user_role;
ALTER TABLE users ADD CONSTRAINT check_user_role
  CHECK (role IN ('user', 'admin', 'super_admin', 'outreach', 'agent'));

-- ── 2. agent_keys ────────────────────────────────────────────────────────────
-- The key itself (iak_<prefix>_<secret>) is shown once when it is made and
-- never stored. middleware.ts hashes the bearer token and looks it up here
-- on every request, together with the account's live role.
CREATE TABLE IF NOT EXISTS agent_keys (
  id           VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  agent        VARCHAR(50)  NOT NULL,
  user_id      VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label        VARCHAR(255),
  key_prefix   VARCHAR(32)  NOT NULL,
  key_hash     CHAR(64)     NOT NULL,
  scopes       TEXT[]       NOT NULL DEFAULT '{}',
  created_by   VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  revoked_at   TIMESTAMPTZ,
  revoked_by   VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  last_used_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_keys_hash_key ON agent_keys (key_hash);
CREATE INDEX IF NOT EXISTS agent_keys_user_idx ON agent_keys (user_id);
ALTER TABLE agent_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON agent_keys FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_keys TO service_role;

-- ── 3. agent_runs ────────────────────────────────────────────────────────────
-- counts: what the run did plus token use, e.g.
--   {"read": 12, "matched": 10, "approvals_added": 9, "by_category": {...},
--    "tokens": {"claude-sonnet-5-5": {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "calls": 0}},
--    "budget_usd": 50}
-- cost_usd: estimated API cost of the run (summed for the month-to-date
-- figure on the Approvals page).
-- cursor: {"mailboxes": {"<mailbox id>": {"INBOX": {"uidvalidity": "..", "last_uid": 123}}},
--          "feedback_since": "<latest decided_at read>"}, so the next run only
-- reads new mail and new decisions.
CREATE TABLE IF NOT EXISTS agent_runs (
  id          VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  agent       VARCHAR(50)  NOT NULL,
  key_id      VARCHAR(255) REFERENCES agent_keys(id) ON DELETE SET NULL,
  started_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status      VARCHAR(20)  NOT NULL DEFAULT 'running'
              CHECK (status IN ('running', 'ok', 'partial', 'error')),
  draft_only  BOOLEAN      NOT NULL DEFAULT true,
  counts      JSONB        NOT NULL DEFAULT '{}'::jsonb,
  cursor      JSONB        NOT NULL DEFAULT '{}'::jsonb,
  cost_usd    NUMERIC(10, 4) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  error       TEXT
);
CREATE INDEX IF NOT EXISTS agent_runs_agent_started_idx ON agent_runs (agent, started_at DESC);
CREATE INDEX IF NOT EXISTS agent_runs_started_idx ON agent_runs (started_at);
ALTER TABLE agent_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON agent_runs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_runs TO service_role;

-- ── 4. approvals ─────────────────────────────────────────────────────────────
-- type: the spec's list plus Agent 5's proposed CRM changes:
--   status_change    payload {action, contact_id?}           → outreach_log_action()
--   database_update  payload {fields, rates[]}               → outreach_db_add/update/item()
--   partner_link     payload {partner_id? | partner{...}, lead_id} → outreach_partner_save/link()
--   opt_out          payload {action: 'opted_out'} or {dnc: {key_type, key_value}}
-- Approving one of those four applies it as the approving admin through
-- the same SQL functions people use (src/lib/outreach/approvals-apply.ts).
-- priority: opt_out first, then urgent (brand replies), then normal.
-- dedupe_key: one item per message per kind of change, so a re-run never
-- queues the same thing twice.
-- lead_id has no foreign key: it points at either lead table (or a partner),
-- and a lead removed by retention must not take the review history with it.
CREATE TABLE IF NOT EXISTS approvals (
  id             VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  type           VARCHAR(30)  NOT NULL CHECK (type IN (
                   'reply', 'post', 'dm', 'shortlist', 'question', 'report', 'rule_change',
                   'status_change', 'database_update', 'partner_link', 'opt_out')),
  agent          VARCHAR(50)  NOT NULL,
  priority       VARCHAR(10)  NOT NULL DEFAULT 'normal' CHECK (priority IN ('opt_out', 'urgent', 'normal')),
  lead_type      VARCHAR(10)  CHECK (lead_type IS NULL OR lead_type IN ('creator', 'brand', 'partner')),
  lead_id        VARCHAR(255),
  contact_id     VARCHAR(255),
  partner_id     VARCHAR(255),
  mailbox_id     VARCHAR(255) REFERENCES outreach_mailboxes(id) ON DELETE SET NULL,
  thread_ref     TEXT,
  subject        TEXT,
  draft          TEXT,
  original_draft TEXT,
  attachment     TEXT,
  note           TEXT,
  context        JSONB        NOT NULL DEFAULT '{}'::jsonb,
  payload        JSONB        NOT NULL DEFAULT '{}'::jsonb,
  status         VARCHAR(20)  NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'approved', 'edited', 'rejected', 'redo')),
  decided_by     VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  decided_at     TIMESTAMPTZ,
  decision_note  TEXT,
  applied_at     TIMESTAMPTZ,
  apply_result   JSONB,
  apply_error    TEXT,
  run_id         VARCHAR(255) REFERENCES agent_runs(id) ON DELETE SET NULL,
  key_id         VARCHAR(255) REFERENCES agent_keys(id) ON DELETE SET NULL,
  dedupe_key     VARCHAR(255),
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
-- Sort key for the queue: opt-outs, then urgent, then the rest.
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS priority_rank SMALLINT
  GENERATED ALWAYS AS (CASE priority WHEN 'opt_out' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END) STORED;
CREATE UNIQUE INDEX IF NOT EXISTS approvals_dedupe_key ON approvals (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS approvals_pending_idx ON approvals (priority_rank, created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS approvals_status_idx ON approvals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS approvals_agent_idx ON approvals (agent, decided_at DESC);
CREATE INDEX IF NOT EXISTS approvals_lead_idx ON approvals (lead_id) WHERE lead_id IS NOT NULL;
ALTER TABLE approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON approvals FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.approvals TO service_role;

-- ── 5. learnings ─────────────────────────────────────────────────────────────
-- Agents write lessons here (an edited or rejected draft, a redo request).
-- Only Faizan edits docs/playbook.md; proposed_rule is a suggestion.
CREATE TABLE IF NOT EXISTS learnings (
  id            VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  agent         VARCHAR(50)  NOT NULL,
  what_happened TEXT         NOT NULL,
  lesson        TEXT         NOT NULL,
  proposed_rule TEXT,
  status        VARCHAR(20)  NOT NULL DEFAULT 'new'
                CHECK (status IN ('new', 'proposed', 'approved', 'rejected', 'retired')),
  approval_id   VARCHAR(255) REFERENCES approvals(id) ON DELETE SET NULL,
  run_id        VARCHAR(255) REFERENCES agent_runs(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  decided_at    TIMESTAMPTZ,
  decided_by    VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL
);
-- One lesson per reviewed approval item.
CREATE UNIQUE INDEX IF NOT EXISTS learnings_approval_key ON learnings (approval_id) WHERE approval_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS learnings_agent_idx ON learnings (agent, created_at DESC);
ALTER TABLE learnings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON learnings FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.learnings TO service_role;

-- ── 6. Mailbox settings for agents ───────────────────────────────────────────
-- agent_enabled       the agents read (Phase 1) and later send (Phase 2) from it
-- followups_per_day   cap on follow-up sends per day, inside the mailbox limit (NULL = no separate cap)
-- followup_after_days days between a send and its follow-up
-- max_followups       follow-ups per lead (0 = none)
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS agent_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS followups_per_day INTEGER;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS followup_after_days INTEGER NOT NULL DEFAULT 4;
ALTER TABLE outreach_mailboxes ADD COLUMN IF NOT EXISTS max_followups INTEGER NOT NULL DEFAULT 1;
ALTER TABLE outreach_mailboxes DROP CONSTRAINT IF EXISTS outreach_mailboxes_followups_per_day_check;
ALTER TABLE outreach_mailboxes ADD CONSTRAINT outreach_mailboxes_followups_per_day_check
  CHECK (followups_per_day IS NULL OR followups_per_day BETWEEN 0 AND 40);
ALTER TABLE outreach_mailboxes DROP CONSTRAINT IF EXISTS outreach_mailboxes_followup_after_days_check;
ALTER TABLE outreach_mailboxes ADD CONSTRAINT outreach_mailboxes_followup_after_days_check
  CHECK (followup_after_days BETWEEN 1 AND 30);
ALTER TABLE outreach_mailboxes DROP CONSTRAINT IF EXISTS outreach_mailboxes_max_followups_check;
ALTER TABLE outreach_mailboxes ADD CONSTRAINT outreach_mailboxes_max_followups_check
  CHECK (max_followups BETWEEN 0 AND 5);
