-- Agent 1, posting (v1 = drafts only). posting_schema_version() = 1.
-- Run after supabase/seo_blog_migration_migration.sql (seo schema 13) and
-- supabase/cost_contingency_migration.sql; it stops when seo schema 13 has
-- not run.
--
-- Nothing here publishes anything. The agent drafts LinkedIn posts into
-- Approvals (type post_draft); a person copies the text, posts it by hand
-- and marks it posted with the post URL.
--
--   post_drafts: one row per drafted post (week, channel, slot), its text,
--     the facts it used, its status (pending → approved → posted, or redo /
--     rejected) and the post URL once posted. version moves on every redo;
--     each version gets its own approvals item.
--   post_weekly_notes: Faizan's notes for one week (wins, lessons, events,
--     an opinion topic). The only free-text input the agent reads.
--   post_shipped_items: features from the GitHub commit list (or typed by
--     hand). Only rows marked public, with the public wording, reach the
--     model; first_used_week stops the same feature being used twice.
--   post_name_approvals: who may be named in a post. The server refuses a
--     draft naming any creator, brand, partner or person it knows unless the
--     name is here and not revoked.
--
-- Also (Faizan, 2026-12-29): a posting lane of $2 in the cost ledger, taken
-- from the high-value reserve ($18 → $16); the shared cap stays $50. This
-- replaces cost_month_spend() (copied from cost_ledger_migration.sql) and
-- cost_reserve() (copied from cost_contingency_migration.sql); only the
-- posting lane is added. LANE_CAPS / legacyLane() in src/lib/costs/budget.ts
-- mirror them: change both. And the approvals type post_draft.
-- Idempotent.

DO $$
BEGIN
  IF to_regproc('seo_schema_version') IS NULL OR seo_schema_version() < 13 THEN
    RAISE EXCEPTION 'Run supabase/seo_blog_migration_migration.sql first (seo schema 13), then this file.';
  END IF;
  IF to_regclass('public.cost_ledger') IS NULL THEN
    RAISE EXCEPTION 'Run supabase/cost_ledger_migration.sql and supabase/cost_contingency_migration.sql first.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION posting_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $fn$ SELECT 1 $fn$;

-- ── Approvals type ───────────────────────────────────────────────────────────
ALTER TABLE approvals DROP CONSTRAINT IF EXISTS approvals_type_check;
ALTER TABLE approvals ADD CONSTRAINT approvals_type_check CHECK (type IN (
  'reply', 'post', 'dm', 'shortlist', 'question', 'report', 'rule_change',
  'status_change', 'database_update', 'partner_link', 'opt_out',
  'seo_proposal', 'brief', 'task', 'blog_draft', 'post_draft'));

