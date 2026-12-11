import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { monthToDateCost } from '@/lib/outreach/agent-runs'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET (admins; agents with runs:write): month-to-date estimated API cost of
// every agent against the monthly budget. Agents read it before non-urgent
// work: at 90% they pause it (reading replies and opt-outs never pause).
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin && !caller.isAgent) {return NextResponse.json({ error: 'Admin access required' }, { status: 403 })}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    return NextResponse.json({ cost: await monthToDateCost(supabase) })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/agent-runs/usage' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
