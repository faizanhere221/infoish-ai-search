import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { SEND_STATUSES } from '@/lib/outreach/sending'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const LIST_COLUMNS =
  'id, stream, brand_lead_id, creator_lead_id, contact_id, mailbox_id, kind, to_email, to_name, subject, template, line_kind, line_source_url, ' +
  'status, approval_id, approved_at, claimed_at, attempts, next_attempt_at, sent_at, bounced_at, complaint_at, error, log_error, cancelled_reason, created_at, updated_at'

// GET /api/admin/outreach/sending/sends?status=&limit=&offset= (admins)
// The emails, newest first. The body is on the Approvals item.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const p = request.nextUrl.searchParams
    const limit = Math.min(Math.max(Number(p.get('limit')) || 50, 1), 200)
    const offset = Math.max(Number(p.get('offset')) || 0, 0)
    const status = p.get('status')
    let q = supabase.from('outreach_sends').select(LIST_COLUMNS, { count: 'exact' }).order('updated_at', { ascending: false }).range(offset, offset + limit - 1)
    if (status && (SEND_STATUSES as readonly string[]).includes(status)) {q = q.eq('status', status)}
    const { data, count, error } = await q
    if (error) {throw error}
    return NextResponse.json({ sends: data ?? [], total: count ?? 0 })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/sending/sends' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
