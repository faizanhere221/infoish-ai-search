import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { agentOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET (agents, scope runs:write): the agent's latest finished run that
// saved a cursor (where to resume reading each mailbox), or null.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent || !caller.agentName) {return agentOnly()}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    const { data, error } = await supabase.from('agent_runs')
      .select('id, started_at, finished_at, status, cursor, counts')
      .eq('agent', caller.agentName)
      .in('status', ['ok', 'partial'])
      .is('counts->>dry_run', null) // dry runs record cost only, never a cursor
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) {throw error}
    return NextResponse.json({ run: data ?? null })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/agent-runs/latest' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
