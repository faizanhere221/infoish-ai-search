import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { activeShortlists, briefFromDb, briefView, briefWriteValues, loadBriefs, nicheErrors, BRIEF_COLUMNS } from '@/lib/outreach/briefs-server'
import { MAX_ACTIVE_SHORTLISTS, validateBrief } from '@/lib/outreach/shortlist'
import { NEEDS_BRIEFS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadAccess, leadNotFound, leadTypeFromSegment, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { type: string; leadId: string } }

async function brandExists(supabase: ReturnType<typeof createServerSupabase>, leadId: string): Promise<'ok' | 'missing' | 'deleted'> {
  const { data, error } = await supabase.from('outreach_brands').select('deleted_at').eq('lead_id', leadId).maybeSingle()
  if (error) {throw error}
  return !data ? 'missing' : data.deleted_at ? 'deleted' : 'ok'
}

// GET /api/admin/outreach/leads/brands/[leadId]/briefs: the brand's briefs,
// newest first, each with what it lacks (missing), qualified, stale; plus
// the active shortlist count. Staff who reach the lead (members: their own).
export async function GET(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'Forbidden' }, { status: 403 })}
  if (leadTypeFromSegment(params.type) !== 'brand') {return leadNotFound()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).briefs) {return NextResponse.json(NEEDS_BRIEFS_MIGRATION, { status: 409 })}
    if (!(await leadAccess(supabase, caller, 'brand', params.leadId)) || (await brandExists(supabase, params.leadId)) === 'missing') {return leadNotFound()}
    const [briefs, active] = await Promise.all([loadBriefs(supabase, params.leadId), activeShortlists(supabase)])
    return NextResponse.json({ briefs, active_shortlists: active, max_active: MAX_ACTIVE_SHORTLISTS })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/leads/[type]/[leadId]/briefs' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST: record a brief (staff who reach the lead). { budget_min?, budget_max?,
// budget_currency?, budget_basis? (per_creator default | total, schema 28), countries[], niches[] (NICHES), platforms[], formats[],
// creators_wanted?, timeline_start?, timeline_end?, deliverables?, source?,
// notes? }. One open brief per brand (409 when one is open: edit or close
// it). A brief may be saved before it is qualified; the shortlist waits.
export async function POST(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'Forbidden' }, { status: 403 })}
  if (leadTypeFromSegment(params.type) !== 'brand') {return leadNotFound()}
  try {
    const { values, errors } = validateBrief(await request.json().catch(() => null))
    const nicheErr = values ? nicheErrors(values.niches) : null
    if (!values || nicheErr) {return NextResponse.json({ error: 'Check the brief', fields: nicheErr ? { ...errors, niches: nicheErr } : errors }, { status: 400 })}
    const supabase = createServerSupabase()
    const features = await outreachFeatures(supabase)
    if (!features.briefs) {return NextResponse.json(NEEDS_BRIEFS_MIGRATION, { status: 409 })}
    const write = briefWriteValues(values, features.budgetBasis)
    if ('conflict' in write) {return NextResponse.json(write.conflict, { status: 409 })}
    if (!(await leadAccess(supabase, caller, 'brand', params.leadId))) {return leadNotFound()}
    const exists = await brandExists(supabase, params.leadId)
    if (exists === 'missing') {return leadNotFound()}
    if (exists === 'deleted') {return NextResponse.json({ error: 'This brand is deleted. Restore it first.', code: 'outreach_deleted' }, { status: 409 })}

    const { data, error } = await supabase.from('brand_briefs')
      .insert({ ...write.row, lead_id: params.leadId, created_by: caller.userId, updated_by: caller.userId })
      .select(BRIEF_COLUMNS).single()
    if (error) {
      if (error.code === '23505') {return NextResponse.json({ error: 'This brand has an open brief. Edit it, or close it first.', code: 'outreach_brief_open' }, { status: 409 })}
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      throw error
    }
    const brief = briefView(briefFromDb(data as unknown as Record<string, unknown>))
    logAdminAction({
      request, adminId: caller.userId, action: 'outreach_brief_added', targetType: 'outreach_brand', targetId: params.leadId, reason: 'brief',
      after: { brief_id: brief.id, qualified: brief.qualified, missing: brief.missing },
    })
    return NextResponse.json({ message: brief.qualified ? 'Brief saved. It is qualified for a shortlist.' : `Brief saved. Still needed: ${brief.missing.join(', ')}.`, brief }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/leads/[type]/[leadId]/briefs' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
