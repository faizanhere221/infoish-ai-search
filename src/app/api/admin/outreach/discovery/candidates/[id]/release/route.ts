import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_DISCOVERY_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// POST /api/admin/outreach/discovery/candidates/[id]/release (staff): gives your claim back.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'People check candidates' }, { status: 403 })}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).discovery) {return NextResponse.json(NEEDS_DISCOVERY_MIGRATION, { status: 409 })}
    const { data, error } = await supabase.rpc('outreach_discovery_release', { p_id: params.id, p_user_id: caller.userId })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      throw error
    }
    return NextResponse.json({ message: 'Released', candidate: data })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/discovery/candidates/[id]/release' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
