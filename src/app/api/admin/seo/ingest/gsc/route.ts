import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { getSeoCaller, isSeoAgent, NEEDS_SEO_MIGRATION, seoAgentOnly, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// Search Console keeps 16 months; so do we.
const KEEP_DAYS = 486
const MAX_ROWS = 5000
const CHUNK = 1000

const rowSchema = z.object({
  page: z.string().url().max(2000),
  query: z.string().min(1).max(1000),
  country: z.string().regex(/^[a-z]{3}$/).or(z.literal('zzz')),
  clicks: z.number().int().min(0),
  impressions: z.number().int().min(0),
  ctr: z.number().min(0).max(1),
  position: z.number().min(0).max(1000),
})

const bodySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rows: z.array(rowSchema).max(MAX_ROWS),
  // Last chunk of a run: refresh the keywords' positions from gsc_daily.
  refresh_keywords: z.boolean().optional(),
})

// POST /api/admin/seo/ingest/gsc (Agent 2, scope seo:ingest)
// One Search Console day (query x page x country), pulled one day per
// request by the agent. Re-sending a day overwrites it.
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!isSeoAgent(caller)) {return seoAgentOnly()}

  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const { date, rows } = parsed.data

    // Same key twice in one payload would fail the upsert: merge them.
    const merged = new Map<string, z.infer<typeof rowSchema>>()
    for (const r of rows) {
      const key = `${r.page}\u0000${r.query}\u0000${r.country}`
      const prev = merged.get(key)
      merged.set(key, prev ? { ...prev, clicks: prev.clicks + r.clicks, impressions: prev.impressions + r.impressions } : r)
    }
    const all = Array.from(merged.values()).map((r) => ({ date, ...r }))
    for (let i = 0; i < all.length; i += CHUNK) {
      const { error } = await supabase.from('gsc_daily').upsert(all.slice(i, i + CHUNK), { onConflict: 'date,page,query,country' })
      if (error) {throw error}
    }

    const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)
    const { error: pruneError } = await supabase.from('gsc_daily').delete().lt('date', cutoff)
    if (pruneError) {throw pruneError}

    let keywords: number | null = null
    if (parsed.data.refresh_keywords) {
      const { data, error } = await supabase.rpc('seo_refresh_keyword_positions')
      if (error) {throw error}
      keywords = Number(data)
    }
    return NextResponse.json({ message: 'Saved', date, rows: all.length, keywords_refreshed: keywords })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/ingest/gsc' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
