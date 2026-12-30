import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { karachiToday } from '@/lib/outreach/rules'
import { FIT_OK, cleanQuote } from '@/lib/outreach/sending'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('confirmed_not_fit') }),
  // The person read the page: the product line is the page's own words.
  z.object({
    decision: z.literal('marked_fit'),
    category: z.enum(FIT_OK as unknown as [string, ...string[]]),
    product_line: z.string().trim().min(10).max(300),
  }),
])

// PATCH /api/admin/outreach/sending/fit/[id] (admins, logged)
//   { decision: 'confirmed_not_fit' }  the brand stays out of the queue
//   { decision: 'marked_fit', category, product_line }  adds the ai_saas_fit
//     signal from the checked page (by the person), so the queue writes a line
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const b = parsed.data
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const { data: check, error: cErr } = await supabase.from('brand_fit_checks').select('id, lead_id, url, final_url, outcome, decision').eq('id', params.id).maybeSingle()
    if (cErr) {throw cErr}
    if (!check) {return NextResponse.json({ error: 'Fit check not found' }, { status: 404 })}
    const now = new Date().toISOString()
    let signalId: string | null = null
    if (b.decision === 'marked_fit') {
      const line = cleanQuote(b.product_line)
      const { data: sig, error: sErr } = await supabase.rpc('outreach_brand_signal_add', {
        p_lead_id: check.lead_id, p_kind: 'ai_saas_fit', p_source_url: (check.final_url as string | null) ?? check.url, p_seen_on: karachiToday(),
        p_event_on: null, p_evidence: line, p_detail: { category: b.category, line_source: 'person', fit_check_id: check.id }, p_via: 'person', p_user_id: caller.userId,
      })
      if (sErr) {
        const mapped = mapDbError(sErr)
        if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
        throw sErr
      }
      signalId = ((sig as { id?: string } | null)?.id) ?? null
    }
    const { error: uErr } = await supabase.from('brand_fit_checks')
      .update({ decision: b.decision, decided_by: caller.userId, decided_at: now, ...(signalId ? { signal_id: signalId } : {}) })
      .eq('id', check.id)
    if (uErr) {throw uErr}
    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_fit_decided', targetType: 'outreach_brand', targetId: check.lead_id as string,
      reason: b.decision, before: { outcome: check.outcome, decision: check.decision }, after: { decision: b.decision, signal_id: signalId },
    })
    return NextResponse.json({ message: 'Saved', signal_id: signalId })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/sending/fit/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
