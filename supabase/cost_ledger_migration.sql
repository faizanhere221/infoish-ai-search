-- SEO step 6: the cost ledger (docs/infoishai-agent-system-hybrid-v4-1-amendment.md
-- section 7, "Reservation, ledger, alerts, and pause order"). Run after
-- seo_seed_safety_migration.sql. seo_schema_version() = 9.
--
-- The $50 a month shared cap, split into lanes (src/lib/costs/budget.ts):
-- seo $8, outreach $12, discovery $8, reserve $18 (brand replies, shortlists,
-- urgent exceptions only), contingency $4 (Faizan-approved overruns, never
-- reserved by an agent). Prices: src/lib/costs/prices.ts (versioned; the
-- server prices every row, never the agent).
--
--   cost_ledger: reservation rows (made before a paid step; reserved,
--     settled or deferred) and usage rows (one per paid request: model,
--     tokens, batch, web searches, request / batch id, outcome, USD).
--     Month spend = usage rows + reservations still open at their estimate,
--     so a run that dies mid-way still counts what it may have spent.
--     Plus agent_runs.cost_usd of runs not on the ledger yet
--     (counts.ledger not true), in their agent's lane.
--   cost_alerts: each 70% / 90% / 100% crossing of a lane or the shared
--     cap, once a month (the briefing line and the instant alert at 90%).
--   cost_month_spend(), cost_reserve() (one lock: two runs can't both
--     pass a cap), cost_settle() (idempotent).
--
-- Never paused for budget: opt-outs, bounce handling, alerts, logging and
-- brand-reply notification (deterministic code, no reservation needed);
-- recording usage is never refused.

CREATE OR REPLACE FUNCTION seo_schema_version() RETURNS INTEGER
LANGUAGE sql IMMUTABLE AS $$ SELECT 9 $$;