-- ── post_drafts ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS post_drafts (
  id            VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  approval_id   VARCHAR(255) REFERENCES approvals(id) ON DELETE SET NULL,
  week_of       DATE         NOT NULL CHECK (extract(isodow FROM week_of) = 1), -- the Monday (Karachi)
  channel       VARCHAR(30)  NOT NULL CHECK (channel IN ('linkedin_personal', 'linkedin_company')),
  track         VARCHAR(20)  NOT NULL DEFAULT 'regular' CHECK (track IN ('regular', 'product_hunt')),
  slot          VARCHAR(40)  NOT NULL,
  suggested_at  TIMESTAMPTZ  NOT NULL,
  text          TEXT         NOT NULL CHECK (char_length(text) BETWEEN 1 AND 3000),
  original_text TEXT         CHECK (char_length(original_text) <= 3000), -- the agent's text when a person edited it
  fact_refs     JSONB        NOT NULL DEFAULT '[]'::jsonb,
  checks        JSONB        NOT NULL DEFAULT '{}'::jsonb,
  version       INTEGER      NOT NULL DEFAULT 1 CHECK (version >= 1),
  status        VARCHAR(20)  NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'redo', 'approved', 'rejected', 'posted')),
  redo_note     TEXT         CHECK (char_length(redo_note) <= 2000),
  decided_by    VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  decided_at    TIMESTAMPTZ,
  posted_url    TEXT         CHECK (char_length(posted_url) <= 500),
  posted_at     TIMESTAMPTZ,
  posted_by     VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  run_id        VARCHAR(255) REFERENCES agent_runs(id) ON DELETE SET NULL,
  key_id        VARCHAR(255) REFERENCES agent_keys(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (week_of, channel, slot),
  CHECK (status <> 'posted' OR (posted_url IS NOT NULL AND posted_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS post_drafts_status_idx ON post_drafts (status, suggested_at);
CREATE INDEX IF NOT EXISTS post_drafts_week_idx ON post_drafts (week_of, channel);
CREATE UNIQUE INDEX IF NOT EXISTS post_drafts_approval_idx ON post_drafts (approval_id) WHERE approval_id IS NOT NULL;

ALTER TABLE post_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON post_drafts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.post_drafts TO service_role;

-- ── post_weekly_notes ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS post_weekly_notes (
  id            VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  week_of       DATE         NOT NULL UNIQUE CHECK (extract(isodow FROM week_of) = 1),
  wins          TEXT         CHECK (char_length(wins) <= 4000),
  lessons       TEXT         CHECK (char_length(lessons) <= 4000),
  events        TEXT         CHECK (char_length(events) <= 4000),
  opinion_topic TEXT         CHECK (char_length(opinion_topic) <= 2000),
  updated_by    VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

ALTER TABLE post_weekly_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON post_weekly_notes FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.post_weekly_notes TO service_role;

-- ── post_shipped_items ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS post_shipped_items (
  id              VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  source          VARCHAR(10)  NOT NULL CHECK (source IN ('github', 'manual')),
  commit_sha      VARCHAR(64),
  commit_subject  TEXT         CHECK (char_length(commit_subject) <= 500),
  committed_at    TIMESTAMPTZ,
  is_public       BOOLEAN      NOT NULL DEFAULT false,
  public_text     TEXT         CHECK (char_length(public_text) <= 500),
  marked_by       VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  marked_at       TIMESTAMPTZ,
  first_used_week DATE,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CHECK (source <> 'github' OR commit_sha IS NOT NULL),
  -- Nothing unticked or unworded reaches the model.
  CHECK (NOT is_public OR char_length(btrim(coalesce(public_text, ''))) > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS post_shipped_items_sha_idx ON post_shipped_items (commit_sha) WHERE commit_sha IS NOT NULL;
CREATE INDEX IF NOT EXISTS post_shipped_items_public_idx ON post_shipped_items (is_public, first_used_week);

ALTER TABLE post_shipped_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON post_shipped_items FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.post_shipped_items TO service_role;

-- ── post_name_approvals ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS post_name_approvals (
  id          VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  kind        VARCHAR(20)  NOT NULL CHECK (kind IN ('creator', 'brand', 'partner', 'person', 'other')),
  name        VARCHAR(200) NOT NULL CHECK (char_length(btrim(name)) >= 2),
  aliases     TEXT[]       NOT NULL DEFAULT '{}',
  ref_type    VARCHAR(30),
  ref_id      VARCHAR(255),
  scope_note  TEXT         CHECK (char_length(scope_note) <= 1000),
  approved_by VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
  revoked_at  TIMESTAMPTZ,
  revoked_by  VARCHAR(255) REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS post_name_approvals_active_idx ON post_name_approvals (lower(btrim(name)))
  WHERE revoked_at IS NULL;

ALTER TABLE post_name_approvals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON post_name_approvals FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.post_name_approvals TO service_role;

-- ── Cost ledger: the posting lane ────────────────────────────────────────────
ALTER TABLE cost_ledger DROP CONSTRAINT IF EXISTS cost_ledger_lane_check;
ALTER TABLE cost_ledger ADD CONSTRAINT cost_ledger_lane_check
  CHECK (lane IN ('seo', 'outreach', 'discovery', 'reserve', 'contingency', 'posting'));
ALTER TABLE cost_alerts DROP CONSTRAINT IF EXISTS cost_alerts_lane_check;
ALTER TABLE cost_alerts ADD CONSTRAINT cost_alerts_lane_check
  CHECK (lane IN ('seo', 'outreach', 'discovery', 'reserve', 'contingency', 'posting', 'shared'));

-- Copied from cost_ledger_migration.sql; only the posting agent's lane added.
-- legacyLane() in src/lib/costs/budget.ts mirrors the CASE below: change both.
CREATE OR REPLACE FUNCTION cost_month_spend(p_month TEXT)
RETURNS TABLE (lane TEXT, spent_usd NUMERIC)
LANGUAGE sql STABLE AS $$
  WITH ledger AS (
    SELECT l.lane::text AS ln,
           CASE WHEN l.entry_type = 'usage' THEN l.usd
                WHEN l.status = 'reserved' THEN l.estimated_usd
                ELSE 0 END AS amt
    FROM cost_ledger l
    WHERE l.month = p_month
  ), legacy AS (
    SELECT CASE WHEN r.agent IN ('seo', 'seo_research', 'writer') THEN 'seo'
                WHEN r.agent IN ('creator_discovery', 'brand_discovery') THEN 'discovery'
                WHEN r.agent = 'shortlists' THEN 'reserve'
                WHEN r.agent = 'posting' THEN 'posting'
                ELSE 'outreach' END AS ln,
           r.cost_usd AS amt
    FROM agent_runs r
    WHERE r.started_at >= ((p_month || '-01')::date::timestamp AT TIME ZONE 'UTC')
      AND r.started_at < (((p_month || '-01')::date + interval '1 month')::timestamp AT TIME ZONE 'UTC')
      AND COALESCE(r.counts->>'ledger', 'false') <> 'true'
  )
  SELECT x.ln, COALESCE(SUM(x.amt), 0) FROM (SELECT * FROM ledger UNION ALL SELECT * FROM legacy) x GROUP BY x.ln
$$;

-- Copied from cost_contingency_migration.sql; only the caps changed
-- (posting $2, reserve $16). reserveDecision() in src/lib/costs/budget.ts
-- mirrors this: change both.
CREATE OR REPLACE FUNCTION cost_reserve(
  p_agent TEXT, p_key_id TEXT, p_run_id TEXT, p_lane TEXT, p_purpose TEXT, p_step TEXT,
  p_usd NUMERIC, p_estimate JSONB, p_price_version TEXT
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_month TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_caps  JSONB := '{"seo": 8, "outreach": 12, "discovery": 8, "reserve": 16, "contingency": 4, "posting": 2}';
  v_shared_cap NUMERIC := 50;
  v_lane_spent NUMERIC := 0;
  v_shared NUMERIC := 0;
  v_outreach NUMERIC := 0;
  v_code TEXT;
  v_reason TEXT;
  v_id TEXT;
BEGIN
  -- One reservation at a time across every agent.
  PERFORM pg_advisory_xact_lock(hashtext('cost_ledger_reserve'));

  SELECT COALESCE(SUM(s.spent_usd) FILTER (WHERE s.lane = p_lane), 0), COALESCE(SUM(s.spent_usd), 0),
         COALESCE(SUM(s.spent_usd) FILTER (WHERE s.lane = 'outreach'), 0)
    INTO v_lane_spent, v_shared, v_outreach FROM cost_month_spend(v_month) s;

  IF p_usd IS NULL THEN
    v_code := 'price_unknown'; v_reason := 'no price for this model in the price table';
  ELSIF NOT (v_caps ? p_lane) THEN
    v_code := 'lane_unknown'; v_reason := 'unknown lane';
  ELSIF p_lane = 'contingency' AND (p_agent <> 'outreach' OR COALESCE(p_purpose, '') <> 'opt_out_classification') THEN
    v_code := 'contingency'; v_reason := 'contingency is only for opt-out classification once the outreach lane is full';
  ELSIF p_lane = 'contingency' AND v_outreach + p_usd <= (v_caps->>'outreach')::numeric THEN
    v_code := 'contingency'; v_reason := 'the outreach lane still has room: use it first';
  ELSIF p_lane = 'reserve' AND COALESCE(p_purpose, '') NOT IN ('brand_reply', 'shortlist', 'urgent_exception') THEN
    v_code := 'reserve_purpose'; v_reason := 'the high-value reserve is only for brand replies, shortlists and urgent exceptions';
  ELSIF v_lane_spent + p_usd > (v_caps->>p_lane)::numeric THEN
    v_code := 'lane_cap';
    v_reason := format('%s would reach $%s of its $%s this month', p_lane, round(v_lane_spent + p_usd, 2), v_caps->>p_lane);
  ELSIF v_shared + p_usd > v_shared_cap THEN
    v_code := 'shared_cap';
    v_reason := format('all agents would reach $%s of the $%s this month', round(v_shared + p_usd, 2), v_shared_cap);
  ELSIF p_lane NOT IN ('reserve', 'contingency') AND COALESCE(p_purpose, '') <> 'opt_out_classification' AND v_shared >= v_shared_cap * 0.9 THEN
    v_code := 'shared_pause';
    v_reason := format('all agents at %s%% of $%s: non-urgent work stops, the rest is held for brand replies and shortlists', round(v_shared / v_shared_cap * 100, 1), v_shared_cap);
  END IF;

  INSERT INTO cost_ledger (entry_type, month, agent, key_id, run_id, lane, purpose, step, status, estimate, estimated_usd, defer_code, defer_reason, price_version)
  VALUES ('reservation', v_month, p_agent, p_key_id, p_run_id, p_lane, p_purpose, left(p_step, 60),
          CASE WHEN v_code IS NULL THEN 'reserved' ELSE 'deferred' END,
          p_estimate, CASE WHEN v_code IS NULL THEN p_usd ELSE 0 END, v_code, v_reason, p_price_version)
  RETURNING id INTO v_id;

  IF v_code IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'id', v_id, 'code', v_code, 'reason', v_reason,
      'lane_spent_usd', round(v_lane_spent, 4), 'shared_spent_usd', round(v_shared, 4));
  END IF;
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'estimated_usd', p_usd,
    'lane_spent_usd', round(v_lane_spent + p_usd, 4), 'shared_spent_usd', round(v_shared + p_usd, 4));
END;
$$;

REVOKE ALL ON FUNCTION posting_schema_version(), cost_month_spend(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION posting_schema_version(), cost_month_spend(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION cost_reserve(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, JSONB, TEXT) TO service_role;
REVOKE EXECUTE ON FUNCTION cost_reserve(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
