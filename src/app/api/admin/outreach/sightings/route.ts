import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { SIGHTINGS_PER_REQUEST, validateSighting } from '@/lib/outreach/brand-signals'
import { addSighting } from '@/lib/outreach/brand-signals-server'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_BRAND_SIGNALS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  sightings: z.array(z.record(z.string(), z.unknown())).min(1).max(SIGHTINGS_PER_REQUEST),
})

// POST /api/admin/outreach/sightings: record brand sightings someone checked
// on the public video or post itself (admins, or the Cuto key with
// sightings:write). { sightings: [{ brand_lead_id? | brand_name + brand_domain,
// creator_lead_id, content_url, seen_on, evidence_type, note? }] } (1..50).
// Each row: the brand by id or domain, else a new Found brand on the sponsor
// list (unassigned); the sighting and its "sponsors creators" signal in one
// transaction. YouTube API fields are never a sighting. Answers one result per
// row; a bad row never stops the others. The Cuto key adds at most 20 new
// brands per Karachi day (schema 26; row error outreach_sighting_brand_cap,
// 429); before schema 26 it records sightings only of brands already in the CRM.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  // The scope (middleware) already limits agent keys to this route; only Cuto has it.
  if (!caller.isAdmin && !(caller.isAgent && caller.agentName === 'cuto')) {
    return NextResponse.json({ error: 'Only admins and Cuto record brand sightings' }, { status: 403 })
  }
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: `Send sightings: 1 to ${SIGHTINGS_PER_REQUEST} rows`, fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    const features = await outreachFeatures(supabase)
    if (!features.brandSignals) {return NextResponse.json(NEEDS_BRAND_SIGNALS_MIGRATION, { status: 409 })}

    const today = karachiToday()
    const results: Record<string, unknown>[] = []
    for (const [i, row] of parsed.data.sightings.entries()) {
      const { values, errors } = validateSighting(row, today)
      if (!values) {
        const bad = Object.keys(errors)
        results.push({ row: i, ok: false, error: errors[bad[0]], fields: errors })
        continue
      }
      const out = await addSighting(supabase, caller, values, features.sightingCap)
      results.push({ row: i, ...out })
    }
    const added = results.filter((r) => r.ok === true && r.duplicate === false)
    if (added.length > 0) {
      logAdminAction({
        request, adminId: caller.userId, action: 'outreach_brand_sightings_added', targetType: 'outreach_brand',
        targetId: String(added[0].brand_lead_id), reason: caller.isAgent ? 'cuto' : 'person',
        after: { added: added.length, brands_created: added.filter((r) => r.brand_created).length, brand_lead_ids: [...new Set(added.map((r) => r.brand_lead_id))] },
      })
    }
    return NextResponse.json({
      message: `${added.length} added, ${results.filter((r) => r.duplicate === true).length} already recorded, ${results.filter((r) => r.ok === false).length} skipped`,
      results,
    })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/sightings' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
