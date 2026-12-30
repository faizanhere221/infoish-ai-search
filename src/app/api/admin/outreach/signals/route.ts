import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { normDomain, SIGNALS_PER_REQUEST, validateSignal } from '@/lib/outreach/brand-signals'
import { karachiToday } from '@/lib/outreach/rules'
import { NEEDS_BRAND_SIGNALS_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const bodySchema = z.object({
  signals: z.array(z.record(z.string(), z.unknown())).min(1).max(SIGNALS_PER_REQUEST),
})

// POST /api/admin/outreach/signals: add many signals at once (admins), for
// example YC directory pages for the YC list. { signals: [{ lead_id? |
// domain?, kind, source_url, seen_on, event_on?, evidence, detail? }] }
// (1..200). The brand by lead id, else by normalised domain; a brand that is
// not in the CRM is skipped (never created here). One result per row.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return NextResponse.json({ error: 'Only admins add brand signals' }, { status: 403 })}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: `Send signals: 1 to ${SIGNALS_PER_REQUEST} rows`, fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).brandSignals) {return NextResponse.json(NEEDS_BRAND_SIGNALS_MIGRATION, { status: 409 })}

    const rows = parsed.data.signals
    const domains = [...new Set(rows.filter((r) => !r.lead_id).map((r) => normDomain(typeof r.domain === 'string' ? r.domain : '')).filter((d): d is string => !!d))]
    const byDomain = new Map<string, string>()
    for (let i = 0; i < domains.length; i += 200) {
      const { data, error } = await supabase.from('outreach_brands').select('lead_id, domain_norm').in('domain_norm', domains.slice(i, i + 200))
      if (error) {throw error}
      for (const b of data ?? []) {byDomain.set(b.domain_norm as string, b.lead_id as string)}
    }

    const today = karachiToday()
    const results: Record<string, unknown>[] = []
    for (const [i, row] of rows.entries()) {
      const leadId = typeof row.lead_id === 'string' && /^B-\d+$/.test(row.lead_id.trim())
        ? row.lead_id.trim()
        : byDomain.get(normDomain(typeof row.domain === 'string' ? row.domain : '') ?? '') ?? null
      if (!leadId) {results.push({ row: i, ok: false, error: 'Brand not in the CRM (check the lead id or domain)' }); continue}
      const { values, errors } = validateSignal(row, today)
      if (!values) {results.push({ row: i, lead_id: leadId, ok: false, error: errors[Object.keys(errors)[0]], fields: errors }); continue}
      const { data, error } = await supabase.rpc('outreach_brand_signal_add', {
        p_lead_id: leadId, p_kind: values.kind, p_source_url: values.source_url, p_seen_on: values.seen_on,
        p_event_on: values.event_on, p_evidence: values.evidence, p_detail: values.detail, p_via: 'person', p_user_id: caller.userId,
      })
      if (error) {
        const mapped = mapDbError(error)
        if (!mapped) {throw error}
        results.push({ row: i, lead_id: leadId, ok: false, error: mapped.message, code: mapped.code })
        continue
      }
      const s = data as { id: string; duplicate?: boolean }
      results.push({ row: i, lead_id: leadId, ok: true, duplicate: !!s.duplicate, signal_id: s.id })
    }
    const added = results.filter((r) => r.ok === true && r.duplicate === false)
    if (added.length > 0) {
      logAdminAction({
        request, adminId: caller.userId, action: 'outreach_brand_signals_bulk_added', targetType: 'outreach_brand',
        targetId: String(added[0].lead_id), reason: `${added.length} signals`, after: { added: added.length, lead_ids: [...new Set(added.map((r) => r.lead_id))].slice(0, 200) },
      })
    }
    return NextResponse.json({
      message: `${added.length} added, ${results.filter((r) => r.duplicate === true).length} already recorded, ${results.filter((r) => r.ok === false).length} skipped`,
      results,
    })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/signals' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
