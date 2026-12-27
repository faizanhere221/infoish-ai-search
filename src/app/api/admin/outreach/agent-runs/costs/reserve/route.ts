import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { AGENT_LANES, LANES } from '@/lib/costs/budget'
import { costLedgerReady, NEEDS_COST_MIGRATION, reserveCost } from '@/lib/costs/ledger-server'
import { agentOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const itemSchema = z.object({
  model: z.string().min(1).max(80),
  prompt_tokens: z.number().int().min(0).max(5_000_000),
  max_output_tokens: z.number().int().min(0).max(200_000),
  batch: z.boolean().default(false),
  web_searches: z.number().int().min(0).max(100).default(0),
  requests: z.number().int().min(1).max(1000).default(1),
})

const reserveSchema = z.object({
  run_id: z.string().min(1).max(255).nullable().default(null),
  lane: z.enum(LANES),
  purpose: z.string().min(1).max(40).nullable().default(null),
  step: z.string().min(1).max(60),
  estimate: z.array(itemSchema).min(1).max(50),
})

// POST (agents, scope runs:write): reserve the most a paid step may cost
// before making it (v4.1 section 7). The server prices the estimate
// (src/lib/costs/prices.ts) and cost_reserve() decides under one lock.
// 200 {ok: true, id} = go; 200 {ok: false, code, reason} = the step defers
// (saved as a deferred row). Settle with PATCH .../costs/<id>.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent || !caller.agentName) {return agentOnly()}

  try {
    const parsed = reserveSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const b = parsed.data
    if (!(AGENT_LANES[caller.agentName] ?? []).includes(b.lane)) {
      return NextResponse.json({ error: `${caller.agentName} has no budget in lane ${b.lane}`, code: 'cost_lane_not_allowed' }, { status: 403 })
    }
    const supabase = createServerSupabase()
    if (!(await costLedgerReady(supabase))) {return NextResponse.json(NEEDS_COST_MIGRATION, { status: 409 })}

    // The run must be this agent's own; it moves onto the ledger (counts.ledger).
    if (b.run_id) {
      const { data: run, error } = await supabase.from('agent_runs').select('id, counts').eq('id', b.run_id).eq('agent', caller.agentName).maybeSingle()
      if (error) {throw error}
      if (!run) {return NextResponse.json({ error: 'Run not found' }, { status: 404 })}
      const counts = (run.counts ?? {}) as Record<string, unknown>
      if (counts.ledger !== true) {
        const { error: upErr } = await supabase.from('agent_runs').update({ counts: { ...counts, ledger: true } }).eq('id', run.id)
        if (upErr) {throw upErr}
      }
    }

    const result = await reserveCost(supabase, {
      agent: caller.agentName, keyId: caller.agentKeyId ?? null, runId: b.run_id, lane: b.lane, purpose: b.purpose, step: b.step, estimate: b.estimate,
    })
    return NextResponse.json({ reservation: result })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/agent-runs/costs/reserve' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
