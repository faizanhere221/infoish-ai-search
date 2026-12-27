import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_VETTING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadAccess, leadNotFound, leadTypeFromSegment, mapDbError, unauthorized } from '@/lib/outreach/server'
import { validateVetting } from '@/lib/outreach/vetting'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { type: string; leadId: string } }

// POST /api/admin/outreach/database/creators/[leadId]/vetting: adds a vetting
// check (members on their own leads, admins on any). People only: agents
// propose a check inside a database_update approval. The verdict is computed
// by the database from the fixed rules (vetting.ts). The checks themselves
// come back with GET /api/admin/outreach/database/creators/[leadId].
export async function POST(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'Agents propose vetting checks through approvals' }, { status: 403 })}
  if (leadTypeFromSegment(params.type) !== 'creator') {return NextResponse.json({ error: 'Not found' }, { status: 404 })}

  try {
    const body = await request.json().catch(() => null)
    const { values, errors } = validateVetting(body, karachiToday())
    const bad = Object.keys(errors)
    if (bad.length > 0) {
      return NextResponse.json({ error: errors[bad[0]], fields: Object.fromEntries(bad.map((f) => [f, [errors[f]]])) }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).vetting) {return NextResponse.json(NEEDS_VETTING_MIGRATION, { status: 409 })}
    if (!(await leadAccess(supabase, caller, 'creator', params.leadId))) {return leadNotFound()}

    const { data, error } = await supabase.rpc('outreach_vetting_add', {
      p_lead_id: params.leadId, p_user_id: caller.userId, p_row: values, p_approval_id: null,
    })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      captureError(error, { route: 'POST /api/admin/outreach/database/[leadId]/vetting' })
      return NextResponse.json({ error: 'Failed to save' }, { status: 500 })
    }
    return NextResponse.json({ message: 'Vetting check added', vetting: data }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/database/[leadId]/vetting' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
