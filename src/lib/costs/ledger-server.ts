import { createServerSupabase } from '@/lib/db'
import { fetchAllRows } from '@/lib/outreach/server'
import { budgetStatus, emptySpend, LANES, legacyLane, type Lane, type LaneSpend, type LaneStatus } from '@/lib/costs/budget'
import { callUsdOrWorst, estimateUsd, PRICE_TABLE, type EstimateItem } from '@/lib/costs/prices'

type Supabase = ReturnType<typeof createServerSupabase>

// The cost ledger (supabase/cost_ledger_migration.sql, seo_schema_version 9).
// Before that migration runs, spend comes from agent_runs.cost_usd alone,
// each run in its agent's lane, and reservations answer 409.

export const COST_LEDGER_VERSION = 9

export const NEEDS_COST_MIGRATION = {
  error: 'Run supabase/cost_ledger_migration.sql in the Supabase SQL Editor first.',
  code: 'cost_migration_needed',
}

export async function costLedgerReady(supabase: Supabase): Promise<boolean> {
  const { data, error } = await supabase.rpc('seo_schema_version')
  if (error) {return false}
  return (typeof data === 'number' ? data : Number(data) || 0) >= COST_LEDGER_VERSION
}

export function utcMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7)
}

/** Month-to-date spend per lane: ledger usage + open reservations + runs not on the ledger. */
export async function monthSpend(supabase: Supabase, now = new Date(), ready?: boolean): Promise<LaneSpend> {
  const spend = emptySpend()
  const month = utcMonth(now)
  if (ready ?? (await costLedgerReady(supabase))) {
    const { data, error } = await supabase.rpc('cost_month_spend', { p_month: month })
    if (error) {throw error}
    for (const r of (data ?? []) as { lane: string; spent_usd: number | string }[]) {
      if ((LANES as readonly string[]).includes(r.lane)) {spend[r.lane as Lane] += Number(r.spent_usd) || 0}
    }
    return spend
  }
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const rows = await fetchAllRows<{ agent: string; cost_usd: number | string | null }>(
    (from, to) => supabase.from('agent_runs').select('agent, cost_usd').gte('started_at', start.toISOString()).order('started_at').range(from, to),
    20_000,
  )
  for (const r of rows) {spend[legacyLane(r.agent)] += Number(r.cost_usd) || 0}
  return spend
}

export interface CostOverview {
  month: string
  ready: boolean
  price_version: string
  lanes: LaneStatus[]
  open_reservations: number
  oldest_open_at: string | null
  deferred_this_month: number
  recent_deferrals: { agent: string; lane: string; step: string | null; code: string | null; reason: string | null; created_at: string }[]
}

/** Lanes with their alert level, open reservations and what waited for budget this month. */
export async function costOverview(supabase: Supabase, now = new Date()): Promise<CostOverview> {
  const ready = await costLedgerReady(supabase)
  const spend = await monthSpend(supabase, now, ready)
  const lanes = budgetStatus(spend)
  const base: CostOverview = {
    month: utcMonth(now), ready, price_version: PRICE_TABLE.version, lanes,
    open_reservations: 0, oldest_open_at: null, deferred_this_month: 0, recent_deferrals: [],
  }
  if (!ready) {return base}
  const [open, deferredCount, deferrals] = await Promise.all([
    supabase.from('cost_ledger').select('created_at', { count: 'exact' }).eq('entry_type', 'reservation').eq('status', 'reserved')
      .order('created_at', { ascending: true }).limit(1),
    supabase.from('cost_ledger').select('id', { count: 'exact', head: true }).eq('entry_type', 'reservation').eq('status', 'deferred').eq('month', base.month),
    supabase.from('cost_ledger').select('agent, lane, step, defer_code, defer_reason, created_at').eq('entry_type', 'reservation').eq('status', 'deferred')
      .eq('month', base.month).order('created_at', { ascending: false }).limit(5),
  ])
  for (const r of [open, deferredCount, deferrals]) {if (r.error) {throw r.error}}
  await syncCostAlerts(supabase, base.month, lanes)
  return {
    ...base,
    open_reservations: open.count ?? 0,
    oldest_open_at: (open.data?.[0]?.created_at as string | undefined) ?? null,
    deferred_this_month: deferredCount.count ?? 0,
    recent_deferrals: (deferrals.data ?? []).map((d) => ({ agent: d.agent, lane: d.lane, step: d.step, code: d.defer_code, reason: d.defer_reason, created_at: d.created_at })),
  }
}

