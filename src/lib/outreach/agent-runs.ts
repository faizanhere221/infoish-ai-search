import { createServerSupabase } from '@/lib/db'
import { fetchAllRows } from '@/lib/outreach/server'
import { budgetStatus, SHARED_CAP_USD, sharedSpent, type LaneStatus } from '@/lib/costs/budget'
import { costLedgerReady, monthSpend } from '@/lib/costs/ledger-server'

type Supabase = ReturnType<typeof createServerSupabase>

// Agent runs (agent_runs, outreach_agents_migration.sql) and the API budget.
// Spec rule 13: one monthly budget for the whole system (agents/config.yaml
// budget.monthly_usd, $50). Each run reports its estimated cost (cost_usd)
// and the budget it ran under (counts.budget_usd), so the Approvals page and
// the agents read the same month-to-date figure. Month = UTC calendar month,
// the same month Anthropic bills.
//
// From the cost ledger (supabase/cost_ledger_migration.sql) the spend is the
// ledger's (usage + open reservations) plus cost_usd of runs not on the
// ledger yet, and the cap is the shared $50 of src/lib/costs/budget.ts.

export const DEFAULT_MONTHLY_BUDGET_USD = 50
export const BUDGET_PAUSE_PCT = 90

export interface MonthCost {
  month: string // YYYY-MM (UTC)
  spent_usd: number
  budget_usd: number
  pct: number
  // At or past BUDGET_PAUSE_PCT: non-urgent agent work pauses. Reading
  // replies and opt-outs never pause.
  paused_non_urgent: boolean
  runs: number
  // Per lane and the shared cap, with alert levels (src/lib/costs/budget.ts).
  lanes: LaneStatus[]
  ledger: boolean
}

export function utcMonthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

export async function monthToDateCost(supabase: Supabase, now = new Date()): Promise<MonthCost> {
  const start = utcMonthStart(now)
  const rows = await fetchAllRows<{ cost_usd: number | string | null; counts: { budget_usd?: unknown } | null; started_at: string }>(
    (from, to) => supabase.from('agent_runs').select('cost_usd, counts, started_at').gte('started_at', start.toISOString())
      .order('started_at', { ascending: false }).range(from, to),
    20_000,
  )
  const ledger = await costLedgerReady(supabase)
  const spend = await monthSpend(supabase, now, ledger)
  const spent = sharedSpent(spend)
  const latestBudget = Number(rows.find((r) => Number(r.counts?.budget_usd) > 0)?.counts?.budget_usd)
  const budget = ledger ? SHARED_CAP_USD : Number.isFinite(latestBudget) && latestBudget > 0 ? latestBudget : DEFAULT_MONTHLY_BUDGET_USD
  const pct = budget > 0 ? (spent / budget) * 100 : 0
  return {
    month: start.toISOString().slice(0, 7),
    spent_usd: Math.round(spent * 10_000) / 10_000,
    budget_usd: budget,
    pct: Math.round(pct * 10) / 10,
    paused_non_urgent: pct >= BUDGET_PAUSE_PCT,
    runs: rows.length,
    lanes: budgetStatus(spend),
    ledger,
  }
}
