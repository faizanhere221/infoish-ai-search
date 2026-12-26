import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { getSeoCaller, isSeoAgent, NEEDS_SEO_MIGRATION, seoAgentOnly, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const KEEP_DAYS = 486
const MAX_ROWS = 5000
const CHUNK = 1000

const count = z.number().int().min(0)
const rowSchema = z.object({
  landing_page: z.string().min(1).max(2000),
  source: z.string().max(255),
  medium: z.string().max(255),
  sessions: count,
  engaged_sessions: count,
  signups_brand: count,
  signups_creator: count,
  signups_other: count,
})

const bodySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rows: z.array(rowSchema).max(MAX_ROWS),
})

// POST /api/admin/seo/ingest/ga4 (Agent 2, scope seo:ingest)
// One GA4 day: landing page x source / medium, with signups from the
// signup_complete event split by its user_type parameter. GA4 counts only
// visitors who accepted cookies; the weekly report also shows our own
// signup totals from the users table.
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

    const merged = new Map<string, z.infer<typeof rowSchema>>()
    for (const r of rows) {
      const source = r.source || '(direct)'
      const medium = r.medium || '(none)'
      const key = `${r.landing_page}\u0000${source}\u0000${medium}`
      const prev = merged.get(key)
      merged.set(key, prev
        ? {
            ...prev,
            sessions: prev.sessions + r.sessions,
            engaged_sessions: prev.engaged_sessions + r.engaged_sessions,
            signups_brand: prev.signups_brand + r.signups_brand,
            signups_creator: prev.signups_creator + r.signups_creator,
            signups_other: prev.signups_other + r.signups_other,
          }
        : { ...r, source, medium })
    }
    const all = Array.from(merged.values()).map((r) => ({ date, ...r }))
    for (let i = 0; i < all.length; i += CHUNK) {
      const { error } = await supabase.from('ga4_daily').upsert(all.slice(i, i + CHUNK), { onConflict: 'date,landing_page,source,medium' })
      if (error) {throw error}
    }
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)
    const { error: pruneError } = await supabase.from('ga4_daily').delete().lt('date', cutoff)
    if (pruneError) {throw pruneError}
    return NextResponse.json({ message: 'Saved', date, rows: all.length })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/ingest/ga4' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
