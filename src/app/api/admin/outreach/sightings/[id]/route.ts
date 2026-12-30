import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { EVIDENCE_MAX } from '@/lib/outreach/brand-signals'
import { NEEDS_BRAND_SIGNALS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { id: string } }

const removeSchema = z.object({ note: z.string().max(EVIDENCE_MAX).nullish() })

// DELETE /api/admin/outreach/sightings/[id]: remove a sighting recorded by
// mistake (admins, soft), with its "sponsors creators" signal. Logged.
export async function DELETE(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return NextResponse.json({ error: 'Only admins remove sightings' }, { status: 403 })}
  try {
    const parsed = removeSchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid note', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).brandSignals) {return NextResponse.json(NEEDS_BRAND_SIGNALS_MIGRATION, { status: 409 })}
    const note = parsed.data.note?.trim() || null
    const { data, error } = await supabase.rpc('outreach_brand_sighting_remove', { p_id: params.id, p_user_id: caller.userId, p_note: note })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      captureError(error, { route: 'DELETE /api/admin/outreach/sightings/[id]' })
      return NextResponse.json({ error: 'Failed to remove' }, { status: 500 })
    }
    const row = data as { brand_lead_id?: string }
    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_brand_sighting_removed', targetType: 'outreach_brand',
      targetId: row.brand_lead_id ?? params.id, reason: note ?? 'removed', after: { sighting_id: params.id },
    })
    return NextResponse.json({ message: 'Sighting removed', sighting: data })
  } catch (err) {
    captureError(err, { route: 'DELETE /api/admin/outreach/sightings/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