-- ── cost_ledger ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS cost_ledger (
  id                 VARCHAR(255) PRIMARY KEY DEFAULT gen_random_uuid()::text,
  entry_type         VARCHAR(12)  NOT NULL CHECK (entry_type IN ('reservation', 'usage')),
  month              CHAR(7)      NOT NULL CHECK (month ~ '^[0-9]{4}-[0-9]{2}$'), -- UTC, the month Anthropic bills
  agent              VARCHAR(50)  NOT NULL,
  key_id             VARCHAR(255) REFERENCES agent_keys(id) ON DELETE SET NULL,
  run_id             VARCHAR(255) REFERENCES agent_runs(id) ON DELETE SET NULL,
  lane               VARCHAR(20)  NOT NULL CHECK (lane IN ('seo', 'outreach', 'discovery', 'reserve', 'contingency')),
  purpose            VARCHAR(40),
  step               VARCHAR(60),
  -- usage rows: the reservation they settle (NULL = recorded without one).
  reservation_id     VARCHAR(255) REFERENCES cost_ledger(id) ON DELETE SET NULL,
  -- reservation rows only.
  status             VARCHAR(12)  CHECK (status IN ('reserved', 'settled', 'deferred')),
  estimate           JSONB,
  estimated_usd      NUMERIC(12, 6) NOT NULL DEFAULT 0 CHECK (estimated_usd >= 0),
  defer_code         VARCHAR(40),
  defer_reason       TEXT,
  settled_at         TIMESTAMPTZ,
  -- usage rows only.
  model              VARCHAR(80),
  input_tokens       INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  web_searches       INTEGER NOT NULL DEFAULT 0 CHECK (web_searches >= 0),
  batch              BOOLEAN NOT NULL DEFAULT false,
  -- false: the model had no price and was priced at the dearest listed band.
  priced             BOOLEAN NOT NULL DEFAULT true,
  usd                NUMERIC(12, 6) NOT NULL DEFAULT 0 CHECK (usd >= 0),
  request_id         VARCHAR(255),
  batch_id           VARCHAR(255),
  tier               SMALLINT,
  outcome_type       VARCHAR(40),
  outcome_id         VARCHAR(255),
  price_version      VARCHAR(40)  NOT NULL,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CHECK ((entry_type = 'reservation') = (status IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS cost_ledger_month_idx ON cost_ledger (month, entry_type, lane);
CREATE INDEX IF NOT EXISTS cost_ledger_open_idx ON cost_ledger (status) WHERE status = 'reserved';
CREATE INDEX IF NOT EXISTS cost_ledger_run_idx ON cost_ledger (run_id);
CREATE INDEX IF NOT EXISTS cost_ledger_reservation_idx ON cost_ledger (reservation_id);
CREATE INDEX IF NOT EXISTS cost_ledger_batch_idx ON cost_ledger (batch_id) WHERE batch_id IS NOT NULL;

ALTER TABLE cost_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cost_ledger FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cost_ledger TO service_role;

-- ── cost_alerts ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS cost_alerts (
  month      CHAR(7)     NOT NULL,
  lane       VARCHAR(20) NOT NULL CHECK (lane IN ('seo', 'outreach', 'discovery', 'reserve', 'contingency', 'shared')),
  level      SMALLINT    NOT NULL CHECK (level IN (70, 90, 100)),
  spent_usd  NUMERIC(12, 6) NOT NULL,
  cap_usd    NUMERIC(12, 2) NOT NULL,
  crossed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (month, lane, level)
);
CREATE INDEX IF NOT EXISTS cost_alerts_crossed_idx ON cost_alerts (crossed_at);
ALTER TABLE cost_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON cost_alerts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cost_alerts TO service_role;

-- ── Month spend per lane ─────────────────────────────────────────────────────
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
                ELSE 'outreach' END AS ln,
           r.cost_usd AS amt
    FROM agent_runs r
    WHERE r.started_at >= ((p_month || '-01')::date::timestamp AT TIME ZONE 'UTC')
      AND r.started_at < (((p_month || '-01')::date + interval '1 month')::timestamp AT TIME ZONE 'UTC')
      AND COALESCE(r.counts->>'ledger', 'false') <> 'true'
  )
  SELECT x.ln, COALESCE(SUM(x.amt), 0) FROM (SELECT * FROM ledger UNION ALL SELECT * FROM legacy) x GROUP BY x.ln
$$;

-- ── Reserve before a paid step ───────────────────────────────────────────────
-- reserveDecision() in src/lib/costs/budget.ts mirrors these rules (the
-- route also checks which lanes the agent may use). A refusal is saved as a
-- deferred row, so the briefing can say what waited and why.
CREATE OR REPLACE FUNCTION cost_reserve(
  p_agent TEXT, p_key_id TEXT, p_run_id TEXT, p_lane TEXT, p_purpose TEXT, p_step TEXT,
  p_usd NUMERIC, p_estimate JSONB, p_price_version TEXT
) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_month TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_caps  JSONB := '{"seo": 8, "outreach": 12, "discovery": 8, "reserve": 18, "contingency": 4}';
  v_shared_cap NUMERIC := 50;
  v_lane_spent NUMERIC := 0;
  v_shared NUMERIC := 0;
  v_code TEXT;
  v_reason TEXT;
  v_id TEXT;
BEGIN
  -- One reservation at a time across every agent.
  PERFORM pg_advisory_xact_lock(hashtext('cost_ledger_reserve'));

  SELECT COALESCE(SUM(s.spent_usd) FILTER (WHERE s.lane = p_lane), 0), COALESCE(SUM(s.spent_usd), 0)
    INTO v_lane_spent, v_shared FROM cost_month_spend(v_month) s;

  IF p_usd IS NULL THEN
    v_code := 'price_unknown'; v_reason := 'no price for this model in the price table';
  ELSIF NOT (v_caps ? p_lane) THEN
    v_code := 'lane_unknown'; v_reason := 'unknown lane';
  ELSIF p_lane = 'contingency' THEN
    v_code := 'contingency'; v_reason := 'contingency is for overruns Faizan approves, never reserved by an agent';
  ELSIF p_lane = 'reserve' AND COALESCE(p_purpose, '') NOT IN ('brand_reply', 'shortlist', 'urgent_exception') THEN
    v_code := 'reserve_purpose'; v_reason := 'the high-value reserve is only for brand replies, shortlists and urgent exceptions';
  ELSIF v_lane_spent + p_usd > (v_caps->>p_lane)::numeric THEN
    v_code := 'lane_cap';
    v_reason := format('%s would reach $%s of its $%s this month', p_lane, round(v_lane_spent + p_usd, 2), v_caps->>p_lane);
  ELSIF v_shared + p_usd > v_shared_cap THEN
    v_code := 'shared_cap';
    v_reason := format('all agents would reach $%s of the $%s this month', round(v_shared + p_usd, 2), v_shared_cap);
  ELSIF p_lane <> 'reserve' AND v_shared >= v_shared_cap * 0.9 THEN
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

-- ── Settle: replace a reservation with what was used ────────────────────────
-- p_lines: usage rows already priced by the server (src/lib/costs/prices.ts).
-- p_id NULL = usage recorded without a reservation (never refused). A
-- second settle of the same reservation is a no-op ({already: true}).
CREATE OR REPLACE FUNCTION cost_settle(p_id TEXT, p_agent TEXT, p_key_id TEXT, p_run_id TEXT, p_lane TEXT, p_lines JSONB)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_res cost_ledger%ROWTYPE;
  v_lane TEXT := p_lane;
  v_run TEXT := p_run_id;
  v_purpose TEXT;
  v_step TEXT;
  v_usd NUMERIC;
  v_n INTEGER;
BEGIN
  IF p_id IS NOT NULL THEN
    SELECT * INTO v_res FROM cost_ledger WHERE id = p_id AND entry_type = 'reservation' FOR UPDATE;
    IF NOT FOUND OR v_res.agent <> p_agent THEN
      RAISE EXCEPTION 'cost_not_found' USING ERRCODE = 'P0001';
    END IF;
    IF v_res.status = 'settled' THEN
      RETURN jsonb_build_object('ok', true, 'already', true, 'id', p_id);
    END IF;
    IF v_res.status = 'deferred' THEN
      RAISE EXCEPTION 'cost_deferred' USING ERRCODE = 'P0001';
    END IF;
    v_lane := v_res.lane; v_run := COALESCE(v_res.run_id, p_run_id); v_purpose := v_res.purpose; v_step := v_res.step;
  END IF;

  INSERT INTO cost_ledger (entry_type, month, agent, key_id, run_id, lane, purpose, step, reservation_id,
    model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, web_searches, batch, priced, usd,
    request_id, batch_id, tier, outcome_type, outcome_id, price_version)
  SELECT 'usage', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), p_agent, p_key_id, v_run, v_lane, v_purpose, v_step, p_id,
    l.model, l.input_tokens, l.output_tokens, l.cache_write_tokens, l.cache_read_tokens, l.web_searches, l.batch, l.priced, l.usd,
    l.request_id, l.batch_id, l.tier, l.outcome_type, l.outcome_id, l.price_version
  FROM jsonb_to_recordset(COALESCE(p_lines, '[]'::jsonb)) AS l(
    model TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_write_tokens INTEGER, cache_read_tokens INTEGER,
    web_searches INTEGER, batch BOOLEAN, priced BOOLEAN, usd NUMERIC, request_id TEXT, batch_id TEXT, tier SMALLINT,
    outcome_type TEXT, outcome_id TEXT, price_version TEXT);
  GET DIAGNOSTICS v_n = ROW_COUNT;

  SELECT COALESCE(SUM(usd), 0) INTO v_usd FROM cost_ledger WHERE reservation_id = p_id AND p_id IS NOT NULL;

  IF p_id IS NOT NULL THEN
    UPDATE cost_ledger SET status = 'settled', settled_at = now() WHERE id = p_id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'already', false, 'id', p_id, 'lines', v_n, 'usd', round(COALESCE(v_usd, 0), 6),
    'estimated_usd', CASE WHEN p_id IS NULL THEN NULL ELSE v_res.estimated_usd END);
END;
$$;

GRANT EXECUTE ON FUNCTION seo_schema_version() TO service_role;
GRANT EXECUTE ON FUNCTION cost_month_spend(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION cost_reserve(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, JSONB, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION cost_settle(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) TO service_role;
REVOKE EXECUTE ON FUNCTION cost_month_spend(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION cost_reserve(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION cost_settle(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
