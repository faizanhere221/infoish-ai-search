-- Cost ledger, Agent 5 and the briefing (v4.1 section 7). Run after
-- cost_ledger_migration.sql. No version change (seo_schema_version() stays as it is).
--
-- Replaces cost_reserve() (copied from cost_ledger_migration.sql) with one
-- change, Faizan's decision of 2026-12-27: the contingency lane ($4) takes
-- one kind of step, Agent 5 classifying an inbound reply (purpose
-- opt_out_classification), and only when the outreach lane ($12) can't
-- take it. Opt-out classification never pauses at 90% of the shared cap,
-- in the outreach lane or in contingency. Past contingency the
-- runner uses the keyword check and flags each unclassified reply for
-- review (priority opt_out): no opt-out is dropped for budget.
-- reserveDecision() in src/lib/costs/budget.ts mirrors this: change both.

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

GRANT EXECUTE ON FUNCTION cost_reserve(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, JSONB, TEXT) TO service_role;
REVOKE EXECUTE ON FUNCTION cost_reserve(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
