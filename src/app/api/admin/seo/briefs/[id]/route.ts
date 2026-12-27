import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { STATIC_PAGES } from '@/lib/seo/static-pages'
import { getSeoCaller, isWriter, NEEDS_SEO_MIGRATION, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized, WRITABLE_BRIEF_STATUSES } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/seo/briefs/[id] (writer, scope briefs:read; admins)
// One brief with what the writer needs: our page paths (the only internal
// links a post may use), and the draft already saved for it with Faizan's
// review note, if any. The writer sees approved / drafting / drafted
// briefs only; anything else is 404.
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  const writer = isWriter(caller)
  if (!caller.isAdmin && !writer) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    // From schema 12: the version to claim with, and the claim's expiry (never its token).
    const claims = version >= SEO_SCHEMA.briefClaims
    const briefCols: string = `id, slug, title, keyword, audience, country, angle, outline, sources, facts, internal_links, status, created_at, approved_at, drafted_at, published_at${claims ? ', version, claim_expires_at' : ''}`
    const draftCols: string = `id, slug, title, meta_title, description, excerpt, category, body, status, review_note, updated_at${claims ? ', version, sent_back_at' : ''}`
    const { data: brief, error } = await supabase.from('seo_briefs')
      .select(briefCols).eq('id', params.id.slice(0, 255)).maybeSingle<{ id: string; status: string }>()
    if (error) {throw error}
    if (!brief || (writer && !(WRITABLE_BRIEF_STATUSES as readonly string[]).includes(brief.status))) {
      return NextResponse.json({ error: 'Brief not found' }, { status: 404 })
    }
    const [draft, posts] = await Promise.all([
      supabase.from('blog_posts').select(draftCols).eq('brief_id', brief.id).neq('status', 'archived').maybeSingle(),
      supabase.from('blog_posts').select('slug').eq('status', 'published').limit(1000),
    ])
    if (draft.error) {throw draft.error}
    if (posts.error) {throw posts.error}
    const pages = [...STATIC_PAGES.map((p) => p.path), ...(posts.data ?? []).map((p) => `/blog/${p.slug}`)]
    return NextResponse.json({ brief, draft: draft.data ?? null, pages })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/briefs/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
