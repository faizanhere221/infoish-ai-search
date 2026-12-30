import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { sendingStatus } from '@/lib/outreach/sending-server'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/sending/status (admins, the sender key)
// Modes, pause, the gate, today's capacity, counts, the bounce gate, the
// sending mailboxes and the runner's last run. No email text, no addresses
// of recipients.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin && caller.agentName !== 'sender') {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    return NextResponse.json({ status: await sendingStatus(supabase) })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/sending/status' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
