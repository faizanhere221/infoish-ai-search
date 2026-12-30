import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/sending/queue?limit=&offset=&ready=1 (admins)
// Every Found brand on the yc / apollo / sponsor / manual lists with a work
// email contact and no email yet, best score first, then the newest signal,
// with the first-line signal and why the rest wait (not fit, no line).
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const p = request.nextUrl.searchParams
    const { data, error } = await supabase.rpc('outreach_send_queue', {
      p_limit: Math.min(Math.max(Number(p.get('limit')) || 50, 1), 200),
      p_offset: Math.max(Number(p.get('offset')) || 0, 0),
      p_ready_only: p.get('ready') === '1',
    })
    if (error) {throw error}
    return NextResponse.json({ queue: data })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/sending/queue' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
