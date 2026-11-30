import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { managedByNote } from '@/lib/outreach/rules'
import { outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadAccess, leadNotFound, unauthorized } from '@/lib/outreach/server'
import { loadCreatorManagers } from '@/lib/outreach/partners-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { type: string; leadId: string } }

// GET /api/admin/outreach/leads/creators/[leadId]/managers: "Managed by"
// for a creator lead. A member sees a partner they don't own by name and
// owner only, plus the note to check with that owner first.
export async function GET(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (params.type !== 'creators') {return NextResponse.json({ error: 'Not found' }, { status: 404 })}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).partners) {return NextResponse.json({ managers: [], note: null, available: false })}
    if (!(await leadAccess(supabase, caller, 'creator', params.leadId))) {return leadNotFound()}
    const managers = await loadCreatorManagers(supabase, caller, params.leadId)
    return NextResponse.json({ managers, note: managedByNote(managers), available: true })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/leads/[type]/[leadId]/managers' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
