import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { agentOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const finishSchema = z.object({
  status: z.enum(['running', 'ok', 'partial', 'error']),
  counts: z.record(z.unknown()).optional(),
  cursor: z.record(z.unknown()).optional(),
  cost_usd: z.number().min(0).max(10_000).optional(),
  error: z.string().max(5000).nullable().optional(),
})

// PATCH (agents, scope runs:write): update / finish the agent's OWN run
// (counts, token use, cost, IMAP cursor). Another agent's run answers 404.
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent || !caller.agentName) {return agentOnly()}

  try {
    const parsed = finishSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    const { status, counts, cursor, cost_usd, error: runError } = parsed.data
    // A dry run (counts.dry_run, set when it started) stays a dry run: the
    // flag survives a counts update, and it never saves a cursor, so the
    // next live run can't resume from it.
    const { data: current, error: curError } = await supabase.from('agent_runs')
      .select('counts').eq('id', params.id).eq('agent', caller.agentName).maybeSingle()
    if (curError) {throw curError}
    if (!current) {return NextResponse.json({ error: 'Run not found' }, { status: 404 })}
    const dryRun = (current.counts as Record<string, unknown> | null)?.dry_run === true
    // counts.ledger is set by the server when the run first reserves
    // (agent-runs/costs/reserve): its cost then lives in cost_ledger, and
    // cost_usd stops counting toward the month. An update can't clear it.
    const onLedger = (current.counts as Record<string, unknown> | null)?.ledger === true
    const update: Record<string, unknown> = { status }
    if (status !== 'running') {update.finished_at = new Date().toISOString()}
    if (counts) {
      const { ledger: _ignored, ...rest } = counts
      update.counts = { ...rest, ...(dryRun ? { dry_run: true } : {}), ...(onLedger ? { ledger: true } : {}) }
    }
    if (cursor && !dryRun) {update.cursor = cursor}
    if (cost_usd !== undefined) {update.cost_usd = Math.round(cost_usd * 10_000) / 10_000}
    if (runError !== undefined) {update.error = runError}

    const { data, error } = await supabase.from('agent_runs').update(update)
      .eq('id', params.id).eq('agent', caller.agentName)
      .select('id, status, finished_at, cost_usd').maybeSingle()
    if (error) {throw error}
    if (!data) {return NextResponse.json({ error: 'Run not found' }, { status: 404 })}
    return NextResponse.json({ run: data })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/agent-runs/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
