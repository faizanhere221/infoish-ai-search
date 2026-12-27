import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_VETTING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, leadTypeFromSegment, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { type: string; leadId: string; vettingId: string } }

// DELETE (admins): removes a mistaken vetting check, logged as 'db_edited'.
export async function DELETE(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  if (leadTypeFromSegment(params.type) !== 'creator') {return NextResponse.json({ error: 'Not found' }, { status: 404 })}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).vetting) {return NextResponse.json(NEEDS_VETTING_MIGRATION, { status: 409 })}
    const { data, error } = await supabase.rpc('outreach_vetting_delete', {
      p_id: params.vettingId, p_lead_id: params.leadId, p_user_id: caller.userId,
    })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      captureError(error, { route: 'DELETE /api/admin/outreach/database/[leadId]/vetting/[vettingId]' })
      return NextResponse.json({ error: 'Failed to delete' }, { status: 500 })
    }
    if (!data) {return NextResponse.json({ error: 'Vetting check not found' }, { status: 404 })}
    return NextResponse.json({ message: 'Vetting check deleted' })
  } catch (err) {
    captureError(err, { route: 'DELETE /api/admin/outreach/database/[leadId]/vetting/[vettingId]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
