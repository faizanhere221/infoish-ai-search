import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { getSeoCaller, isSeoAgent, NEEDS_SEO_MIGRATION, seoAgentOnly, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const isoOrNull = z.string().max(40).nullable().optional()
  .transform((v) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null))

const bodySchema = z.object({
  competitor_id: z.string().min(1).max(255),
  pages: z.array(z.object({
    url: z.string().url().max(2000).refine((u) => /^https?:\/\//.test(u), 'http(s) only'),
    source: z.enum(['sitemap', 'rss']).default('sitemap'),
    title: z.string().max(500).nullable().optional(),
    lastmod: isoOrNull,
  })).max(5000).default([]),
  // The fetch failed (robots.txt disallows, 4xx/5xx, timeout): saved on the competitor.
  error: z.string().max(500).nullable().optional(),
  // Pages the agent checked with web search (at most 20 a month in total).
  checks: z.array(z.object({ url: z.string().url().max(2000), summary: z.string().max(2000) })).max(20).optional(),
  // Pages the diff picked for a check, before the search runs.
  flag: z.array(z.string().url().max(2000)).max(50).optional(),
})

// POST /api/admin/seo/ingest/competitors (Agent 2, scope seo:ingest)
// One competitor's public sitemap / RSS URLs as fetched today (robots.txt
// respected by the agent). Answers with the URLs seen for the first time.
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
    const input = parsed.data

    const { data: comp, error: compError } = await supabase.from('seo_competitors').select('id, domain').eq('id', input.competitor_id).maybeSingle()
    if (compError) {throw compError}
    if (!comp) {return NextResponse.json({ error: 'Competitor not found' }, { status: 404 })}

    // Only the competitor's own domain (and its subdomains).
    const host = (u: string) => new URL(u).hostname.toLowerCase().replace(/^www\./, '')
    const own = input.pages.filter((p) => host(p.url) === comp.domain || host(p.url).endsWith(`.${comp.domain}`))

    if (input.error) {
      const { error } = await supabase.from('seo_competitors').update({ last_error: input.error, last_checked_at: new Date().toISOString() }).eq('id', comp.id)
      if (error) {throw error}
    }

    let result: { new: unknown[]; seen: number; removed: number } = { new: [], seen: 0, removed: 0 }
    if (own.length > 0) {
      const { data, error } = await supabase.rpc('seo_ingest_competitor_pages', { p_competitor_id: comp.id, p_pages: own })
      if (error) {throw error}
      result = data as typeof result
    }

    const now = new Date().toISOString()
    for (const url of input.flag ?? []) {
      const { error } = await supabase.from('competitor_pages').update({ flagged: true }).eq('competitor_id', comp.id).eq('url', url)
      if (error) {throw error}
    }
    for (const c of input.checks ?? []) {
      const { error } = await supabase.from('competitor_pages').update({ checked_at: now, check_summary: c.summary })
        .eq('competitor_id', comp.id).eq('url', c.url)
      if (error) {throw error}
    }

    return NextResponse.json({ message: 'Saved', ...result, skipped_other_hosts: input.pages.length - own.length })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/ingest/competitors' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
