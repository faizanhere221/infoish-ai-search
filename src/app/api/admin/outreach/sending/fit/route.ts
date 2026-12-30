import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { adminOnly, getOutreachCaller, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/outreach/sending/fit?view=review|all&limit=&offset= (admins)
// Homepage fit checks, newest first. review (default) = the ones a person
// looks at: not fit, not clear, unreadable or blocked by robots.txt, with
// no decision yet. Not-fit brands are skipped by the queue until a person
// marks one as a fit.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin) {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    const p = request.nextUrl.searchParams
    const limit = Math.min(Math.max(Number(p.get('limit')) || 50, 1), 200)
    const offset = Math.max(Number(p.get('offset')) || 0, 0)
    let q = supabase.from('brand_fit_checks')
      .select('id, lead_id, url, final_url, http_status, outcome, category, product_line, product_line_source, signal_id, decision, decided_at, checked_on, created_at', { count: 'exact' })
      .order('created_at', { ascending: false }).range(offset, offset + limit - 1)
    if (p.get('view') !== 'all') {q = q.neq('outcome', 'fit').is('decision', null)}
    const { data, count, error } = await q
    if (error) {throw error}
    const ids = [...new Set((data ?? []).map((r) => r.lead_id as string))]
    const names = new Map<string, string | null>()
    if (ids.length) {
      const { data: brands, error: bErr } = await supabase.from('outreach_brands').select('lead_id, company').in('lead_id', ids)
      if (bErr) {throw bErr}
      for (const b of brands ?? []) {names.set(b.lead_id as string, (b.company as string | null) ?? null)}
    }
    return NextResponse.json({ checks: (data ?? []).map((r) => ({ ...r, company: names.get(r.lead_id as string) ?? null })), total: count ?? 0 })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/sending/fit' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
