import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { EVIDENCE_MAX } from '@/lib/outreach/brand-signals'
import { NEEDS_BRAND_SIGNALS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadTypeFromSegment, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { type: string; leadId: string; signalId: string } }

const removeSchema = z.object({ note: z.string().max(EVIDENCE_MAX).nullish() })

// DELETE /api/admin/outreach/leads/brands/[leadId]/signals/[signalId]:
// remove a signal (admins, soft: the row stays with removed_at). A signal
// from a sighting is removed with its sighting. Logged.
export async function DELETE(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return NextResponse.json({ error: 'Only admins remove brand signals' }, { status: 403 })}
  if (leadTypeFromSegment(params.type) !== 'brand') {return NextResponse.json({ error: 'Not found' }, { status: 404 })}
  try {
    const parsed = removeSchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid note', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).brandSignals) {return NextResponse.json(NEEDS_BRAND_SIGNALS_MIGRATION, { status: 409 })}

    // The signal must belong to this brand: a wrong pair is a 404, never a removal.
    const { data: row, error: readError } = await supabase.from('brand_signals').select('id, lead_id').eq('id', params.signalId).maybeSingle()
    if (readError) {throw readError}
    if (!row || row.lead_id !== params.leadId) {return NextResponse.json({ error: 'Signal not found' }, { status: 404 })}

    const note = parsed.data.note?.trim() || null
    const { data, error } = await supabase.rpc('outreach_brand_signal_remove', { p_id: params.signalId, p_user_id: caller.userId, p_note: note })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      captureError(error, { route: 'DELETE /api/admin/outreach/leads/[type]/[leadId]/signals/[signalId]' })
      return NextResponse.json({ error: 'Failed to remove' }, { status: 500 })
    }
    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_brand_signal_removed', targetType: 'outreach_brand',
      targetId: params.leadId, reason: note ?? 'removed', after: { signal_id: params.signalId },
    })
    return NextResponse.json({ message: 'Signal removed', signal: data })
  } catch (err) {
    captureError(err, { route: 'DELETE /api/admin/outreach/leads/[type]/[leadId]/signals/[signalId]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
