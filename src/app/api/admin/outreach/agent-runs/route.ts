import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, agentOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const startSchema = z.object({
  draft_only: z.boolean().default(true),
  counts: z.record(z.unknown()).default({}),
  // A dry run is recorded for its token cost only (counts.dry_run = true): it
  // never saves a cursor and the briefing does not count it as the agent running.
  dry_run: z.boolean().default(false),
})

// GET (admins): the latest runs, newest first (?agent=, ?limit= up to 100).
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json({ runs: [], ready: false })}
    const sp = request.nextUrl.searchParams
    const limit = Math.min(Math.max(Number(sp.get('limit')) || 20, 1), 100)
    let q = supabase.from('agent_runs')
      .select('id, agent, started_at, finished_at, status, draft_only, counts, cost_usd, error')
      .order('started_at', { ascending: false }).limit(limit)
    const agent = sp.get('agent')
    if (agent) {q = q.eq('agent', agent.slice(0, 50))}
    const { data, error } = await q
    if (error) {throw error}
    return NextResponse.json({ runs: data ?? [], ready: true })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/agent-runs' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST (agents, scope runs:write): start a run. The agent comes from its key.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent || !caller.agentName) {return agentOnly()}

  try {
    const parsed = startSchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    // counts.ledger is the server's to set (agent-runs/costs/reserve), never the agent's.
    const { ledger: _ignored, ...counts } = parsed.data.counts
    const { data, error } = await supabase.from('agent_runs').insert({
      agent: caller.agentName,
      key_id: caller.agentKeyId,
      draft_only: parsed.data.draft_only,
      counts: parsed.data.dry_run ? { ...counts, dry_run: true } : counts,
    }).select('id, agent, started_at, status, draft_only').single()
    if (error) {throw error}
    return NextResponse.json({ message: 'Run started', run: data }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/agent-runs' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
