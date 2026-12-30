import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { planSends } from '@/lib/outreach/sending-server'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// POST /api/admin/outreach/sending/plan (admins, the sender key)
// Drafts the next emails into Approvals (approve each): follow-ups due, the
// next person at a company, then new companies by score, up to today's
// sending capacity of first emails waiting. The templates and the first
// line are fixed rules from stored signals; no model writes them. Nothing
// is sent here.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin && caller.agentName !== 'sender') {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    try {
      const plan = await planSends(supabase, caller.userId)
      return NextResponse.json({ plan })
    } catch (err) {
      const mapped = mapDbError(err as { message?: string; code?: string })
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      throw err
    }
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/sending/plan' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
