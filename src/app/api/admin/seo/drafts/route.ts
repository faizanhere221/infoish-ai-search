import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { getSeoCaller, NEEDS_SEO_MIGRATION, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/seo/drafts (admins): database blog posts, newest change
// first (?status=pending_review|published|archived), with their brief's
// keyword and how many posts went live in the last 7 days (limit 3).
export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const status = request.nextUrl.searchParams.get('status')
    let q = supabase.from('blog_posts')
      .select('id, slug, title, description, category, status, brief_id, review_note, created_at, updated_at, published_at')
      .order('updated_at', { ascending: false }).limit(200)
    if (status) {q = q.eq('status', status.slice(0, 20))}
    const [posts, week] = await Promise.all([
      q,
      supabase.from('blog_posts').select('id', { count: 'exact', head: true }).eq('status', 'published')
        .gte('published_at', new Date(Date.now() - 7 * 86_400_000).toISOString()),
    ])
    if (posts.error) {throw posts.error}
    if (week.error) {throw week.error}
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
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/drafts' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
