import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { requestFromBrief } from '@/lib/outreach/discovery'
import { checkRequest, loadRequests, REQUEST_COLUMNS } from '@/lib/outreach/discovery-server'
import { NEEDS_DISCOVERY_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/discovery/requests?status=open|all&brand=B-0012
// (staff): creator requests, newest first. Open ones are in Cuto's packet.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {return NextResponse.json({ error: 'Cuto reads open requests in its briefing packet' }, { status: 403 })}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).discovery) {return NextResponse.json(NEEDS_DISCOVERY_MIGRATION, { status: 409 })}
    const p = request.nextUrl.searchParams
    const brand = p.get('brand')
    const requests = await loadRequests(supabase, {
      status: p.get('status') === 'all' ? 'all' : 'open',
      brandLeadId: brand && /^B-\d+$/.test(brand) ? brand : null,
    })
    return NextResponse.json({ requests })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/discovery/requests' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const postSchema = z.object({
  brand_lead_id: z.string().regex(/^B-\d+$/),
  brief_id: z.string().min(1).max(64).nullable().optional(),
  // Pre-fill from the brief (platforms, niches, markets, size); `missing` = how many the shortlist lacked.
  from_brief: z.boolean().optional(),
  missing: z.number().int().min(1).max(50).optional(),
  request: z.record(z.string(), z.unknown()).optional(),
})

// POST (admins): a creator request for a brand, from its brief or by hand.
// { brand_lead_id, brief_id?, from_brief?, missing?, request?: { platforms,
// niches, countries, sub_range, face_to_camera, needed, note } }.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const parsed = postSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Send the brand and the request', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).discovery) {return NextResponse.json(NEEDS_DISCOVERY_MIGRATION, { status: 409 })}
    const { brand_lead_id, brief_id, from_brief, missing } = parsed.data
    const { data: brand, error: bErr } = await supabase.from('outreach_brands').select('lead_id, deleted_at').eq('lead_id', brand_lead_id).maybeSingle()
    if (bErr) {throw bErr}
    if (!brand || brand.deleted_at) {return NextResponse.json({ error: 'Brand not found' }, { status: 404 })}

    let input: Record<string, unknown> = parsed.data.request ?? {}
    if (brief_id) {
      const { data: brief, error } = await supabase.from('brand_briefs').select('id, lead_id, platforms, niches, countries, creators_wanted, status').eq('id', brief_id).maybeSingle()
      if (error) {throw error}
      if (!brief || brief.lead_id !== brand_lead_id) {return NextResponse.json({ error: 'Brief not found for this brand' }, { status: 404 })}
      if (from_brief) {
        input = { ...requestFromBrief({ platforms: brief.platforms, niches: brief.niches, countries: brief.countries, creators_wanted: brief.creators_wanted }, missing), ...input }
      }
    }
    const { values, errors } = checkRequest(input)
    if (!values) {
      const bad = Object.keys(errors)
      return NextResponse.json({ error: errors[bad[0]], fields: Object.fromEntries(bad.map((k) => [k, [errors[k]]])) }, { status: 400 })
    }
    if (brief_id) {
      const { data: open, error } = await supabase.from('creator_requests').select('id').eq('brief_id', brief_id).eq('status', 'open').limit(1)
      if (error) {throw error}
      if ((open ?? []).length > 0) {return NextResponse.json({ error: 'This brief already has an open creator request.', code: 'discovery_request_open', request_id: open?.[0].id }, { status: 409 })}
    }
    const { data, error } = await supabase.from('creator_requests')
      .insert({ ...values, brand_lead_id, brief_id: brief_id ?? null, created_by: caller.userId })
      .select(REQUEST_COLUMNS).single()
    if (error) {throw error}
    logAdminAction({ request, adminId: caller.userId, action: 'outreach_creator_request_added', targetType: 'creator_request', targetId: data.id as string, reason: brief_id ? 'from_brief' : 'by_hand', after: { brand_lead_id, brief_id: brief_id ?? null, needed: values.needed } })
    return NextResponse.json({ message: `Creator request added: Cuto looks for ${values.needed} creator${values.needed === 1 ? '' : 's'}.`, request: data }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/discovery/requests' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
