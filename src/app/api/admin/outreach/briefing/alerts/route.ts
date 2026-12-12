import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { briefingEmailsToday, loadBriefingAlerts } from '@/lib/outreach/briefing'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET ?since=<ISO time>: Agent 5's urgent brand-reply and opt-out items
// created after `since`, oldest first (Agent 7's instant alerts), and the
// emails Agent 7 sent today (its daily limit). Read-only.
// Agent keys need briefing:read; people need admin or super admin.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent && !caller.isAdmin) {return adminOnly()}
  const since = request.nextUrl.searchParams.get('since') ?? ''
  if (Number.isNaN(Date.parse(since))) {
    return NextResponse.json({ error: 'since must be an ISO time', fields: { since: ['Use an ISO time'] } }, { status: 400 })
  }

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    const [alerts, sentToday] = await Promise.all([loadBriefingAlerts(supabase, new Date(since).toISOString()), briefingEmailsToday(supabase)])
    return NextResponse.json({ alerts, briefing_emails_today: sentToday })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/briefing/alerts' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
