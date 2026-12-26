import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { loadCutoDays, loadHandover } from '@/lib/outreach/cuto-briefing'
import { CUTO_DEADLINE_PKT, CUTO_STREAK_NEEDED, cutoStreak } from '@/lib/outreach/cuto-rules'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_AGENTS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/briefing/cuto/status (admins)
// The last 14 Karachi days of Cuto's briefing: fetch, report, the five
// checks; the streak of days that matched the backend facts; the handover
// switch. A day counts for the streak only when its latest report passed.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    const today = karachiToday()
    const [days, handover] = await Promise.all([loadCutoDays(supabase, today), loadHandover(supabase)])
    const streak = cutoStreak(days.filter((d) => d.pass !== null).map((d) => ({ date: d.date, pass: d.pass === true })), today)
    return NextResponse.json({
      today, days, streak, streak_needed: CUTO_STREAK_NEEDED, deadline_pkt: CUTO_DEADLINE_PKT,
      can_hand_over: streak >= CUTO_STREAK_NEEDED, handover,
      today_fetch: days.find((d) => d.date === today) ?? null,
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/briefing/cuto/status' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
