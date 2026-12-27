import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { costOverview } from '@/lib/costs/ledger-server'
import { PRICE_TABLE } from '@/lib/costs/prices'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET (admins; agents with runs:write): the month's spend per lane against
// its cap, alert levels (70 / 90 / 100), open reservations, what deferred
// for budget, and the price table in use.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin && !caller.isAgent) {return NextResponse.json({ error: 'Admin access required' }, { status: 403 })}

  try {
    const supabase = createServerSupabase()
    const overview = await costOverview(supabase)
    return NextResponse.json({
      costs: overview,
      prices: { version: PRICE_TABLE.version, source_url: PRICE_TABLE.source_url, read_on: PRICE_TABLE.read_on, models: Object.keys(PRICE_TABLE.models) },
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/agent-runs/costs' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
