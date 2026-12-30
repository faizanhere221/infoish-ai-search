import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { BRIEF_CLOSE_REASONS, validateBrief } from '@/lib/outreach/shortlist'
import { BRIEF_COLUMNS, briefFromDb, briefView, briefWriteValues, loadBrief, nicheErrors } from '@/lib/outreach/briefs-server'
import { NEEDS_BRIEFS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadAccess, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  version: z.number().int().min(1),
  action: z.enum(['edit', 'reconfirm', 'close']),
  brief: z.record(z.string(), z.unknown()).optional(),
  close_reason: z.enum(BRIEF_CLOSE_REASONS).optional(),
})

const notFound = () => NextResponse.json({ error: 'Brief not found' }, { status: 404 })

// PATCH /api/admin/outreach/briefs/[id] (staff who reach the brand lead)
//   { version, action: 'edit', brief: {...} }  every field again; version + 1
//   { version, action: 'reconfirm' }            the brand confirmed it again today
//   { version, action: 'close', close_reason }  frees its shortlist slot
// `version` is the one the person saw: a different one answers 409 (someone
// changed it). A closed brief is never edited. Logged with logAdminAction.
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'Forbidden' }, { status: 403 })}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const { version, action } = parsed.data
    const supabase = createServerSupabase()
    const features = await outreachFeatures(supabase)
    if (!features.briefs) {return NextResponse.json(NEEDS_BRIEFS_MIGRATION, { status: 409 })}
    const current = await loadBrief(supabase, params.id)
    if (!current || !(await leadAccess(supabase, caller, 'brand', current.lead_id))) {return notFound()}
    if (current.status === 'closed') {return NextResponse.json({ error: 'This brief is closed. Record a new brief for the brand.', code: 'outreach_brief_closed' }, { status: 409 })}
    if (current.version !== version) {return NextResponse.json({ error: 'Someone changed this brief since you opened it. Reload it and check again.', code: 'outreach_brief_changed', brief: briefView(current) }, { status: 409 })}

    const now = new Date().toISOString()
    let update: Record<string, unknown>
    if (action === 'edit') {
      const { values, errors } = validateBrief(parsed.data.brief ?? {})
      const nicheErr = values ? nicheErrors(values.niches) : null
      if (!values || nicheErr) {return NextResponse.json({ error: 'Check the brief', fields: nicheErr ? { ...errors, niches: nicheErr } : errors }, { status: 400 })}
      const write = briefWriteValues(values, features.budgetBasis)
      if ('conflict' in write) {return NextResponse.json(write.conflict, { status: 409 })}
      update = { ...write.row, version: version + 1, updated_by: caller.userId, updated_at: now }
    } else if (action === 'reconfirm') {
      update = { confirmed_at: now, updated_by: caller.userId, updated_at: now }
    } else {
      if (!parsed.data.close_reason) {return NextResponse.json({ error: 'Pick why the brief is closed', fields: { close_reason: ['Required'] } }, { status: 400 })}
      update = { status: 'closed', closed_at: now, closed_by: caller.userId, close_reason: parsed.data.close_reason, updated_by: caller.userId, updated_at: now }
    }
    // One conditional UPDATE: two people at once change it once.
    const { data, error } = await supabase.from('brand_briefs').update(update)
      .eq('id', params.id).eq('version', version).neq('status', 'closed').select(BRIEF_COLUMNS).maybeSingle()
    if (error) {throw error}
    if (!data) {return NextResponse.json({ error: 'Someone changed this brief a moment ago. Reload it.', code: 'outreach_brief_changed' }, { status: 409 })}
    const brief = briefView(briefFromDb(data as unknown as Record<string, unknown>))
    logAdminAction({
      request, adminId: caller.userId, action: `outreach_brief_${action === 'edit' ? 'edited' : action === 'reconfirm' ? 'reconfirmed' : 'closed'}`,
      targetType: 'outreach_brand', targetId: current.lead_id, reason: parsed.data.close_reason ?? action,
      before: { brief_id: current.id, version: current.version, status: current.status },
      after: { version: brief.version, status: brief.status, qualified: brief.qualified },
    })
    const message = action === 'edit' ? (brief.qualified ? 'Brief saved.' : `Brief saved. Still needed: ${brief.missing.join(', ')}.`)
      : action === 'reconfirm' ? 'Marked as reconfirmed today.' : 'Brief closed.'
    return NextResponse.json({ message, brief })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/briefs/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
