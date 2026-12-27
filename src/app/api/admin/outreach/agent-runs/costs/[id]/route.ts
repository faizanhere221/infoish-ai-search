import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { budgetStatus } from '@/lib/costs/budget'
import { costLedgerReady, monthSpend, NEEDS_COST_MIGRATION, settleCost, syncCostAlerts, utcMonth } from '@/lib/costs/ledger-server'
import { agentOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const id = z.string().max(255).nullable().default(null)

const lineSchema = z.object({
  model: z.string().min(1).max(80),
  input_tokens: z.number().int().min(0).max(10_000_000),
  output_tokens: z.number().int().min(0).max(1_000_000),
  cache_write_tokens: z.number().int().min(0).max(10_000_000).default(0),
  cache_read_tokens: z.number().int().min(0).max(10_000_000).default(0),
  web_searches: z.number().int().min(0).max(1000).default(0),
  batch: z.boolean().default(false),
  request_id: id,
  batch_id: id,
  tier: z.number().int().min(0).max(4).nullable().default(null),
  outcome_type: z.string().max(40).nullable().default(null),
  outcome_id: id,
})

const settleSchema = z.object({
  lines: z.array(lineSchema).max(500),
})

// PATCH (agents, scope runs:write): settle the agent's own reservation with
// what the step actually used, one line per paid request (failed requests
// that were billed included). The server prices each line. A second settle
// is a no-op ({already: true}); a deferred reservation answers 409.
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent || !caller.agentName) {return agentOnly()}

  try {
    const parsed = settleSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await costLedgerReady(supabase))) {return NextResponse.json(NEEDS_COST_MIGRATION, { status: 409 })}
    try {
      const result = await settleCost(supabase, {
        id: params.id.slice(0, 255), agent: caller.agentName, keyId: caller.agentKeyId ?? null, runId: null, lane: null, lines: parsed.data.lines,
      })
      // Record any 70 / 90 / 100% crossing now (best effort: never fails a settle).
      try {
        const now = new Date()
        await syncCostAlerts(supabase, utcMonth(now), budgetStatus(await monthSpend(supabase, now, true)))
      } catch (err) {
        captureError(err, { where: 'cost settle alerts' })
      }
      return NextResponse.json({ settled: result })
    } catch (err) {
      const msg = (err as { message?: string }).message ?? ''
      if (msg.includes('cost_not_found')) {return NextResponse.json({ error: 'Reservation not found' }, { status: 404 })}
      if (msg.includes('cost_deferred')) {return NextResponse.json({ error: 'This reservation was deferred: nothing to settle', code: 'cost_deferred' }, { status: 409 })}
      throw err
    }
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/agent-runs/costs/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
