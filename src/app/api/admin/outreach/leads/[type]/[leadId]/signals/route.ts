import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { EVIDENCE_MAX, MANUAL_SIGNAL_KINDS, validateSignal } from '@/lib/outreach/brand-signals'
import { loadBrandEvidence } from '@/lib/outreach/brand-signals-server'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_BRAND_SIGNALS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, leadAccess, leadNotFound, leadTypeFromSegment, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

type Params = { params: { type: string; leadId: string } }

const signalSchema = z.object({
  kind: z.enum(MANUAL_SIGNAL_KINDS),
  source_url: z.string().max(1000),
  seen_on: z.string().max(10),
  event_on: z.string().max(10).nullish(),
  evidence: z.string().max(EVIDENCE_MAX),
  detail: z.record(z.string(), z.string().max(200)).nullish(),
})

const notBrand = () => NextResponse.json({ error: 'Not found' }, { status: 404 })

// GET /api/admin/outreach/leads/brands/[leadId]/signals: the brand's signals,
// sightings, score and reasons, each with its source link. Staff who reach
// the lead (members: their own).
export async function GET(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (leadTypeFromSegment(params.type) !== 'brand') {return notBrand()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).brandSignals) {return NextResponse.json(NEEDS_BRAND_SIGNALS_MIGRATION, { status: 409 })}
    if (!(await leadAccess(supabase, caller, 'brand', params.leadId))) {return leadNotFound()}
    return NextResponse.json(await loadBrandEvidence(supabase, params.leadId))
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/leads/[type]/[leadId]/signals' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST: add one signal (admins). { kind, source_url, seen_on, event_on?,
// evidence, detail? }. sponsors_creators comes only from a sighting
// (POST /api/admin/outreach/sightings). The same kind and source again
// answers the existing signal. Logged with logAdminAction.
export async function POST(request: NextRequest, { params }: Params) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return NextResponse.json({ error: 'Only admins add brand signals' }, { status: 403 })}
  if (leadTypeFromSegment(params.type) !== 'brand') {return notBrand()}
  try {
    const parsed = signalSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid signal', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const { values, errors } = validateSignal(parsed.data, karachiToday())
    if (!values) {
      const bad = Object.keys(errors)
      return NextResponse.json({ error: errors[bad[0]], fields: Object.fromEntries(bad.map((f) => [f, [errors[f]]])) }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).brandSignals) {return NextResponse.json(NEEDS_BRAND_SIGNALS_MIGRATION, { status: 409 })}

    const { data, error } = await supabase.rpc('outreach_brand_signal_add', {
      p_lead_id: params.leadId, p_kind: values.kind, p_source_url: values.source_url, p_seen_on: values.seen_on,
      p_event_on: values.event_on, p_evidence: values.evidence, p_detail: values.detail, p_via: 'person', p_user_id: caller.userId,
    })
    if (error) {
      const mapped = mapDbError(error)
      if (mapped) {return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status })}
      captureError(error, { route: 'POST /api/admin/outreach/leads/[type]/[leadId]/signals' })
      return NextResponse.json({ error: 'Failed to save' }, { status: 500 })
    }
    const row = data as { id: string; duplicate?: boolean }
    if (!row.duplicate) {
      logAdminAction({
        request, adminId: caller.userId, action: 'outreach_brand_signal_added', targetType: 'outreach_brand',
        targetId: params.leadId, reason: values.kind, after: { signal_id: row.id, kind: values.kind, source_url: values.source_url, seen_on: values.seen_on },
      })
    }
    return NextResponse.json({ message: row.duplicate ? 'Already recorded' : 'Signal added', signal: row }, { status: row.duplicate ? 200 : 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/leads/[type]/[leadId]/signals' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
