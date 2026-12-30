import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { MAX_ACTIVE_SHORTLISTS, SHORTLIST_MAX_SIZE } from '@/lib/outreach/shortlist'
import { loadBrief, previewShortlist } from '@/lib/outreach/briefs-server'
import { NEEDS_BRIEFS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  version: z.number().int().min(1),
  commit: z.boolean().default(false),
  size: z.number().int().min(1).max(SHORTLIST_MAX_SIZE).nullish(),
  exclude: z.array(z.string().regex(/^C-\d+$/)).max(300).default([]),
  override: z.boolean().default(false),
})

// POST /api/admin/outreach/briefs/[id]/shortlist (admins)
//   { version, commit: false, size?, exclude? }  preview: the ranked
//     shortlist within the budget, the next ones that fit, everyone left out
//     and why, the totals (10% per row, the deal minimum: $100, or the
//     Team page setting in GBP / EUR / other currencies). The budget is per
//     creator (rate plus 10% at most budget_max) or the deal total, by
//     the brief's budget_basis.
//   { version, commit: true, size?, exclude?, override? }  the same build,
//     queued as one `shortlist` item on Approvals (outreach_brief_shortlist():
//     qualified, confirmed within 5 working days, 3 active shortlists at most;
//     override: super admins only). Refused (409 outreach_fee_minimum_missing)
//     when the brief's currency has no minimum set. Nothing is sent.
// The build reads the Creator Database again on commit, so the queued
// shortlist is what the rules give now, not an old preview.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const { version, commit, size, exclude, override } = parsed.data
    if (override && !caller.isSuperAdmin) {return NextResponse.json({ error: 'Only a super admin starts a shortlist past the limit of 3 active.' }, { status: 403 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).briefs) {return NextResponse.json(NEEDS_BRIEFS_MIGRATION, { status: 409 })}
    const brief = await loadBrief(supabase, params.id)
    if (!brief) {return NextResponse.json({ error: 'Brief not found' }, { status: 404 })}
    if (brief.version !== version) {return NextResponse.json({ error: 'Someone changed this brief since you opened it. Reload it and check again.', code: 'outreach_brief_changed' }, { status: 409 })}

    const preview = await previewShortlist(supabase, caller, brief, { size, exclude })
    if (!commit) {return NextResponse.json({ preview })}

    if (preview.fee_minimum === null) {
      return NextResponse.json({
        error: `No Infoishai fee minimum is set for ${brief.budget_currency}. A super admin sets it on the Team page (Managed deal fee minimum) before this shortlist is queued.`,
        code: 'outreach_fee_minimum_missing', preview,
      }, { status: 409 })
    }
    if (preview.rows.length === 0) {return NextResponse.json({ error: 'No creator fits this brief yet. Check who was left out and why.', code: 'outreach_shortlist_empty', preview }, { status: 409 })}
    const { data: company } = await supabase.from('outreach_brands').select('company').eq('lead_id', brief.lead_id).maybeSingle()
    const name = (company?.company as string | null) ?? brief.lead_id
    const payload = {
      creator_lead_ids: preview.rows.map((r) => r.lead_id),
      rows: preview.rows,
      totals: preview.totals,
      left_out: preview.left_out.slice(0, 100),
      size: size ?? brief.creators_wanted ?? null,
      excluded: exclude,
    }
    const { data, error } = await supabase.rpc('outreach_brief_shortlist', {
      p_brief_id: brief.id, p_version: version, p_payload: payload,
      p_subject: `Shortlist for ${name}: ${preview.rows.length} creator${preview.rows.length === 1 ? '' : 's'}`,
      p_note: `Built from brief v${brief.version} by the shortlist rules. Check each creator, then copy the text or download the CSV. Nothing is sent.`,
      p_override: override, p_max_active: MAX_ACTIVE_SHORTLISTS, p_user_id: caller.userId,
    })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code, detail: mapped.detail }, { status: mapped.status })}
      throw error
    }
    const out = data as { approval_id: string; duplicate: boolean }
    if (!out.duplicate) {
      logAdminAction({
        request, adminId: caller.userId, action: 'outreach_shortlist_built', targetType: 'outreach_brand', targetId: brief.lead_id,
        reason: override ? 'override' : 'brief', after: { brief_id: brief.id, version, approval_id: out.approval_id, creators: preview.rows.length, total: preview.totals.total },
      })
    }
    return NextResponse.json({
      message: out.duplicate ? 'A shortlist for this brief is already waiting on Approvals.' : 'Shortlist added to Approvals.',
      approval_id: out.approval_id, duplicate: out.duplicate,
    }, { status: out.duplicate ? 200 : 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/briefs/[id]/shortlist' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