/**
 * Records each 70 / 90 / 100% crossing once a month (cost_alerts primary key).
 * Called wherever the status is read (briefing facts, alerts, Approvals), so
 * a crossing made by a run not on the ledger is caught there too.
 */
export async function syncCostAlerts(supabase: Supabase, month: string, lanes: LaneStatus[]) {
  const rows = lanes.flatMap((l) => ([70, 90, 100] as const).filter((lvl) => l.pct >= lvl)
    .map((level) => ({ month, lane: l.lane, level, spent_usd: l.spent_usd, cap_usd: l.cap_usd })))
  if (!rows.length) {return}
  const { error } = await supabase.from('cost_alerts').upsert(rows, { onConflict: 'month,lane,level', ignoreDuplicates: true })
  if (error) {throw error}
}

export interface CostAlertRow { month: string; lane: string; level: number; spent_usd: number; cap_usd: number; crossed_at: string }

/** 90% and 100% crossings since a time: instant alerts (Agent 7). */
export async function costAlertsSince(supabase: Supabase, since: Date): Promise<CostAlertRow[]> {
  if (!(await costLedgerReady(supabase))) {return []}
  const { data, error } = await supabase.from('cost_alerts').select('month, lane, level, spent_usd, cap_usd, crossed_at')
    .gte('level', 90).gt('crossed_at', since.toISOString()).order('crossed_at').limit(20)
  if (error) {throw error}
  return (data ?? []).map((r) => ({ ...r, spent_usd: Number(r.spent_usd), cap_usd: Number(r.cap_usd) }))
}

// ── Reserve / settle (agents) ────────────────────────────────────────────────

export interface ReserveInput {
  agent: string
  keyId: string | null
  runId: string | null
  lane: Lane
  purpose: string | null
  step: string
  estimate: EstimateItem[]
}

export type ReserveResult =
  | { ok: true; id: string; estimated_usd: number; lane_spent_usd: number; shared_spent_usd: number }
  | { ok: false; id: string; code: string; reason: string }

export async function reserveCost(supabase: Supabase, r: ReserveInput): Promise<ReserveResult> {
  const usd = estimateUsd(r.estimate)
  const { data, error } = await supabase.rpc('cost_reserve', {
    p_agent: r.agent, p_key_id: r.keyId, p_run_id: r.runId, p_lane: r.lane, p_purpose: r.purpose, p_step: r.step,
    p_usd: usd, p_estimate: { items: r.estimate, price_version: PRICE_TABLE.version }, p_price_version: PRICE_TABLE.version,
  })
  if (error) {throw error}
  const out = data as Record<string, unknown>
  if (out.ok === true) {
    return { ok: true, id: String(out.id), estimated_usd: Number(out.estimated_usd), lane_spent_usd: Number(out.lane_spent_usd), shared_spent_usd: Number(out.shared_spent_usd) }
  }
  return { ok: false, id: String(out.id), code: String(out.code), reason: String(out.reason) }
}

export interface UsageLineInput {
  model: string
  input_tokens: number
  output_tokens: number
  cache_write_tokens: number
  cache_read_tokens: number
  web_searches: number
  batch: boolean
  request_id: string | null
  batch_id: string | null
  tier: number | null
  outcome_type: string | null
  outcome_id: string | null
}

/** Prices each line on the server (the agent's own figure is never used). */
export function priceLines(lines: UsageLineInput[]) {
  return lines.map((l) => {
    const { usd, priced } = callUsdOrWorst(l.model, l)
    return { ...l, usd, priced, price_version: PRICE_TABLE.version }
  })
}

export async function settleCost(supabase: Supabase, o: { id: string | null; agent: string; keyId: string | null; runId: string | null; lane: Lane | null; lines: UsageLineInput[] }) {
  const { data, error } = await supabase.rpc('cost_settle', {
    p_id: o.id, p_agent: o.agent, p_key_id: o.keyId, p_run_id: o.runId, p_lane: o.lane, p_lines: priceLines(o.lines),
  })
  if (error) {throw error}
  return data as { ok: true; already: boolean; id: string | null; lines?: number; usd?: number; estimated_usd?: number | null }
}
