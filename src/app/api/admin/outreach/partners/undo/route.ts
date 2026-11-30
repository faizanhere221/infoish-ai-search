import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_PARTNERS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const schema = z.object({ activity_id: z.string().min(1).max(255) })

// POST /api/admin/outreach/partners/undo: { activity_id }. Your own latest
// contact, note or status change on that partner, within 10 minutes (all
// checked in outreach_partner_undo()).
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).partners) {return NextResponse.json(NEEDS_PARTNERS_MIGRATION, { status: 409 })}
    const { data, error } = await supabase.rpc('outreach_partner_undo', { p_activity_id: parsed.data.activity_id, p_user_id: caller.userId })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {
        const message = mapped.code === 'outreach_not_found' ? 'Action not found.' : mapped.message.replace('on this lead', 'on this partner')
        return NextResponse.json({ error: message, code: mapped.code }, { status: mapped.status })
      }
      throw error
    }
    return NextResponse.json({ message: 'Undone', ...(data as { partner_id: string }) })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/partners/undo' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
