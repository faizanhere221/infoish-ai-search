import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { FIT_CATEGORIES, FIT_PAGES_PER_DAY, cleanQuote, siteNameFrom } from '@/lib/outreach/sending'
import { loadSendSettings } from '@/lib/outreach/sending-server'
import { NEEDS_SENDING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { agentOnly, getOutreachCaller, mapDbError, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const https = z.string().trim().max(500).regex(/^https:\/\//, 'https only')
const resultSchema = z.object({
  lead_id: z.string().regex(/^B-\d+$/),
  url: https,
  final_url: https.nullish(),
  http_status: z.number().int().min(0).max(999).nullish(),
  outcome: z.enum(['fit', 'not_fit', 'unclear', 'unreadable', 'robots_blocked']),
  category: z.enum(FIT_CATEGORIES).nullish(),
  product_line: z.string().trim().max(300).nullish(),
  line_source: z.enum(['meta_description', 'og_description', 'h1', 'title']).nullish(),
  model: z.string().max(60).nullish(),
  // The page's og:site_name and <title> as read; the server picks the name (siteNameFrom()).
  og_site_name: z.string().max(300).nullish(),
  page_title: z.string().max(300).nullish(),
})
const bodySchema = z.object({ results: z.array(resultSchema).min(1).max(20) })

// POST /api/admin/outreach/sending/fit/results (a key with fit:check)
// One row per homepage read. A fit with the page's own product line (its
// meta description, og:description, h1 or title, as written) adds an
// ai_saas_fit signal with the page as the source. 40 pages a Karachi day,
// counted in SQL. A model only picks the category; the line is the page's.
// A read page also gives the brand's own name (og:site_name, else the part
// of the title matching the domain) for Apollo brands' emails, saved as
// brand_fit_checks.site_name ('' = read, no usable name; skipped before
// outreach_email_name_migration.sql).
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent) {return agentOnly()}
  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).sending) {return NextResponse.json(NEEDS_SENDING_MIGRATION, { status: 409 })}
    if (!(await loadSendSettings(supabase)).fitCheck) {return NextResponse.json({ error: 'The homepage fit check is off.', code: 'outreach_fit_off' }, { status: 409 })}
    const out: { lead_id: string; ok: boolean; id?: string; signal?: boolean; error?: string; code?: string | null }[] = []
    for (const r of parsed.data.results) {
      const line = r.product_line ? cleanQuote(r.product_line) : null
      const fit = r.outcome === 'fit' && line ? 'fit' : r.outcome === 'fit' ? 'unclear' : r.outcome
      const { data, error } = await supabase.rpc('outreach_fit_check_add', {
        p_lead_id: r.lead_id, p_url: r.url, p_final_url: r.final_url ?? null, p_http_status: r.http_status ?? null,
        p_outcome: fit, p_category: r.category ?? null, p_product_line: line, p_line_source: line ? r.line_source ?? null : null,
        p_model: r.model ?? null, p_key_id: caller.agentKeyId, p_user_id: caller.userId, p_daily_max: FIT_PAGES_PER_DAY,
      })
      if (error) {
        const mapped = mapDbError(error)
        if (!mapped) {throw error}
        out.push({ lead_id: r.lead_id, ok: false, error: mapped.message, code: mapped.code })
        if (mapped.code === 'outreach_fit_daily_cap') {break}
        continue
      }
      const d = data as { id: string; signal: unknown }
      if (r.og_site_name !== undefined || r.page_title !== undefined) {
        const { data: lead } = await supabase.from('outreach_brands').select('domain, website').eq('lead_id', r.lead_id).maybeSingle()
        const site = siteNameFrom({ og_site_name: r.og_site_name, title: r.page_title }, lead?.domain ?? lead?.website ?? r.final_url ?? r.url) ?? ''
        const { error: siteErr } = await supabase.from('brand_fit_checks').update({ site_name: site.slice(0, 120) }).eq('id', d.id)
        if (siteErr && siteErr.code !== '42703' && siteErr.code !== 'PGRST204') {captureError(siteErr, { route: 'POST /api/admin/outreach/sending/fit/results', step: 'site_name' })}
      }
      out.push({ lead_id: r.lead_id, ok: true, id: d.id, signal: Boolean(d.signal) })
    }
    return NextResponse.json({ results: out })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/sending/fit/results' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
