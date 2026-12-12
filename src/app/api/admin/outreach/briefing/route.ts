import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { loadBriefingFacts } from '@/lib/outreach/briefing'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET ?date=YYYY-MM-DD (Karachi day, default today): the facts for Agent 7's
// daily briefing (src/lib/outreach/briefing.ts). Read-only. Agent keys need
// the briefing:read scope (middleware); people need admin or super admin.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent && !caller.isAdmin) {return adminOnly()}
  const date = request.nextUrl.searchParams.get('date') ?? karachiToday()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return NextResponse.json({ error: 'date must be YYYY-MM-DD', fields: { date: ['Use YYYY-MM-DD'] } }, { status: 400 })
  }

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    return NextResponse.json({ briefing: await loadBriefingFacts(supabase, date) })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/briefing' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
