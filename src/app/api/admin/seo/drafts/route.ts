import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { getSeoCaller, NEEDS_SEO_MIGRATION, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { SALVAGE_PER_WEEK } from '@/lib/seo/blog-migration'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/seo/drafts (admins): database blog posts, newest change
// first (?status=pending_review|published|archived), with their brief's
// keyword and how many posts went live in the last 7 days (limit 3).
// From schema 13 also quarantined old drafts with their origin, and how
// many were salvaged in the last 7 days (limit 3, counted in the 3 posts).
interface DraftRow {
  id: string; slug: string; title: string; description: string; category: string; status: string; brief_id: string | null
  review_note: string | null; created_at: string; updated_at: string; published_at: string | null
  version?: number; sent_back_at?: string | null
  origin?: string; origin_note?: string | null; origin_date?: string | null; quarantined_at?: string | null; salvaged_at?: string | null
}

export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    const schema = await seoSchemaVersion(supabase)
    if (schema < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const migration = schema >= SEO_SCHEMA.blogMigration
    const status = request.nextUrl.searchParams.get('status')
    const cols: string = 'id, slug, title, description, category, status, brief_id, review_note, created_at, updated_at, published_at'
      + (schema >= SEO_SCHEMA.briefClaims ? ', version, sent_back_at' : '')
      + (migration ? ', origin, origin_note, origin_date, quarantined_at, salvaged_at' : '')
    let q = supabase.from('blog_posts')
      .select(cols)
      .order('updated_at', { ascending: false }).limit(200)
    if (status) {q = q.eq('status', status.slice(0, 20))}
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString()
    const [res, week, salvaged] = await Promise.all([
      q.returns<DraftRow[]>(),
      supabase.from('blog_posts').select('id', { count: 'exact', head: true }).eq('status', 'published').gte('published_at', since),
      migration ? supabase.from('blog_posts').select('id', { count: 'exact', head: true }).gte('salvaged_at', since) : Promise.resolve({ count: 0, error: null }),
    ])
    if (res.error) {throw res.error}
    if (week.error) {throw week.error}
    if (salvaged.error) {throw salvaged.error}
    const posts = res
    const briefIds = Array.from(new Set((posts.data ?? []).map((p) => p.brief_id).filter((id): id is string => !!id)))
    const keywords = new Map<string, string>()
    if (briefIds.length) {
      const { data, error } = await supabase.from('seo_briefs').select('id, keyword').in('id', briefIds)
      if (error) {throw error}
      for (const b of data ?? []) {keywords.set(b.id, b.keyword)}
    }
    return NextResponse.json({
      drafts: (posts.data ?? []).map((p) => ({ ...p, keyword: p.brief_id ? keywords.get(p.brief_id) ?? null : null })),
      published_7d: week.count ?? 0,
      publish_limit: 3,
      ...(migration ? { salvaged_7d: salvaged.count ?? 0, salvage_limit: SALVAGE_PER_WEEK } : {}),
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/drafts' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
