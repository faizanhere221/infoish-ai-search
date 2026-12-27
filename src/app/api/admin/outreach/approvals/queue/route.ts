import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { QUEUE_CAPS } from '@/lib/queue/rules'
import { queueCounts } from '@/lib/queue/server'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/approvals/queue (admins; agents with approvals:read):
// pending counts against the queue caps (src/lib/queue/rules.ts), so an
// agent skips drafting work the queue would refuse (no model call).
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin && !caller.isAgent) {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    const counts = await queueCounts(supabase)
    return NextResponse.json({
      counts,
      caps: QUEUE_CAPS,
      paused: {
        drafts: counts.actionable >= QUEUE_CAPS.actionable,
        creator_replies: counts.actionable >= QUEUE_CAPS.actionable || counts.creator_replies >= QUEUE_CAPS.creator_replies,
      },
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/approvals/queue' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
