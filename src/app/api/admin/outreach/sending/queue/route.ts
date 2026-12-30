import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'
import { creatorFollowUpsDue, loadSendSettings } from '@/lib/outreach/sending-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/sending/queue?limit=&offset=&ready=1 (admins)
// Every Found brand on the yc / apollo / sponsor / manual lists with a work
// email contact and no email yet, best score first, then the newest signal,
// with the first-line signal and why the rest wait (not fit, no line).
// creator (schema 30): the creator first-email queue (Found creators with an
// email and a noted video, oldest first, and why the rest wait), the creator
// follow-ups due and the creator mode; null before the discovery migration.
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
    let creator: unknown = null
    if ((await outreachFeatures(supabase)).discovery) {
      const [cq, due, settings] = await Promise.all([
        supabase.rpc('outreach_send_creator_queue', { p_limit: 50 }),
        creatorFollowUpsDue(supabase, 50),
        loadSendSettings(supabase),
      ])
      if (cq.error) {throw cq.error}
      creator = {
        mode: settings.modes.creator,
        queue: cq.data,
        follow_ups_due: due.map((f) => ({ lead_id: f.creator_lead_id, name: f.name, niche: f.niche, to_name: f.to_name, subject: f.subject, open_request: f.open_request })),
      }
    }
    return NextResponse.json({ queue: data, creator })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/sending/queue' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
